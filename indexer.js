'use strict';

const DAY = 86400;
const COMMENT_SPAN = 3 * DAY;
const COMMENT_LIMITS = ['auto', 100, 50];
const REFRESH = 'spd-refresh';
const indexKey = subreddit => 'idx:sub:' + subreddit;
const draftKey = subreddit => 'ckpt:sub:' + subreddit;
const legacyIndexKey = subreddit => 'spd-index:' + subreddit;
const storedKeys = subreddit => [
  indexKey(subreddit), draftKey(subreddit), legacyIndexKey(subreddit), 'spd-draft:' + subreddit
];
const subredditCache = new Map();
let commentCooldownUntil = 0;
let commentRateFailures = 0;
let importTask;
let resumeRetrySubreddit;
let importStatus = '';
let savingSettings = false;

async function settings() {
  return browser.storage.local.get({watchlist: [], days: 15, cooldown: 0, cooldownReason: '', paused: []});
}

function archiveReset(headers, now = Date.now()) {
  const epoch = Number(headers.get('X-RateLimit-Reset-At'));
  const relative = Number(headers.get('X-RateLimit-Reset'));
  const retry = headers.get('Retry-After');
  const absolute = epoch > 0 ? (epoch < 1e12 ? epoch * 1000 : epoch) : 0;
  const retryTime = retry ? (Number.isFinite(Number(retry)) ? now + Number(retry) * 1000 : Date.parse(retry)) : 0;
  return Math.max(0, ...[absolute, relative > 0 ? now + relative * 1000 : 0, retryTime]
    .filter(value => Number.isFinite(value) && value > now));
}

async function importPage(subreddit, after, before, limit, signal, author) {
  while (lastRequest + 1500 > Date.now()) {
    await cancellableWait(lastRequest + 1500 - Date.now(), signal);
  }
  const {cooldown} = await settings();
  while (lastRequest + 1500 > Date.now()) {
    await cancellableWait(lastRequest + 1500 - Date.now(), signal);
  }
  signal.throwIfAborted();
  const until = Math.max(cooldown, commentCooldownUntil);
  if (until > Date.now()) {
    throw Object.assign(Error('Rate limited'), {status: 429, resetAt: until});
  }
  lastRequest = Date.now();
  const url = new URL('https://arctic-shift.photon-reddit.com/api/comments/search');
  url.search = new URLSearchParams({
    subreddit, after, before, limit, sort: 'desc',
    fields: 'author,created_utc'
  });
  if (author) url.searchParams.set('author', author);
  const response = await fetch(url, {
    signal: AbortSignal.any([signal, AbortSignal.timeout(10000)]),
    credentials: 'omit',
    headers: {Accept: 'application/json'}
  });
  const resetAt = archiveReset(response.headers);
  if (response.status === 429) {
    const backoff = Math.min(300000, 15000 * 2 ** Math.min(5, commentRateFailures++));
    commentCooldownUntil = resetAt || Date.now() + backoff;
    await browser.storage.local.set({cooldown: commentCooldownUntil, cooldownReason: 'Rate limited'});
    browser.alarms.create('spd-retry', {when: commentCooldownUntil});
  }
  const payload = await response.json().catch(error => {
    if (response.ok || error.name === 'TimeoutError') throw error;
    return null;
  });
  const detail = typeof payload?.error === 'string' ? payload.error.slice(0, 160) : '';
  if (!response.ok || detail) {
    throw Object.assign(Error('comments HTTP ' + response.status + (detail ? ': ' + detail : '')), {
      status: response.status,
      resetAt: response.status === 429 ? commentCooldownUntil : resetAt,
      timedOut: [408, 504].includes(response.status) || /timed?\s*out|timeout/i.test(detail)
    });
  }
  const rows = payload?.data;
  if (!Array.isArray(rows) || rows.some(row =>
    !Number.isInteger(row?.created_utc) ||
    row.created_utc <= after || row.created_utc >= before ||
    (author && row.author?.toLowerCase() !== author)
  )) throw Error('Unexpected archive response.');
  commentRateFailures = 0;
  return rows;
}

