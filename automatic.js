'use strict';

let timer;
let lastSignature;
let generation = 0;
let pendingSignature;
let activeThread;
let scannedNodes = new WeakMap();

async function updateTags() {
  const thread = getThreadId(location.href);
  if (thread !== activeThread) {
    resetTagLookup(true);
    activeThread = thread;
  }
  if (!thread) {
    globalThis.__redditParticipationAutoTags?.stop();
    lastSignature = undefined;
    pendingSignature = undefined;
    generation++;
    return;
  }
  const names = [...new Set(inspectPage(thread, null, false, scannedNodes).authors.filter(name => /^[a-z0-9_-]{1,32}$/.test(name)))]
    .sort();
  const signature = thread + ':' + names.join(',');
  if (signature === pendingSignature) return;
  const revision = ++generation;
  pendingSignature = undefined;
  if (signature === lastSignature) return;
  pendingSignature = signature;
  try {
    const [labels, {defaultTagAppearance}] = await Promise.all([
      browser.runtime.sendMessage({type: 'spd-lookup', authors: names}),
      browser.storage.local.get('defaultTagAppearance')
    ]);
    if (revision !== generation || getThreadId(location.href) !== thread) return;
    lastSignature = signature;
    inspectPage(thread, labels || {}, true, undefined, defaultTagAppearance);
  } catch {
    if (revision === generation) lastSignature = undefined;
  } finally {
    if (revision === generation) pendingSignature = undefined;
  }
}

function queueUpdate() {
  if (timer) return;
  timer = setTimeout(() => {
    timer = undefined;
    void updateTags();
  }, 100);
}

new MutationObserver(queueUpdate).observe(document.body, {
  subtree: true, childList: true, attributes: true, attributeFilter: ['author']
});
function resetTagLookup(clearTags) {
  lastSignature = undefined;
  generation++;
  pendingSignature = undefined;
  scannedNodes = new WeakMap();
  if (!clearTags) return;
  globalThis.__redditParticipationAutoTags?.stop();
  globalThis.__redditParticipationTags?.stop();
  for (const badge of document.querySelectorAll('.spd-tag[data-author]')) badge.remove();
}

browser.storage.onChanged.addListener((changes, area) => {
  if (area !== 'local') return;
  const keys = Object.keys(changes);
  const profileChanged = keys.some(key => key === 'activeProfiles' || key === 'activeProfile' || key.startsWith('profile:'));
  if (!profileChanged && !keys.some(key =>
    ['watchlist', 'automatic', 'days', 'liveGapCheck', 'defaultTagAppearance'].includes(key) || /^(?:idx:sub:|ckpt:sub:|spd-index:|gap:sub:)/.test(key)
  )) return;
  resetTagLookup(profileChanged);
  if (profileChanged) void updateTags();
  else queueUpdate();
});
window.addEventListener('popstate', queueUpdate);
queueUpdate();
