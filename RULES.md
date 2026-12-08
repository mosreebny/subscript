# Project Rules & AI Coding Guidelines (Reddit SPD)

## 1. Role & Communication Style

- Act as a Senior Browser Extension & JavaScript Engineer specializing in Firefox WebExtensions (Manifest V2), high-performance DOM manipulation, and resilient API pagination.
- Be concise, direct, and pragmatic. Skip boilerplate introductions and summaries.
- Before writing code for a new feature or fix, briefly state the data flow (`Content Script -> Background -> Storage/Arctic Shift -> Content Script`) and ask up to 3 clarifying questions on edge cases.

## 2. Product Framing & Neutrality Guardrails

- **Observed Activity Only:** Inline `r/subreddit` tags indicate observed public activity within the configured date window (1–5, 10, or 15 days). Never label users as "bots," "brigaders," or endorse/accuse accounts in UI copy, tooltips, or exports.
- **Standalone & Local-First:** All indexing, caching, and batch lookups run locally inside the Firefox extension. Do not introduce external hosted backends or native desktop companions.

## 3. Firefox WebExtension & Performance Standards

- **Target Runtime:** Firefox Manifest V2 (`browser.*` Promise-based APIs). Keep zero external runtime dependencies (vanilla ES2022+ JavaScript).
- **Strict DOM Safety (AMO Compliance):** Never use `innerHTML`, `outerHTML`, or `insertAdjacentHTML` with dynamic data. Construct all inline tags and UI elements using `document.createElement` and `textContent`.
- **Sub-1-Second Tagging Budget (`thread.js` & `automatic.js`):**
  - Track scanned DOM nodes with a `WeakSet` so expanded replies never re-process existing usernames.
  - Debounce `MutationObserver` callbacks (`100–150ms`) and normalize usernames (`trim().toLowerCase()`, stripping `u/`).
  - Resolve visible usernames via a single batched message to `background.js`, backed by an in-memory `Map` index for `< 10ms` lookup latency.
  - Clean up injected tags and reset state cleanly on Reddit SPA route changes or index deletion.

## 4. Arctic Shift Indexer & Storage Resilience (`indexer.js`)

- **Timeout & Adaptive Backoff:** Wrap all Arctic Shift `fetch` calls in an `AbortController` timeout (`AbortSignal.timeout(10000)`). On timeout or HTTP `429`/`5xx`, save the current timestamp checkpoint immediately, apply exponential backoff on cooldowns, and support adaptive page-size reduction (`limit=auto → 100 → 50`) for high-volume subreddits.
- **Allowed Fields Only:** Never request `removed_by_category` or unsupported fields from Arctic Shift endpoints.
- **Namespaced `browser.storage.local`:** Store subreddit indexes (`idx:sub:<name>`) and checkpoints (`ckpt:sub:<name>`) under separate keys rather than one monolithic blob so checkpoint writes stay fast and atomic.
- **Accurate Partial Coverage Reporting:** Track exact covered timestamp intervals (`earliest_utc`, `latest_utc`, `is_complete`) per subreddit so Settings accurately displays partial coverage when an import pauses or times out.

## 5. Testing & Workflow Rules

- **Local Verification Handoff:** Default to giving exact local verification commands (Node/unit test runner or Firefox `about:debugging` steps) rather than running browser instances in sandbox. Run automated unit tests yourself only when explicitly authorized.
- **Output & Diff Rules:** When modifying existing files over 50 lines, show only the changed block with 2–3 lines of surrounding context. Always put the relative file path on line 1 of every code block (e.g., `// indexer.js`).
