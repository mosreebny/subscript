'use strict';

const redditHosts = ['reddit.com', 'www.reddit.com', 'old.reddit.com', 'new.reddit.com', 'sh.reddit.com'];
const validAuthor = value => typeof value === 'string' && /^[a-z0-9_-]{1,32}$/i.test(value) && value.toLowerCase() !== 'automoderator';

function parseThread(input) {
  const url = new URL(input.trim());
  const match = url.pathname.match(/^\/(?:(?:r|user)\/[^/]+\/)?comments\/([a-z0-9]+)(?:\/|$)/i);
  if (url.protocol !== 'https:' || !redditHosts.includes(url.hostname) || !match) {
    throw Error('Enter a full HTTPS Reddit comments URL.');
  }
  const id = match[1].toLowerCase();
  return {id, url: 'https://www.reddit.com/comments/' + id + '/'};
}

function getThreadId(url) {
  try { return parseThread(url).id; } catch { return null; }
}

function listingAuthors(listing) {
  const post = listing?.[0]?.data?.children?.[0]?.data;
  const comments = listing?.[1]?.data?.children;
  if (!post || !Array.isArray(comments)) throw Error('Reddit returned an unexpected thread response.');
  const authors = [];
  let placeholders = 0;
  const visit = nodes => {
    for (const {kind, data} of nodes) {
      if (kind === 'more') placeholders++;
      if (kind !== 't1' || !data) continue;
      if (validAuthor(data.author) && !['[removed]', '[deleted]'].includes(data.body) &&
          !data.removed_by_category && !data.banned_by) authors.push(data.author);
      if (Array.isArray(data.replies?.data?.children)) visit(data.replies.data.children);
    }
  };
  visit(comments);
  return {authors, placeholders, count: post.num_comments};
}