function priorIndex(stored, subreddit) {
  return stored[indexKey(subreddit)] || stored[legacyIndexKey(subreddit)];
}

function loadSubreddit(subreddit) {
  if (!subredditCache.has(subreddit)) {
    const loading = browser.storage.local.get(storedKeys(subreddit)).then(stored => ({
      index: priorIndex(stored, subreddit),
      draft: stored[draftKey(subreddit)]
    })).catch(error => {
      if (subredditCache.get(subreddit) === loading) subredditCache.delete(subreddit);
      throw error;
    });
    subredditCache.set(subreddit, loading);
  }
  return subredditCache.get(subreddit);
}

async function importSubreddit(subreddit, days, signal, resumeOnly = false) {
  const key = indexKey(subreddit);
  const pending = draftKey(subreddit);
  const stored = await browser.storage.local.get(storedKeys(subreddit));
  const previous = priorIndex(stored, subreddit);
  const now = Math.floor(Date.now() / 1000);
  const checkpoint = stored[pending];
  if (checkpoint?.continuationProfile && !resumeOnly) {
    throw Error('Use Resume scan to finish the saved profile scan for r/' + subreddit + '.');
  }
  if (resumeOnly && checkpoint?.source !== 'comments') throw Error('No saved checkpoint for r/' + subreddit + '.');
  const cutoff = (resumeOnly ? checkpoint.through : now) - days * DAY;
  const saved = checkpoint?.done && !checkpoint.continuationProfile && previous?.source === 'comments' && previous.through >= checkpoint.through
    ? undefined : checkpoint;
  const incremental = previous?.source === 'comments' && previous.from <= cutoff + 1 &&
    previous.through > cutoff;
  if (resumeOnly && !saved) {
    await browser.storage.local.remove(pending);
    return false;
  }
  if (resumeOnly && saved.after > cutoff && (!incremental || previous.through !== saved.after)) {
    throw Error('The completed index needed by this checkpoint is unavailable.');
  }
  const resumable = resumeOnly || (saved?.source === 'comments' && saved.days === days && saved.through > cutoff &&
    (saved.after <= cutoff || incremental));
  if (!resumable && incremental && now - previous.through < 60) return false;
  const after = incremental ? previous.through : cutoff;
  const draft = resumable ? saved : {
    source: 'comments', days, after, through: now, before: now + 1,
    sliceAfter: Math.max(after, now - COMMENT_SPAN), step: 0, failures: 0,
    done: false, coverage: {}, latest: {}
  };
  const latest = Object.assign(Object.create(null), draft.latest);
  while (!draft.done) {
    signal.throwIfAborted();
    const {before: upper, sliceAfter: lower} = draft;
    const limit = COMMENT_LIMITS[draft.step];
    let rows;
    try {
      rows = await importPage(subreddit, lower, upper, limit, signal);
    } catch (error) {
      signal.throwIfAborted();
      const timedOut = error.timedOut || error.name === 'TimeoutError';
      if (error.status !== 429 && timedOut && draft.step < COMMENT_LIMITS.length - 1) {
        draft.step++;
        await browser.storage.local.set({[pending]: {...draft, latest}});
        importStatus = 'Importing r/' + subreddit + ' · retrying with ' + COMMENT_LIMITS[draft.step] + ' results per page.';
        continue;
      }
      const reason = error.status === 429 ? 'Rate limited' : timedOut ? 'Request timed out'
        : error.status >= 500 && error.status < 600 ? 'Provider error' : '';
      if (reason) {
        draft.failures++;
        await browser.storage.local.set({[pending]: {...draft, latest}});
        const nowMs = Date.now();
        const backoff = Math.min(300000, 15000 * 2 ** Math.min(5, draft.failures - 1));
        error.pauseUntil = error.status === 429 && error.resetAt > nowMs ? error.resetAt
          : Math.max(nowMs + backoff, error.resetAt || 0);
        error.pauseReason = reason;
      }
      throw error;
    }

    for (const row of rows) {
      if (!validAuthor(row.author)) continue;
      const name = row.author.toLowerCase();
      latest[name] = Math.max(latest[name] || 0, row.created_utc);
    }
    const full = rows.length >= (limit === 'auto' ? 100 : limit);
    const boundary = full ? Math.min(...rows.map(row => row.created_utc)) : lower;
    const nextUpper = boundary + 1;
    if (full && nextUpper >= upper) {
      await saveCommentPage(subreddit, previous, {...draft, latest});
      throw Error('Archive page has too many items at one timestamp.');
    }
    draft.failures = 0;
    draft.done = !full && lower === draft.after;
    draft.coverage.comments = {earliest_utc: nextUpper, latest_utc: draft.through, is_complete: draft.done};
    draft.before = nextUpper;
    if (!full) {
      draft.sliceAfter = Math.max(draft.after, lower - COMMENT_SPAN);
      draft.step = 0;
    }
    signal.throwIfAborted();
    await saveCommentPage(subreddit, previous, {...draft, latest});
  }
  if (draft.continuationProfile) await mergeContinuationProfile(draft.continuationProfile, latest);
  const merged = Object.create(null);
  if (incremental && draft.after >= previous.through) {
    for (const [name, timestamp] of Object.entries(previous.latest)) {
      if (timestamp > cutoff) merged[name] = timestamp;
    }
  }
  for (const [name, timestamp] of Object.entries(latest)) {
    if (timestamp > cutoff) merged[name] = Math.max(merged[name] || 0, timestamp);
  }
  signal.throwIfAborted();
  if (!draft.profileOnly) {
    await browser.storage.local.set({[key]: {
      source: 'comments', days, from: cutoff + 1, through: draft.through, latest: merged
    }});
  }
  await browser.storage.local.remove(draft.profileOnly ? [pending]
    : [pending, legacyIndexKey(subreddit), 'spd-draft:' + subreddit]);
  subredditCache.delete(subreddit);
  return true;
}

