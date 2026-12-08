'use strict';

let controller;
let lastRequest = 0;
let state = {busy: false, status: ''};

async function openThread(thread, source, signal) {
  const tabs = await matchingTabs(thread.id);
  const tab = tabs.find(candidate => candidate.id === source.tabId) ||
    tabs.find(candidate => candidate.windowId === source.windowId) ||
    await browser.tabs.create({url: thread.url, active: false, windowId: source.windowId});
  const deadline = Date.now() + 20000;
  while (Date.now() < deadline) {
    signal.throwIfAborted();
    const current = await browser.tabs.get(tab.id);
    if (current.status === 'complete' && getThreadId(current.url) === thread.id) return current;
    await cancellableWait(200, signal);
  }
  throw Error('The Reddit thread did not finish loading.');
}

async function lookup(author, subreddit, before, signal) {
  return scanPair({
    author, subreddit, kind: 'comment', before, signal,
    wait: ms => cancellableWait(ms, signal),
    request: async (cursor, limit, pace) => {
      await cancellableWait(Math.max(0, lastRequest + pace - Date.now()), signal);
      lastRequest = Date.now();
      const url = new URL('https://arctic-shift.photon-reddit.com/api/comments/search');
      url.search = new URLSearchParams({
        author, subreddit, before: String(cursor), limit: String(limit), sort: 'desc'
      });
      let response;
      try {
        response = await fetch(url, {
          signal: AbortSignal.any([signal, AbortSignal.timeout(10000)]),
          credentials: 'omit',
          headers: {Accept: 'application/json'}
        });
      } catch (error) {
        if (error.name === 'TimeoutError') throw Object.assign(Error('Request timed out'), {status: 408});
        throw error;
      }
      if (!response.ok) {
        const error = Error('HTTP ' + response.status + ' ' + (await response.text()).slice(0, 240));
        error.status = response.status;
        error.retryAfter = response.headers.get('Retry-After');
        throw error;
      }
      const json = await response.json();
      if (!Array.isArray(json.data)) throw Error('Unexpected archive response.');
      return json.data;
    }
  });
}

async function checkParticipation(author, subreddit, before, signal) {
  const result = await lookup(author, subreddit, before, signal);
  signal.throwIfAborted();
  if (result.status === 'matched') return {matched: true, complete: true};
  if (result.restriction) throw Error('Arctic Shift: ' + result.restriction);
  const cooldown = spdCooldown(result.errorStatus, result.retryAfter);
  if (cooldown) {
    await browser.storage.local.set({cooldown});
    throw Error('Arctic Shift cooldown until ' + new Date(cooldown).toLocaleString() + '.');
  }
  return {matched: false, complete: result.status === 'finished'};
}

async function scan(input) {
  controller = new AbortController();
  const {signal} = controller;
  state = {busy: true, status: 'Starting scan…', url: input.url, watch: input.watch};
  let tagged = 0;
  try {
    let thread;
    try { thread = parseThread(input.url); }
    catch { throw Error('Enter a full HTTPS Reddit comments URL.'); }
    const watchlist = parseWatch(input.watch);
    if (!watchlist.length) throw Error('Enter at least one subreddit.');
    const {cooldown} = await browser.storage.local.get('cooldown');
    if (cooldown > Date.now()) throw Error('Arctic Shift cooldown until ' + new Date(cooldown).toLocaleString() + '.');
    await browser.storage.local.set({watchlist});
    state.status = 'Loading Reddit thread…';
    const tab = await openThread(thread, input, signal);
    const {authors, limited} = await collectThread(thread, signal);
    const labels = Object.create(null);
    if (!await readTab(tab.id, thread.id, labels)) throw Error('The Reddit tab changed threads.');
    await browser.tabs.update(tab.id, {active: true});

    let incomplete = 0;
    const before = Math.floor(Date.now() / 1000) + 1;
    for (const [index, author] of authors.entries()) {
      state.status = 'Checking commenter ' + (index + 1) + ' of ' + authors.length + '…';
      for (const subreddit of watchlist) {
        const result = await checkParticipation(author, subreddit, before, signal);
        if (!result.complete) incomplete++;
        if (!result.matched) continue;
        const key = author.toLowerCase();
        if (!Object.hasOwn(labels, key)) {
          labels[key] = [];
          tagged++;
        }
        labels[key].push(subreddit);
        if (!await readTab(tab.id, thread.id, labels)) throw Error('The Reddit tab changed threads.');
      }
    }
    state.status = 'Tagged ' + tagged + ' of ' + authors.length + ' collected commenters.' +
      (incomplete ? ' ' + incomplete + ' archive checks were incomplete.' : '') +
      (limited ? ' Some thread replies may be missing.' : '');
  } catch (error) {
    const detail = signal.aborted ? 'Scan stopped.' : error.message;
    state.status = detail + (tagged ? ' Tags found so far are still visible.' : '');
  } finally {
    controller = null;
    state.busy = false;
  }
}

browser.runtime.onMessage.addListener(message => {
  switch (message?.type) {
    case 'scan-status':
      return Promise.resolve({...state});
    case 'start-scan':
      return profileState().then(({activeProfiles}) => {
        if (activeProfiles.some(id => !isScanProfile(id))) return {...state, status: 'Select Subreddit scan in the popup to run a manual scan.'};
        if (importTask) return {...state, status: 'A subreddit import is in progress.'};
        if (!controller) void scan(message);
        return {...state};
      });
    case 'stop-scan':
      controller?.abort();
      return Promise.resolve({...state});
    default:
      return undefined;
  }
});

