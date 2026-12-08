'use strict';

const backupDays = [1, 2, 3, 4, 5, 10, 15];
const backupProfileId = id => typeof id === 'string' && /^[0-9a-f-]{36}$/i.test(id);
const backupSubreddit = name => typeof name === 'string' && /^[a-z0-9_]{2,21}$/.test(name);
const backupTimestamp = n => Number.isSafeInteger(n) && n >= 0 && n < 8640000000000;

function requireBackup(test, detail) {
  if (!test) throw Error('Invalid SPD backup: ' + detail + '.');
}

function backupCoverage(range) {
  requireBackup(range && backupTimestamp(range.earliest_utc) && backupTimestamp(range.latest_utc) &&
    range.earliest_utc <= range.latest_utc && typeof range.is_complete === 'boolean', 'coverage interval');
  return {earliest_utc: range.earliest_utc, latest_utc: range.latest_utc, is_complete: range.is_complete};
}

function backupScan(scan, partial) {
  if (scan === undefined || scan === null) return null;
  requireBackup(scan && backupDays.includes(scan.days) && backupTimestamp(scan.through) &&
    scan.latest && typeof scan.latest === 'object' && !Array.isArray(scan.latest), 'scan data');
  const latest = Object.create(null);
  for (const [name, time] of Object.entries(scan.latest)) {
    requireBackup(validAuthor(name) && name === name.toLowerCase() && backupTimestamp(time) &&
      time <= scan.through, 'comment author or timestamp');
    latest[name] = time;
  }
  const snapshot = {source: 'comments', days: scan.days, through: scan.through, latest};
  requireBackup(scan.source === 'comments', 'scan source');
  if (!partial) {
    requireBackup(backupTimestamp(scan.from) && scan.from <= scan.through, 'scan dates');
    return {...snapshot, from: scan.from};
  }
  const {after, before, sliceAfter, step, failures, done, coverage} = scan;
  requireBackup(backupTimestamp(after) && backupTimestamp(before) && backupTimestamp(sliceAfter) &&
    after <= sliceAfter && sliceAfter < before && before <= scan.through + 1 &&
    after >= scan.through - scan.days * DAY && after < scan.through &&
    Number.isInteger(step) && step >= 0 && step < COMMENT_LIMITS.length &&
    Number.isSafeInteger(failures) && failures >= 0 && typeof done === 'boolean' &&
    coverage && typeof coverage === 'object' && !Array.isArray(coverage), 'checkpoint cursor');
  const comments = coverage.comments ? backupCoverage(coverage.comments) : undefined;
  requireBackup(!comments || (comments.latest_utc === scan.through && comments.earliest_utc === before &&
    comments.is_complete === done), 'checkpoint coverage');
  requireBackup(!done || (comments && before === after + 1), 'completed checkpoint');
  const {continuationProfile, profileOnly} = scan;
  requireBackup(continuationProfile === undefined || backupProfileId(continuationProfile), 'continuation profile');
  requireBackup(profileOnly === undefined || (profileOnly === true && continuationProfile), 'continuation mode');
  return {...snapshot, after, before, sliceAfter, step, failures, done,
    coverage: comments ? {comments} : {}, ...(continuationProfile ? {continuationProfile} : {}), ...(profileOnly ? {profileOnly} : {})};
}

function backupProfileSource(source) {
  if (!source) return undefined;
  const {kind, capturedAt, days, subreddits} = source;
  requireBackup(['Partial Scan', 'Completed Scan'].includes(kind) && Number.isSafeInteger(capturedAt) &&
    capturedAt >= 0 && capturedAt <= 8640000000000000 && backupDays.includes(days) &&
    Array.isArray(subreddits), 'profile source');
  return {kind, capturedAt, days, subreddits: subreddits.map(entry => {
    requireBackup(entry && backupSubreddit(entry.subreddit) && ['partial', 'complete'].includes(entry.status) &&
      Array.isArray(entry.coverage), 'profile source coverage');
    return {subreddit: entry.subreddit, status: entry.status, coverage: entry.coverage.map(range => {
      requireBackup(range && ['completed', 'checkpoint'].includes(range.kind) &&
        backupTimestamp(range.from) && backupTimestamp(range.through) && range.from <= range.through, 'profile source dates');
      return {kind: range.kind, from: range.from, through: range.through};
    })};
  })};
}