async function saveCommentPage(subreddit, previous, draft) {
  await browser.storage.local.set({[draftKey(subreddit)]: draft});
  subredditCache.set(subreddit, Promise.resolve({index: previous, draft}));
}

async function refreshIndex(signal, resumeSubreddit) {
  importStatus = 'Starting subreddit import…';
  const {watchlist: subscribed, days, cooldown, cooldownReason, paused} = await settings();
  const watchlist = resumeSubreddit ? [resumeSubreddit] : subscribed.filter(sub => !paused.includes(sub));
  if (!watchlist.length) {
    importStatus = subscribed.length ? 'Select Refresh index to import again.' : 'Add subreddit(s) to begin building a profile';
    return;
  }
  if (cooldown > Date.now()) {
    importStatus = (cooldownReason || 'Import paused') + ' · resumes at ' + new Date(cooldown).toLocaleTimeString() + '.';
    if (resumeSubreddit) resumeRetrySubreddit = resumeSubreddit;
    browser.alarms.create('spd-retry', {when: cooldown});
    return;
  }
  const failed = [];
  let updated = false;
  for (const [index, subreddit] of watchlist.entries()) {
    if (signal.aborted) return;
    importStatus = 'Importing r/' + subreddit + ' (' + (index + 1) + ' of ' + watchlist.length + ')…';
    try {
      const checkpoint = resumeSubreddit ? (await loadSubreddit(subreddit)).draft : null;
      updated = await importSubreddit(subreddit, checkpoint?.days ?? days, signal, Boolean(resumeSubreddit)) || updated;
    } catch (error) {
      if (signal.aborted) return;
      const until = error.pauseUntil;
      if (until) {
        await browser.storage.local.set({cooldown: until, cooldownReason: error.pauseReason});
        if (resumeSubreddit) resumeRetrySubreddit = resumeSubreddit;
        browser.alarms.create('spd-retry', {when: until});
        importStatus = error.pauseReason + ' · resumes at ' + new Date(until).toLocaleTimeString() + '.';
        return;
      }
      failed.push('r/' + subreddit + ' (' + error.message + ')');
    }
  }
  if (!resumeSubreddit && !signal.aborted && !failed.length && watchlist.length === subscribed.length) {
    await updateScanProfile(true);
  }
  importStatus = failed.length ? 'Import incomplete for ' + failed.join(', ') + '.'
    : updated ? 'Import complete at ' + new Date().toLocaleTimeString() + '.' : 'Index is up to date.';
}

