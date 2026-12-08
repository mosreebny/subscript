# Subscript privacy notice

Subscript is a Firefox extension that displays tags next to Reddit usernames based on saved account profiles or archived public comments.

## What stays in Firefox

Subscript stores account profiles, tag labels and colors, tracked subreddits, scan results, and scan progress in Firefox extension storage. Applying a saved profile compares visible usernames with the saved list on your device.

## What Subscript sends

- **Subreddit scans and refreshes** send subreddit names and date ranges to [Arctic Shift](https://github.com/ArthurHeitmann/arctic_shift) to find archived public comments. Tracked subreddits can refresh automatically while Firefox is open.
- **Live gap checks** can send unresolved Reddit usernames visible on a page and tracked subreddit names to Arctic Shift. These checks are off by default and can be turned off in Settings.
- **Manual account scans** request thread data from Reddit using the thread ID, then send usernames from the thread and subreddit filters to Arctic Shift.

Subscript omits sign-in credentials from these requests. Each service receives the request and its connection information directly.

Firefox checks GitHub for new Subscript versions. GitHub receives the update request and its connection information.

## Exports and controls

Exports are saved as files on your device. Depending on the format, an export can contain usernames, profile names, tag settings, tracked subreddits, scan results, and resume checkpoints. Subscript processes imported files locally.

Use Settings to manage profiles, turn off live gap checks, and clear scan data. Clearing a scan pauses automatic reimport for the affected subreddit until you refresh it. Delete exported files separately.

For questions, open an issue in the [Subscript repository](https://github.com/mosreebny/subscript/issues). If submitting a public issue, omit usernames and backup files.