function backupPayload(raw) {
  requireBackup(raw?.format === 'reddit-spd-backup' && raw.version === 1 &&
    Array.isArray(raw.profiles) && Array.isArray(raw.scans) && Array.isArray(raw.watchlist) &&
    raw.watchlist.every(backupSubreddit) && backupDays.includes(raw.days), 'format or version');
  const profileIds = new Set();
  const subs = new Set();
  const profiles = raw.profiles.map(entry => {
    const profile = entry?.profile;
    requireBackup(profile && backupProfileId(profile.id) && !profileIds.has(profile.id) &&
      Array.isArray(profile.usernames) &&
      profile.usernames.every(name => typeof name === 'string' && /^[a-z0-9_-]{1,32}$/.test(name)), 'saved profile');
    profileIds.add(profile.id);
    const name = profileText(profile.name, 80, 'Profile name');
    requireBackup(typeof profile.label === 'string', 'tag label');
    return {origin: typeof entry.origin === 'string' ? entry.origin.slice(0, 80) : undefined,
      profile: {id: profile.id, name, label: tagLabel(profile.label, name), color: tagColor(profile.color),
        usernames: [...new Set(profile.usernames)], source: backupProfileSource(profile.source)}};
  });
  const scans = raw.scans.map(entry => {
    requireBackup(entry && backupSubreddit(entry.subreddit) && !subs.has(entry.subreddit), 'scan subreddit');
    subs.add(entry.subreddit);
    const index = backupScan(entry.index, false);
    const draft = backupScan(entry.draft, true);
    requireBackup(index || draft, 'empty scan');
    if (draft && draft.after > draft.through - draft.days * DAY) {
      requireBackup(index && (draft.after === index.through || (draft.done && index.through >= draft.through)), 'checkpoint base index');
    }
    return {subreddit: entry.subreddit, index, draft};
  });
  let appearance;
  if (raw.appearance) {
    requireBackup(typeof raw.appearance.label === 'string', 'default tag label');
    appearance = {label: raw.appearance.label, color: tagColor(raw.appearance.color)};
  }
  return {profiles, scans, appearance, days: raw.days, watchlist: [...new Set(raw.watchlist)]};
}

function validateTextCheckpoints(entries, profileId) {
  requireBackup(Array.isArray(entries) && entries.length && entries.every(entry => entry?.draft), 'text profile checkpoints');
  return entries.map(entry => ({
    subreddit: entry.subreddit,
    index: entry.index,
    draft: {...entry.draft, continuationProfile: profileId, profileOnly: undefined}
  }));
}

async function collectBackup() {
  const stored = await browser.storage.local.get(null);
  const profiles = (stored.profileList || []).flatMap(entry => {
    const profile = stored[profileKey(entry.id)];
    return profile ? [{profile, origin: entry.origin}] : [];
  });
  const subreddits = [...new Set(Object.keys(stored).filter(key => /^(idx|ckpt):sub:/.test(key))
    .map(key => key.split(':')[2]))];
  const scans = subreddits.flatMap(subreddit => {
    const index = stored[indexKey(subreddit)];
    const draft = stored[draftKey(subreddit)];
    const completed = index?.source === 'comments' ? index : null;
    const checkpoint = draft?.source === 'comments' ? draft : null;
    return completed || checkpoint ? [{subreddit, index: completed, draft: checkpoint}] : [];
  });
  return {format: 'reddit-spd-backup', version: 1, profiles, scans,
    watchlist: stored.watchlist || [], days: stored.days || 15, appearance: stored.defaultTagAppearance};
}

function backupConflicts(data, stored) {
  return data.profiles.filter(({profile}) => stored[profileKey(profile.id)]).map(({profile}) => profileKey(profile.id)).concat(
    data.scans.filter(({subreddit}) => storedKeys(subreddit).some(key => stored[key]))
      .map(({subreddit}) => indexKey(subreddit))).sort();
}

async function previewBackup(raw) {
  const data = backupPayload(raw);
  const stored = await browser.storage.local.get(null);
  return {profiles: data.profiles.length, scans: data.scans.length, conflicts: backupConflicts(data, stored)};
}