function startImport(resumeSubreddit) {
  if (importTask || controller || savingSettings) return;
  if (resumeSubreddit === resumeRetrySubreddit) resumeRetrySubreddit = undefined;
  const aborter = new AbortController();
  const done = refreshIndex(aborter.signal, resumeSubreddit).catch(error => {
    importStatus = 'Import stopped: ' + error.message;
  }).finally(() => { importTask = null; });
  importTask = {aborter, done};
}

async function changeIndex(message) {
  if (savingSettings) throw Error('Another settings change is in progress.');
  savingSettings = true;
  let reimport = false;
  try {
    const current = await settings();
    const next = {};
    switch (message.type) {
      case 'spd-save':
        next.watchlist = parseWatch(message.watch);
        if (![1, 2, 3, 4, 5, 10, 15].includes(message.days)) throw Error('Choose 1–5, 10, or 15 days.');
        next.days = message.days;
        next.paused = current.paused.filter(sub => next.watchlist.includes(sub));
        reimport = next.watchlist.length > 0;
        break;
    }
    if (message.type !== 'spd-save' || next.days !== current.days ||
        JSON.stringify(next.watchlist) !== JSON.stringify(current.watchlist)) {
      const active = importTask;
      active?.aborter.abort();
      await active?.done;
    }
    if (message.type === 'spd-clear') {
      const subs = message.subreddit ? current.watchlist.filter(name => name === message.subreddit) : current.watchlist;
      await browser.storage.local.set({paused: [...new Set([...current.paused, ...subs])]});
      await browser.storage.local.remove(subs.flatMap(sub => [...storedKeys(sub), gapKey(sub)]));
      importStatus = 'Stored data cleared. Select Refresh index to import again.';
    } else {
      const removed = current.watchlist.filter(name => next.watchlist && !next.watchlist.includes(name));
      await browser.storage.local.remove(removed.flatMap(sub => [...storedKeys(sub), gapKey(sub)]));
      await browser.storage.local.set(next);
      if (message.type === 'spd-save' && reimport) await updateScanProfile(false);
      if (!next.watchlist?.length && 'watchlist' in next) importStatus = 'Add subreddit(s) to begin building a profile';
    }
  } finally {
    savingSettings = false;
  }
  if (reimport) startImport();
  return {ok: true};
}

async function lookupTags(authors, profile) {
  const {watchlist, days} = await settings();
  const tags = Object.create(null);
  if (!Array.isArray(authors)) return tags;
  const names = [...new Set(authors.filter(validAuthor).map(name => name.toLowerCase()))];
  const entries = await Promise.all(watchlist.map(loadSubreddit));
  const cutoff = Math.floor(Date.now() / 1000) - days * DAY;
  for (const [i, sub] of watchlist.entries()) {
    const {index, draft: partial} = scanProfileEntry(entries[i], profile);
    for (const name of names) {
      if ((index?.latest[name] ?? 0) > cutoff ||
          Object.hasOwn(partial?.latest || {}, name)) {
        (tags[name] ||= []).push(sub);
      }
    }
  }
  return tags;
}

function scanProfileEntry(entry, profile) {
  return {
    index: entry.index?.source === 'comments' ? entry.index : undefined,
    draft: profile === 'scan:completed' || entry.draft?.profileOnly || entry.draft?.source !== 'comments' ? undefined : entry.draft
  };
}

