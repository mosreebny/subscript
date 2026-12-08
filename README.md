# Subscript · Reddit profile tags

Add inline tags to Reddit usernames using saved lists or public comment activity.

**[Download Subscript 1.0.0 for Firefox](https://github.com/mosreebny/subscript/releases/download/v1.0.0/subscript-1.0.0.xpi)**

Requires desktop Firefox 140 or later. If Firefox downloads the signed `.xpi` without showing an install prompt, drag the file into a Firefox window and click **Add**. You can also open `about:addons`, click the gear, and choose **Install Add-on From File…**.

[Privacy notice](PRIVACY.md) · [Changelog](CHANGELOG.md) · [All releases](https://github.com/mosreebny/subscript/releases) · [Report an issue](https://github.com/mosreebny/subscript/issues)

## Get started

- **Tag accounts from a list.** In Subscript Settings, create a profile under **Manual account entry** or import a `.txt` list. Apply one or more profiles to tag matching usernames. Use **Tag appearance** to edit a profile's label and color.
- **Build a profile from public comments.** Open the toolbar popup, enter one or more subreddit names, choose a 1–5, 10, or 15-day window, and start the scan. Use **Partial Scan** to see available matches while the import runs, or **Completed Scan** to use completed results. Check coverage in Settings.
- **Back up or resume.** Use **Backup and restore** in Settings to export or restore a ZIP containing profiles and scan progress. Use **Resume scan** under **Scans** to continue a saved checkpoint. You can also import, export, and merge individual text profiles.

Tags reflect membership in an applied profile or comments found within the scan's covered dates. Archive coverage can be incomplete or delayed.

## Privacy

Saved-profile matching runs locally in Firefox. Subreddit scans and refreshes use Arctic Shift. Manual account scans also request public thread data from Reddit. Optional live gap checks are off by default. Firefox checks GitHub for extension updates. The [privacy notice](PRIVACY.md) explains what data these features send and what stays on your device.

## Development and releases

For a temporary install, open `about:debugging#/runtime/this-firefox` in Firefox, select **Load Temporary Add-on**, and choose the repository's `manifest.json`.

Run `python tools/package-addon.py` from the repository root to create the Mozilla submission ZIP under `dist/`. Submit the ZIP for unlisted signing, then attach the signed XPI to a GitHub Release tagged with its version. For 1.0.0, use the tag `v1.0.0` and filename `subscript-1.0.0.xpi`.

After the release asset is available, list its version and HTTPS download URL in `updates.json`. Keep the add-on ID and manifest update URL stable so installed copies can find new versions.