async function restoreBackup(raw, replace, reviewedConflicts) {
  const data = backupPayload(raw);
  if (importTask || controller || savingSettings) throw Error('Wait for the running scan to finish or pause.');
  savingSettings = true;
  try {
    const stored = await browser.storage.local.get(null);
    if (replace && JSON.stringify(backupConflicts(data, stored)) !== JSON.stringify(reviewedConflicts)) {
      throw Error('Backup conflicts changed. Select the backup again to review them.');
    }
    const profiles = new Map((stored.profileList || []).map(entry => [entry.id, entry]));
    const watchlist = new Set([...(stored.watchlist || []), ...data.watchlist]);
    const paused = new Set(stored.paused || []);
    const changes = {};
    let restoredProfiles = 0;
    let restoredScans = 0;
    let restoredCheckpoints = 0;
    for (const {profile, origin} of data.profiles) {
      const key = profileKey(profile.id);
      if (!replace && stored[key]) continue;
      changes[key] = profile;
      profiles.set(profile.id, {id: profile.id, name: profile.name, count: profile.usernames.length,
        origin, sourceKind: profile.source?.kind});
      restoredProfiles++;
    }
    for (const {subreddit, index, draft} of data.scans) {
      const keys = storedKeys(subreddit);
      if (!replace && keys.some(key => stored[key])) continue;
      if (index?.source === 'comments') changes[indexKey(subreddit)] = index;
      else changes[indexKey(subreddit)] = null;
      changes[draftKey(subreddit)] = draft;
      changes[keys[2]] = null;
      changes[keys[3]] = null;
      changes[gapKey(subreddit)] = null;
      watchlist.add(subreddit);
      // A restored checkpoint remains parked until the user explicitly resumes it.
      if (draft) {
        paused.add(subreddit);
        restoredCheckpoints++;
      }
      restoredScans++;
    }
    changes.profileList = [...profiles.values()];
    changes.watchlist = [...watchlist];
    changes.paused = [...paused];
    if (data.appearance && !stored.defaultTagAppearance) changes.defaultTagAppearance = data.appearance;
    if (!stored.days) changes.days = data.days;
    await browser.storage.local.set(changes);
    return {profiles: restoredProfiles, scans: restoredScans, checkpoints: restoredCheckpoints};
  } finally {
    savingSettings = false;
  }
}

async function resumableScans() {
  const stored = await browser.storage.local.get(null);
  return Object.entries(stored)
    .filter(([key, value]) => key.startsWith('ckpt:sub:') && value?.source === 'comments')
    .map(([key, value]) => ({subreddit: key.slice('ckpt:sub:'.length), through: value.through, days: value.days}));
}

async function startProfileContinuation(message) {
  const {id, subreddit, days} = message;
  if (!backupSubreddit(subreddit) || !backupDays.includes(days)) throw Error('Enter a subreddit and scan window.');
  if (importTask || controller || savingSettings) throw Error('A scan is already running.');
  savingSettings = true;
  try {
    await requireProfile(id);
    const key = draftKey(subreddit);
    const current = await browser.storage.local.get([key, 'cooldown']);
    if (current.cooldown > Date.now()) {
      throw Error('Arctic Shift cooldown until ' + new Date(current.cooldown).toLocaleTimeString() + '.');
    }
    if (current[key]) throw Error('A checkpoint already exists for this subreddit. Resume or clear it first.');
    const through = Math.floor(Date.now() / 1000);
    const after = through - days * DAY;
    await browser.storage.local.set({
      [key]: {
        source: 'comments', days, after, through, before: through + 1,
        sliceAfter: Math.max(after, through - COMMENT_SPAN), step: 0, failures: 0,
        done: false, coverage: {}, latest: {}, continuationProfile: id, profileOnly: true
      }
    });
    subredditCache.delete(subreddit);
  } finally {
    savingSettings = false;
  }
  startImport(subreddit);
}

async function mergeContinuationProfile(id, latest) {
  await queueProfileWrite(async () => {
    const key = profileKey(id);
    const stored = await browser.storage.local.get([key, 'profileList']);
    const profile = stored[key];
    if (!profile) return;
    const usernames = [...new Set([...profile.usernames, ...Object.keys(latest)])];
    await browser.storage.local.set({
      [key]: {...profile, usernames},
      profileList: (stored.profileList || []).map(entry => entry.id === id
        ? {...entry, count: usernames.length} : entry)
    });
    profileCache.delete(id);
  });
}

async function resumeBackupScan(subreddit) {
  if (!backupSubreddit(subreddit)) throw Error('Choose a saved partial scan.');
  if (importTask || controller || savingSettings) throw Error('A scan is already running.');
  const {cooldown} = await settings();
  if (cooldown > Date.now()) throw Error('Arctic Shift cooldown until ' + new Date(cooldown).toLocaleTimeString() + '.');
  if (!(await resumableScans()).some(scan => scan.subreddit === subreddit)) throw Error('No saved checkpoint for r/' + subreddit + '.');
  if (importTask || controller || savingSettings) throw Error('A scan is already running.');
  startImport(subreddit);
}

browser.runtime.onMessage.addListener((message, sender) => {
  if (sender.url !== browser.runtime.getURL('settings.html')) return;
  switch (message?.type) {
    case 'spd-backup-export': return collectBackup();
    case 'spd-backup-preview': return previewBackup(message.data);
    case 'spd-backup-restore': return queueProfileWrite(() => restoreBackup(message.data, message.replace === true, message.conflicts));
    case 'spd-backup-resumable': return resumableScans();
    case 'spd-backup-resume': return resumeBackupScan(message.subreddit);
    case 'spd-profile-continue': return queueProfileWrite(() => startProfileContinuation(message));
  }
});