// Runs inside the Reddit tab. All dependencies must be local to this function.
function inspectPage(threadId, labels, automatic = false, scannedNodes, defaultAppearance) {
  const currentThread = () => location.pathname.match(
    /^\/(?:(?:r|user)\/[^/]+\/)?comments\/([a-z0-9]+)(?:\/|$)/i
  )?.[1].toLowerCase();
  if (currentThread() !== threadId) return null;

  function commentAuthors() {
    const entries = [];
    for (const comment of document.querySelectorAll('shreddit-comment[author]')) {
      const author = comment.getAttribute('author');
      const handle = author.toLowerCase();
      const profile = ['/user/' + handle, '/u/' + handle];
      const anchor = Array.from(comment.querySelectorAll('a')).find(link =>
        link.closest('shreddit-comment') === comment &&
        profile.includes(link.pathname.toLowerCase().replace(/\/$/, '')));
      entries.push({author, anchor, host: comment});
    }
    for (const anchor of document.querySelectorAll('.commentarea .thing.comment > .entry .tagline a.author')) {
      entries.push({author: anchor.textContent.trim(), anchor, host: anchor.closest('.entry')});
    }
    return entries;
  }

  if (labels) {
    const sessionKey = automatic ? '__redditParticipationAutoTags' : '__redditParticipationTags';
    globalThis[sessionKey]?.stop();
    const badges = new Map();
    let timer;
    const observer = new MutationObserver(() => {
      if (!timer) timer = setTimeout(paint, 150);
    });

    function stop() {
      observer.disconnect();
      clearTimeout(timer);
      for (const badge of badges.values()) badge.remove();
      badges.clear();
      delete globalThis[sessionKey];
    }

    function paint() {
      timer = undefined;
      if (currentThread() !== threadId) {
        stop();
        return;
      }
      const retained = new Set();
      for (const {author, anchor, host} of commentAuthors()) {
        const key = author.trim().replace(/^\/?u\//i, '').toLowerCase();
        if (!Object.hasOwn(labels, key)) continue;
        const matches = labels[key];
        if (!matches.length) continue;
        retained.add(host);
        const existing = badges.get(host);
        if (existing?.isConnected && existing.dataset.author === key) continue;
        existing?.remove();
        const badge = document.createElement('span');
        badge.className = 'spd-tag';
        badge.dataset.author = key;
        badge.style.cssText = 'display:inline-flex;flex-wrap:wrap;gap:4px;max-width:100%;min-width:0;vertical-align:middle';
        const subs = [...new Set(matches.filter(match => typeof match === 'string'))];
        const tags = matches.filter(match => typeof match === 'object');
        if (subs.length) tags.unshift({
          label: defaultAppearance?.label || subs.map(sub => 'r/' + sub).join(', '),
          color: defaultAppearance?.color,
          title: 'Public comments found in ' + subs.map(sub => 'r/' + sub).join(', ')
        });
        for (const match of tags) {
          const tag = document.createElement('span');
          tag.textContent = match.label;
          tag.title = match.title || match.profile + ' · Account on a user-provided list. Subreddit activity is unverified.';
          tag.style.cssText = 'display:block;min-width:0;max-width:100%;box-sizing:border-box;margin:2px 0;padding:2px 7px;border-radius:8px;background:#d9f5ec;color:#144b42;font:600 12px system-ui;white-space:nowrap;overflow:hidden;text-overflow:ellipsis';
          if (/^#[0-9a-f]{6}$/i.test(match.color)) {
            tag.style.backgroundColor = match.color;
            const channels = match.color.slice(1).match(/../g).map(hex => parseInt(hex, 16) / 255);
            const [r, g, b] = channels.map(c => c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4);
            tag.style.color = 0.2126 * r + 0.7152 * g + 0.0722 * b > 0.179 ? '#000' : '#fff';
          }
          if (tag.title !== match.label) tag.title = match.label + ' · ' + tag.title;
          badge.append(tag);
        }
        if (anchor) anchor.after(badge);
        else host.before(badge);
        badges.set(host, badge);
      }
      for (const [host, badge] of badges) {
        if (retained.has(host)) continue;
        badge.remove();
        badges.delete(host);
      }
    }

    if (Object.keys(labels).length) {
      globalThis[sessionKey] = {stop};
      paint();
      observer.observe(document.body, {childList: true, subtree: true, attributes: true, attributeFilter: ['author']});
    }
  }

  if (scannedNodes && !labels) {
    const authors = [];
    for (const node of document.querySelectorAll(
      'shreddit-comment[author], .commentarea .thing.comment > .entry .tagline a.author'
    )) {
      const raw = node.getAttribute('author') ?? node.textContent.trim();
      let cached = scannedNodes.get(node);
      if (cached?.raw !== raw) {
        cached = {raw, author: raw.trim().replace(/^\/?u\//i, '').toLowerCase()};
        scannedNodes.set(node, cached);
      }
      authors.push(cached.author);
    }
    return {authors};
  }
  const authors = commentAuthors().map(entry => entry.author);
  return {authors};
}

async function readTab(tabId, threadId, labels) {
  const appearance = labels ? await getDefaultTagAppearance() : null;
  const [execution] = await browser.scripting.executeScript({
    target: {tabId}, func: inspectPage, args: [threadId, labels, false, null, appearance]
  });
  return execution?.result;
}

async function matchingTabs(threadId) {
  return (await browser.tabs.query({})).filter(tab => getThreadId(tab.url || '') === threadId);
}

async function collectThread(thread, signal) {
  const tabs = await matchingTabs(thread.id);
  const pages = (await Promise.all(tabs.map(tab =>
    readTab(tab.id, thread.id, null).catch(() => null)))).filter(Boolean);
  const names = pages.flatMap(page => page.authors);
  const loaded = pages.length > 0;
  let note = '';
  let zeroComments = false;
  let limited = true;
  try {
    const response = await fetch(thread.url.replace(/\/$/, '.json') + '?limit=500&raw_json=1', {
      signal: AbortSignal.any([signal, AbortSignal.timeout(20000)]),
      credentials: 'omit',
      headers: {Accept: 'application/json'}
    });
    if (!response.ok) throw Error('HTTP ' + response.status);
    const listing = listingAuthors(await response.json());
    names.push(...listing.authors);
    limited = listing.placeholders > 0;
    zeroComments = listing.count === 0 && listing.placeholders === 0;
    note = 'Reddit listing' + (loaded ? ' and loaded page comments.' : '.');
    if (listing.placeholders) note += ' Reddit returned collapsed replies.';
  } catch (error) {
    signal.throwIfAborted();
    note = 'Reddit listing unavailable (' + error.message + ').';
    if (loaded) note += ' Used loaded page comments.';
  }
  signal.throwIfAborted();
  const authors = [...new Map(names.filter(validAuthor).map(name => [name.toLowerCase(), name])).values()]
    .sort((a, b) => a.localeCompare(b));
  if (!authors.length && !zeroComments) {
    throw Error('No eligible commenters found. ' + note + ' Open the thread, expand replies, and scan again.');
  }
  return {authors, limited};
}