async function scanProfileSnapshot(profile) {
  const {watchlist, days} = await settings();
  const capturedAt = Date.now();
  const cutoff = Math.floor(capturedAt / 1000) - days * DAY;
  const entries = await Promise.all(watchlist.map(loadSubreddit));
  const names = new Set();
  const subreddits = entries.map((entry, i) => {
    const {index, draft} = scanProfileEntry(entry, profile);
    const partial = draft;
    for (const [name, timestamp] of Object.entries(index?.latest || {})) {
      if (timestamp > cutoff) names.add(name);
    }
    for (const name of Object.keys(partial?.latest || {})) names.add(name);
    const coverage = [];
    if (index?.through > cutoff) {
      coverage.push({from: Math.max(cutoff + 1, index.from), through: index.through, kind: 'completed'});
    }
    const comments = partial?.coverage?.comments;
    if (comments) {
      coverage.push({
        from: comments.earliest_utc,
        through: comments.latest_utc,
        kind: 'checkpoint'
      });
    }
    return {
      subreddit: watchlist[i],
      status: !partial && index?.from <= cutoff + 1 && index.through > cutoff ? 'complete' : 'partial',
      coverage
    };
  });
  return {usernames: [...names], source: {
    kind: profile === 'scan:completed' ? 'Completed Scan' : 'Partial Scan',
    capturedAt, days, subreddits
  }};
}

async function scanProfileNames(profile) {
  return (await scanProfileSnapshot(profile)).usernames;
}

async function indexInfo() {
  const {watchlist, days} = await settings();
  const entries = await Promise.all(watchlist.map(loadSubreddit));
  return {watchlist, days, status: importStatus, running: Boolean(importTask),
    coverage: watchlist.map((subreddit, i) => {
      const {index, draft} = entries[i];
      const entry = index?.source === 'comments' ? index : undefined;
      return {subreddit, from: entry?.from, through: entry?.through,
        partial: draft?.source === 'comments' ? draft.coverage : undefined};
    })
  };
}

async function exportScans() {
  const {watchlist} = await settings();
  const stored = await browser.storage.local.get(watchlist.flatMap(storedKeys));
  return watchlist.map(subreddit => {
    const completed = priorIndex(stored, subreddit);
    const checkpoint = stored[draftKey(subreddit)] || stored['spd-draft:' + subreddit];
    return {
      subreddit,
      days: completed?.days,
      from: completed?.from,
      through: completed?.through,
      latest: completed?.latest,
      partial: checkpoint?.coverage,
      checkpoint
    };
  });
}

browser.storage.onChanged.addListener((changes, area) => {
  if (area !== 'local') return;
  for (const key of Object.keys(changes)) {
    const match = key.match(/^(?:idx:sub:|ckpt:sub:|spd-index:|spd-draft:)(.+)$/);
    if (match) subredditCache.delete(match[1]);
  }
});
browser.runtime.onStartup.addListener(() => startImport());
browser.alarms.create(REFRESH, {periodInMinutes: 60});
browser.alarms.onAlarm.addListener(alarm => {
  if (alarm.name === 'spd-retry') startImport(resumeRetrySubreddit);
  else if (alarm.name === REFRESH && !resumeRetrySubreddit) startImport();
});

browser.runtime.onMessage.addListener((message, sender) => {
  if (message?.type === 'spd-lookup' && sender.tab && getThreadId(sender.url || '')) {
    return lookupVisibleAuthors(message.authors);
  }
  if (![browser.runtime.getURL('index.html'), browser.runtime.getURL('settings.html')].includes(sender.url)) return;
  switch (message?.type) {
    case 'spd-info': return indexInfo();
    case 'spd-live-gap': return browser.storage.local.set({liveGapCheck: message.enabled === true});
    case 'spd-export': return exportScans();
    case 'spd-save':
    case 'spd-clear': return changeIndex(message);
    case 'spd-refresh':
      return browser.storage.local.set({paused: []}).then(() => {
        startImport();
        return indexInfo();
      });
  }
});
