'use strict';

const SCAN_PROFILES = [{id: 'scan:partial', name: 'Partial Scan', group: 'Scan views'}, {id: 'scan:completed', name: 'Completed Scan', group: 'Scan views'}];
const isScanProfile = id => SCAN_PROFILES.some(profile => profile.id === id);
const DEFAULT_PROFILE_COLOR = '#d9f5ec';
const profileKey = id => 'profile:' + id;
const profileCache = new Map();
let profileWrites = Promise.resolve();

function parseProfileNames(text, allowEmpty = false) {
  const names = new Set();
  for (const line of text.split(/\r?\n|\r/)) {
    for (const value of line.split('#', 1)[0].split(',')) {
      let name = value.trim();
      if (!name) continue;
      if (/^(?:https?:\/\/|(?:[\w-]+\.)?reddit\.com\/)/i.test(name)) {
        let url;
        try { url = new URL(/^https?:\/\//i.test(name) ? name : 'https://' + name); }
        catch { throw Error('Invalid Reddit profile URL.'); }
        const match = url.pathname.match(/^\/(?:user|u)\/([a-z0-9_-]+)\/?$/i);
        if (!redditHosts.includes(url.hostname) || !match) throw Error('Invalid Reddit profile URL.');
        name = match[1];
      } else {
        name = name.replace(/^\/?u\//i, '');
      }
      if (!/^[a-z0-9_-]{1,32}$/i.test(name)) throw Error('Invalid username: ' + name.slice(0, 60));
      names.add(name.toLowerCase());
    }
  }
  if (!names.size && !allowEmpty) throw Error('Enter at least one username.');
  return [...names];
}

async function profileState() {
  const {activeProfiles, activeProfile, profileList, scanAutoSwitch} = await browser.storage.local.get({
    activeProfiles: null, activeProfile: '', profileList: [], scanAutoSwitch: false
  });
  return {activeProfiles: activeProfiles ?? (activeProfile ? [activeProfile] : []),
    profileList, scanAutoSwitch, scanProfiles: SCAN_PROFILES};
}

async function loadProfile(id) {
  if (!profileCache.has(id)) {
    const key = profileKey(id);
    const pending = browser.storage.local.get(key).then(stored => {
      const profile = stored[key];
      return profile ? {profile, names: new Set(profile.usernames)} : null;
    }).catch(error => {
      if (profileCache.get(id) === pending) profileCache.delete(id);
      throw error;
    });
    profileCache.set(id, pending);
  }
  return profileCache.get(id);
}

async function requireProfile(id) {
  const entry = await loadProfile(id);
  if (!entry) throw Error('Choose a saved profile.');
  return entry.profile;
}

function profileText(value, max, field) {
  const text = typeof value === 'string' ? value.trim() : '';
  if (!text || text.length > max) throw Error(field + ' must be between 1 and ' + max + ' characters.');
  return text;
}

function tagLabel(value, fallback) {
  return typeof value === 'string' && value.trim() ? value.trim() : fallback;
}

function tagColor(value) {
  if (typeof value !== 'string' || !/^#?[0-9a-f]{6}$/i.test(value.trim())) {
    throw Error('Enter a six-digit hex color, such as #D9F5EC.');
  }
  return '#' + value.trim().replace(/^#/, '').toLowerCase();
}

function readProfileMetadata(text) {
  const header = text.split(/\r\n|\r|\n/, 1)[0].trim();
  const prefix = '# SPD profile v1 ';
  if (!header.startsWith(prefix)) return {};
  let values;
  try { values = JSON.parse(header.slice(prefix.length)); }
  catch { throw Error('The SPD profile header is invalid.'); }
  if (!values || typeof values !== 'object' || Array.isArray(values)) {
    throw Error('The SPD profile header is invalid.');
  }
  return values;
}

async function getDefaultTagAppearance() {
  const {defaultTagAppearance} = await browser.storage.local.get({
    defaultTagAppearance: {label: '', color: DEFAULT_PROFILE_COLOR}
  });
  return defaultTagAppearance;
}

async function changeProfile(message) {
  if (message.type === 'spd-tag-default-set') {
    const label = tagLabel(message.label, '');
    const color = tagColor(message.color);
    await browser.storage.local.set({defaultTagAppearance: {label, color}});
    return;
  }
  if (message.type === 'spd-profile-select') {
    const ids = [...new Set(message.ids)];
    await Promise.all(ids.filter(id => !isScanProfile(id)).map(requireProfile));
    if (ids.length) controller?.abort();
    await browser.storage.local.set({activeProfiles: ids, scanAutoSwitch: false});
    return;
  }

  const {profileList, activeProfiles} = await profileState();
  if (message.type === 'spd-profile-delete') {
    const profile = await requireProfile(message.id);
    const key = profileKey(profile.id);
    const next = {profileList: profileList.filter(entry => entry.id !== profile.id), [key]: null};
    if (activeProfiles.includes(profile.id)) {
      next.activeProfiles = activeProfiles.filter(id => id !== profile.id);
    }
    await browser.storage.local.set(next);
    profileCache.delete(profile.id);
    return;
  }
  let profile;
  let updatedList = profileList;
  if (message.type === 'spd-profile-rename') {
    profile = {...await requireProfile(message.id)};
    const name = profileText(message.name, 80, 'Profile name');
    if (profile.label === profile.name) profile.label = name;
    profile.name = name;
  } else if (message.type === 'spd-profile-style') {
    profile = {...await requireProfile(message.id)};
    profile.label = tagLabel(message.label, profile.name);
    profile.color = tagColor(message.color);
  } else if (message.type === 'spd-profile-add' && message.id) {
    profile = {...await requireProfile(message.id)};
    profile.usernames = [...new Set([...profile.usernames, ...parseProfileNames(message.text)])];
  } else {
    let usernames;
    let source;
    const metadata = message.type === 'spd-profile-import-text' ? readProfileMetadata(message.text) : {};
    if (message.type === 'spd-profile-merge') {
      const ids = [...new Set(message.ids)];
      if (ids.length < 2) throw Error('Select at least two profiles to merge.');
      usernames = await combinedProfileNames(ids);
      if (!usernames.length) throw Error('The selected profiles have no accounts to merge.');
    } else if (message.type === 'spd-profile-from-import') {
      if (!isScanProfile(message.source)) throw Error('Choose a scan to create a profile.');
      ({usernames, source} = await scanProfileSnapshot(message.source));
      if (!usernames.length) throw Error('The import has no saved accounts yet.');
    } else {
      usernames = parseProfileNames(message.text, metadata.checkpoints !== undefined);
    }
    const name = profileText(metadata.name ?? message.name, 80, 'Profile name');
    const defaults = await getDefaultTagAppearance();
    const label = tagLabel(metadata.label, defaults.label || name);
    const color = metadata.color === undefined ? defaults.color : tagColor(metadata.color);
    profile = {id: crypto.randomUUID(), name, usernames, label, color, ...(source ? {source} : {})};
    const origins = {
      'spd-profile-merge': 'Merged profile',
      'spd-profile-import-text': 'Text import',
      'spd-profile-add': 'Manual entry'
    };
    if (metadata.checkpoints !== undefined) {
      const result = await restoreBackup({
        format: 'reddit-spd-backup', version: 1, profiles: [{profile, origin: origins[message.type]}],
        scans: validateTextCheckpoints(metadata.checkpoints, profile.id), watchlist: [], days: (await settings()).days
      }, false);
      return {id: profile.id, count: usernames.length, checkpoints: result.scans,
        skippedCheckpoints: metadata.checkpoints.length - result.scans};
    }
    updatedList = [...profileList, {id: profile.id, name, origin: origins[message.type]}];
  }
  updatedList = updatedList.map(entry => entry.id === profile.id
    ? {...entry, name: profile.name, count: profile.usernames.length, sourceKind: profile.source?.kind} : entry);
  const key = profileKey(profile.id);
  try {
    await browser.storage.local.set({[key]: profile, profileList: updatedList});
  } finally {
    profileCache.delete(profile.id);
  }
  return {id: profile.id, count: profile.usernames.length};
}

function queueProfileWrite(action) {
  const result = profileWrites.then(action);
  profileWrites = result.catch(() => {});
  return result;
}

function updateScanProfile(completed) {
  return queueProfileWrite(async () => {
    const {activeProfiles, scanAutoSwitch, profileList} = await profileState();
    if (completed ? !scanAutoSwitch || activeProfiles[0] !== 'scan:partial'
      : (activeProfiles.length || profileList.length) && !scanAutoSwitch) return;
    const id = completed ? 'scan:completed' : 'scan:partial';
    if (activeProfiles[0] !== id) {
      await browser.storage.local.set({activeProfiles: [id], scanAutoSwitch: true});
    }
  });
}

async function combinedProfileNames(ids) {
  const lists = await Promise.all(ids.map(async id =>
    isScanProfile(id) ? scanProfileNames(id) : (await requireProfile(id)).usernames
  ));
  return [...new Set(lists.flat())];
}

async function profileChoices(state) {
  const info = state || await profileState();
  const {activeProfiles, profileList} = info;
  const {watchlist, days} = await settings();
  const entries = await Promise.all(watchlist.map(loadSubreddit));
  const cutoff = Math.floor(Date.now() / 1000) - days * DAY;
  const availableScans = SCAN_PROFILES.filter(({id}) => activeProfiles.includes(id) ||
    (id === 'scan:completed'
      ? entries.some(({index}) => index?.source === 'comments' && index.through > cutoff)
      : entries.some(entry => Object.keys(scanProfileEntry(entry, id).draft?.latest || {}).length)))
    .map(scan => ({...scan, hasAccounts: entries.some(entry => {
      const {index, draft} = scanProfileEntry(entry, scan.id);
      return Boolean(Object.keys(draft?.latest || {}).length) ||
        Object.values(index?.latest || {}).some(time => time > cutoff);
    })}));
  let largest = null;
  let maxCount = -1;
  if (!activeProfiles.length) {
    for (const entry of profileList) {
      const count = entry.count ?? (await loadProfile(entry.id))?.names.size ?? -1;
      if (count <= maxCount) continue;
      largest = entry.id;
      maxCount = count;
    }
  }
  const defaultProfile = largest || (availableScans.some(scan => scan.id === 'scan:completed')
    ? 'scan:completed' : availableScans[0]?.id || '');
  return {...info, availableScans, defaultProfile};
}

async function exportActiveProfiles() {
  const {activeProfiles: applied, profileList, defaultProfile} = await profileChoices();
  const activeProfiles = applied.length ? applied : defaultProfile ? [defaultProfile] : [];
  if (!activeProfiles.length) throw Error('Apply a profile before exporting.');
  const profiles = [...profileList, ...SCAN_PROFILES];
  const name = activeProfiles.length === 1
    ? profiles.find(profile => profile.id === activeProfiles[0])?.name || 'Profile'
    : 'Active profiles';
  const single = activeProfiles.length === 1 && !isScanProfile(activeProfiles[0])
    ? await requireProfile(activeProfiles[0]) : null;
  const backup = activeProfiles.includes('scan:partial') ? await collectBackup() : null;
  const checkpoints = backup ? backup.scans.filter(scan => scan.draft && !scan.draft.profileOnly &&
    backup.watchlist.includes(scan.subreddit)) : [];
  return {name, label: single?.label || name, color: single?.color || DEFAULT_PROFILE_COLOR,
    usernames: single?.usernames || await combinedProfileNames(activeProfiles),
    ...(checkpoints.length ? {checkpoints} : {})};
}

async function profileTags(authors, ids) {
  const tags = Object.create(null);
  if (!Array.isArray(authors)) return tags;
  const names = [...new Set(authors)];
  const sources = await Promise.all(ids.map(id => isScanProfile(id) ? lookupTags(names, id) : loadProfile(id)));
  for (const [i, source] of sources.entries()) {
    if (!source) continue;
    for (const name of names) {
      if (isScanProfile(ids[i])) {
        if (source[name]) (tags[name] ||= []).push(...source[name]);
      } else if (source.names.has(name)) {
        const {label, color, name: profile} = source.profile;
        (tags[name] ||= []).push({label: label || profile, color: color || DEFAULT_PROFILE_COLOR, profile});
      }
    }
  }
  return tags;
}

browser.storage.onChanged.addListener((changes, area) => {
  if (area !== 'local') return;
  for (const key of Object.keys(changes)) {
    if (key.startsWith('profile:')) profileCache.delete(key.slice('profile:'.length));
  }
});

browser.runtime.onMessage.addListener((message, sender) => {
  if (![browser.runtime.getURL('index.html'), browser.runtime.getURL('settings.html')].includes(sender.url)) return;
  switch (message?.type) {
    case 'spd-tag-default-get': return getDefaultTagAppearance();
    case 'spd-tag-default-set':
      return queueProfileWrite(() => changeProfile(message));
    case 'spd-profile-list': return profileState();
    case 'spd-profile-choices': return profileChoices();
    case 'spd-profile-export-active': return exportActiveProfiles();
    case 'spd-profile-get':
      return requireProfile(message.id).then(({id, name, label, color, usernames, source}) =>
        ({id, name, label, color, source, ...(message.includeAccounts ? {usernames} : {})}));
    case 'spd-profile-select':
    case 'spd-profile-rename':
    case 'spd-profile-delete':
    case 'spd-profile-style':
    case 'spd-profile-add':
    case 'spd-profile-import-text':
    case 'spd-profile-from-import':
    case 'spd-profile-merge': return queueProfileWrite(() => changeProfile(message));
  }
});