const gapKey = sub => 'gap:sub:' + sub;
const GAP_TTL = 5 * 60 * 1000;
const GAP_QUEUE_LIMIT = 32;
const gapQueue = new Map();
const gapCache = new Map();
let gapWorker;
let gapGeneration = 0;

async function loadGapCache(sub) {
  if (!gapCache.has(sub)) {
    const key = gapKey(sub);
    const pending = browser.storage.local.get(key).then(stored => new Map(Object.entries(stored[key] || {})))
      .catch(error => {
        if (gapCache.get(sub) === pending) gapCache.delete(sub);
        throw error;
      });
    gapCache.set(sub, pending);
  }
  return gapCache.get(sub);
}

function uncoveredRanges(index, after, before) {
  if (index?.source !== 'comments' || index.through <= after || index.from >= before) return [[after, before]];
  const ranges = [];
  if (index.from > after + 1) ranges.push([after, index.from]);
  if (index.through + 1 < before) ranges.push([index.through, before]);
  return ranges;
}

async function lookupVisibleAuthors(authors) {
  if (!Array.isArray(authors)) return {};
  const state = await profileState();
  const {defaultProfile} = state.activeProfiles.length ? {} : await profileChoices(state);
  const profiles = state.activeProfiles.length ? state.activeProfiles : defaultProfile ? [defaultProfile] : [];
  const tags = await profileTags(authors, profiles);
  if (!profiles.some(isScanProfile)) return tags;
  const {liveGapCheck} = await browser.storage.local.get({liveGapCheck: false});
  if (!liveGapCheck) return tags;
  try {
    await addCachedGapTagsAndQueue(authors, tags);
  } catch (error) {
    console.warn('SPD gap cache unavailable:', error.message);
  }
  return tags;
}

async function addCachedGapTagsAndQueue(authors, tags) {
  const {watchlist, paused, days, cooldown} = await settings();
  const generation = gapGeneration;
  const names = [...new Set(authors.filter(validAuthor).map(author => author.toLowerCase()))];
  const now = Math.floor(Date.now() / 1000);
  const after = now - days * DAY;
  for (const sub of watchlist) {
    if (paused.includes(sub)) continue;
    const [{index}, cached] = await Promise.all([loadSubreddit(sub), loadGapCache(sub)]);
    const ranges = uncoveredRanges(index, after, now + 1);
    if (generation !== gapGeneration) return;
    for (const author of names) {
      if (tags[author]?.includes(sub)) continue;
      const hit = cached.get(author);
      if (hit?.timestamp > after) {
        (tags[author] ||= []).push(sub);
        continue;
      }
      if (!ranges.length || (hit?.expires > Date.now() && hit.after <= after) ||
          cooldown > Date.now() || gapQueue.size >= GAP_QUEUE_LIMIT) continue;
      const key = sub + '/' + author;
      if (!gapQueue.has(key)) gapQueue.set(key, {sub, author, after, ranges, generation});
    }
  }
  if (!gapWorker && gapQueue.size) {
    const aborter = new AbortController();
    gapWorker = aborter;
    void drainGapQueue(aborter.signal).catch(error => {
      if (!aborter.signal.aborted) console.warn('SPD gap lookup stopped:', error.message);
    }).finally(() => {
      gapQueue.clear();
      gapWorker = null;
    });
  }
}

async function drainGapQueue(signal) {
  while (gapQueue.size) {
    signal.throwIfAborted();
    const [key, task] = gapQueue.entries().next().value;
    const {sub, author, after, ranges, generation} = task;
    try {
      let timestamp = 0;
      for (const [lower, upper] of ranges) {
        const rows = await importPage(sub, lower, upper, 'auto', signal, author);
        timestamp = Math.max(0, ...rows.map(row => row.created_utc));
        if (timestamp) break;
      }
      signal.throwIfAborted();
      if (generation !== gapGeneration) return;
      const cached = new Map(await loadGapCache(sub));
      signal.throwIfAborted();
      for (const [name, result] of cached) {
        if (result.timestamp ? result.timestamp <= after : result.expires <= Date.now()) cached.delete(name);
      }
      cached.delete(author);
      cached.set(author, timestamp ? {timestamp} : {expires: Date.now() + GAP_TTL, after});
      if (cached.size > 2000) cached.delete(cached.keys().next().value);
      await browser.storage.local.set({[gapKey(sub)]: Object.fromEntries(cached)});
      if (generation === gapGeneration) gapCache.set(sub, Promise.resolve(cached));
    } catch (error) {
      if (signal.aborted || error.status === 429) return;
    } finally {
      gapQueue.delete(key);
    }
  }
}

browser.storage.onChanged.addListener((changes, area) => {
  if (area !== 'local') return;
  for (const key of Object.keys(changes)) {
    if (key.startsWith('gap:sub:')) gapCache.delete(key.slice('gap:sub:'.length));
  }
  if (Object.keys(changes).some(key => ['watchlist', 'days', 'paused', 'activeProfiles', 'liveGapCheck'].includes(key))) {
    gapGeneration++;
    gapQueue.clear();
    gapWorker?.abort();
  }
});
