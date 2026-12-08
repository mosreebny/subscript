'use strict';

const SPD_EARLIEST = Date.UTC(2005, 0, 1) / 1000;

function parseWatch(value) {
  const names = value.split(/[\s,]+/).filter(Boolean)
    .map(name => name.replace(/^\/?r\//i, '').toLowerCase());
  const invalid = names.find(name => !/^[a-z0-9_]{2,21}$/.test(name));
  if (invalid !== undefined) throw Error('Invalid subreddit name: ' + (invalid || '(empty)'));
  return [...new Set(names)];
}

function spdCooldown(status, retryAfter, now = Date.now()) {
  return [408, 429, 422, 500, 502, 503, 504].includes(status)
    ? now + Math.max(300000, retryDelay(retryAfter))
    : 0;
}

async function scanPair({author, subreddit, kind, before, signal, request, wait}) {
  let cursor = before;
  let lastBoundary;
  let limit = 100;
  let pace = 1200;
  try {
    while (true) {
      const page = await recoverPage({
        limit, signal, wait,
        request: size => request(cursor, size, pace),
        restriction: error => providerRestriction('arctic', error),
        onRetry: () => { pace = Math.min(10000, Math.max(2500, pace * 2)); }
      });
      limit = page.limit;
      const matches = normalizeActivity(page.items, kind, author, SPD_EARLIEST, before);
      if (matches.some(record => record.subreddit?.toLowerCase() === subreddit)) {
        return {status: 'matched'};
      }
      if (page.items.length < limit) return {status: 'finished'};

      const boundary = Math.min(...page.items.map(row => row?.created_utc).filter(Number.isInteger));
      if (!Number.isFinite(boundary) || boundary >= cursor || boundary === lastBoundary) {
        return {status: 'partial'};
      }
      if (boundary <= SPD_EARLIEST) return {status: 'finished'};
      lastBoundary = boundary;
      cursor = boundary + 1;
    }
  } catch (error) {
    return {
      status: signal.aborted ? 'stopped' : 'partial',
      restriction: error.providerRestriction,
      errorStatus: error.status,
      retryAfter: error.retryAfter
    };
  }
}
