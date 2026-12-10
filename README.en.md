# Browser X-Ray

[简体中文](README.md) · English · [Download the extension](https://github.com/GuanceCloud/Browser-X-Ray/releases/latest/download/Browser-X-Ray.zip) · [Release notes and checksum](https://github.com/GuanceCloud/Browser-X-Ray/releases/latest)

Browser X-Ray is a standalone side panel for Chrome and Edge. When a page fails or slows down, inspect requests, response bodies, Trace IDs, JavaScript stack traces, and the actions leading up to the error. Copy a summary for a teammate or save a snapshot locally. You can use it without Web RUM, changes to your site, or an observability account.

## Install and update

Use desktop Chrome 116 or later, or a version of Microsoft Edge that supports extension side panels.

1. Download [Browser-X-Ray.zip](https://github.com/GuanceCloud/Browser-X-Ray/releases/latest/download/Browser-X-Ray.zip). Extract it to a folder you can keep. Open the folder and check that it contains `manifest.json`.
2. Open `chrome://extensions` in Chrome or `edge://extensions` in Edge. Turn on **Developer mode**.
3. Click **Load unpacked** and select the folder containing `manifest.json`. Keep the folder in place while the extension is installed.
4. Find **Browser X-Ray** in the browser's extensions menu. Pin it to the toolbar for quick access.

For browser-specific instructions, see the [Chrome installation guide](https://developer.chrome.com/docs/extensions/get-started/tutorial/hello-world#load-unpacked) or the [Edge installation guide](https://learn.microsoft.com/en-us/microsoft-edge/extensions/getting-started/extension-sideloading).

**Save any records you need before updating.** Extract the new release into the original installation folder, then click **Reload** on the Browser X-Ray card in the extensions manager. Reloading clears live records. Saved snapshots keep their original expiration dates.

## Choose a language

Click the globe at the top of the panel. **Browser default** (跟随浏览器) uses Simplified Chinese when the browser's interface language is Chinese and English otherwise. Choose **简体中文** or **English** to switch immediately without refreshing the page. Your choice is saved locally for all sites. Select **Browser default** to follow the browser again.

Switching languages updates the panel, including labels on existing records and newly copied summaries. It does not translate the site's error messages, control names, response bodies, or your notes.

## Investigate your first error

Suppose you click **Save** on an order page and get an error.

1. **Enable capture before reproducing the problem.** Open the extension on the site's HTTP or HTTPS page. To record your steps, check **Include recent actions**, then click **Enable for this site**. Once the panel says **Capturing**, you can close it. Capture continues in the background.
2. **Reproduce the error.** Click **Save** on the page again. Capture starts immediately. If the error occurs during page load, refresh once after enabling capture. Earlier events cannot be recovered.
3. **Inspect the request.** Reopen the panel, select **Failed**, and expand the matching record. Check the time, method, path, status, and duration. Expand **Response body** to read the error details. Click the copy icon beside the Trace ID to copy the full ID.
4. **Check the JavaScript error.** Click **Related errors** if available, or select **Errors** and expand **Stack trace** and **Recent actions**. If the site navigated away, choose **All pages** to find the original record.
5. **Share or save the details.** Click **Copy summary** for a short report. For reproduction steps, expand **Recent actions** and click **Copy with steps**. Click **Save snapshot** before closing the tab if you need to revisit the records.

| Failed request and recent actions | JavaScript and Promise errors | Saving a snapshot |
| --- | --- | --- |
| <img src="docs/images/request-en.png" width="260" alt="HTTP 500 request with a Trace ID and five preceding actions"> | <img src="docs/images/errors-en.png" width="260" alt="Two errors with their own stack traces and recent actions"> | <img src="docs/images/save-en.png" width="260" alt="Separate options for saving recent actions and response bodies"> |

## Read the side panel

### Toolbar badge and global settings

The toolbar badge covers the current site in the current tab. A **red number** counts failed requests and JavaScript errors. If there are none, an **orange number** counts slow requests. A green dot means capture is running with no such records. Two vertical bars mean capture is paused. Canceled requests do not count toward the badge.

Click the gear in the upper right of the panel to access **Global settings**.

- Set **Slow request threshold** to 1, 3, 5, or 10 seconds. The default is 3 seconds. Changes apply across all sites to requests that finish after the change. Existing records and saved snapshots keep their original classifications.
- Expand **Enabled sites** to see where capture and action recording are enabled. Click the × beside a site and confirm to disable capture and clear its live records in every tab. Saved snapshots remain available.

### Pages, search, and filters

**Follow current page** is the default. Choose a specific path to keep it in view as you navigate, or select **All pages** to group this site's records by path in the current tab. Each request belongs to the page where it started. Page grouping ignores query strings and ordinary anchors but keeps routes such as `#/path` and `#!/path`.

Search by path, HTTP method, status code, Trace ID, error message, or function name. Search also checks stack traces and available response bodies. It ignores case and works alongside the page and record type filters.

| Filter | What it shows |
| --- | --- |
| All | Every record in the selected pages. Canceled requests are collapsed by default. |
| Failed | HTTP 400–599 responses and network errors. An application error in an HTTP 200 response does not count as a failed request. |
| Errors | Uncaught JavaScript errors and unhandled Promise rejections in the top-level page. Errors handled by the app, ordinary pop-ups, and `console.error` alone do not create records. |
| Slow | Requests that reached the threshold in effect when they finished, excluding cancellations. A slow request that fails appears under both **Failed** and **Slow**. |
| Canceled | Requests the browser reports as `net::ERR_ABORTED`. |

### Trace IDs and related records

Browser X-Ray reads `X-Trace-Id` and W3C `traceparent` from request and response headers, preferring response headers. Hover over the ID to see its source. A JavaScript error can also supply a valid string in its own `traceId` or `trace_id` property.

When a request and an error have the same Trace ID, use **Related errors** or **Related requests** to jump between them. If several records match, pick one from the list. Matching stays within the selected pages of the current live view or a single saved snapshot. If no ID is available, compare timestamps, paths, response bodies, and stack traces.

### Recent actions

Action recording is off by default. Once capture is enabled, click **Actions off** beside the site name to start recording or **Actions on** to stop. You can also toggle recording in **Site settings**. The setting applies to the site, and each tab has its own action history.

- Each failed request or JavaScript error can include up to **20 actions from the previous 60 seconds**. For requests, the cutoff is when the request started. For errors, it is when the error occurred. Actions taken while waiting for a response are excluded from that request's history.
- The extension records navigation, clicks, typing, selections, and switches between tabs within the page. It groups continuous typing and rapid repeated clicks. It records control names and omits typed values, selected values, and URL query strings. It skips sensitive fields such as passwords and verification codes, as well as rich-text editors.
- The extension first looks for a fixed name on the control or an ancestor, such as `data-guance-action-name="Save order"`. Keep user input, personal names, and business identifiers out of this attribute.
- If no usable fixed name is available, the extension checks labels, button text, accessible names, and icon hints for familiar control names. For dynamic text, it may keep only the verb, such as **Save**, or use a label such as **Button #1**. It numbers recognized custom dropdowns and options to avoid recording the selected text.
- Turning off action recording clears the rolling history. Actions already attached to a record stay with that record. Successful slow requests and canceled requests have no action history.

### Response bodies

The extension can preview HTTP 4xx and 5xx responses from Fetch or XMLHttpRequest calls made by the top-level page when the page can read the response. It uses a response copy or the existing result without resending the request.

- Previews are limited to text and JSON. The extension skips bodies larger than **8 KiB**, binary data, XML and other markup, and concurrent responses it cannot match to a single request.
- If a site adds custom methods such as `abort()` to the Promise returned by Fetch, the extension leaves the original return value intact and skips the preview. Network errors, cancellations, and browser restrictions can also prevent a preview.

## Copy, save, and clear records

| Action | What happens |
| --- | --- |
| Copy summary | Copies a summary of the record. If exactly one other record matches, it adds the related request or the first line of the related error. It omits recent actions, response bodies, full stack traces, and request URL query strings. |
| Copy with steps | Appends the record's recent actions to the summary. Expand **Response body** or **Stack trace** to copy either separately. |
| Live records → Export Markdown | Click the download icon and confirm the filtered selection. The report includes available stack traces. Choose whether to include recent actions and response bodies separately. Both options are off by default. |
| Save snapshot | Saves the records for the selected pages, page paths, browser version, and operating system. Add an optional note and choose **Include recent actions** or **Include response bodies** independently. Both are off by default. Click **View now** to open the new snapshot. |
| Saved | Check counts by type and time until expiry, or delete individual snapshots. Open a snapshot and click the pencil to edit its note. Editing does not extend the retention period. |
| Saved snapshot → Copy report or export Markdown | The report includes the stack traces, recent actions, and response bodies saved with the filtered records. Check for sensitive information before sharing. |
| Clear records | Removes live records for the selected pages. Saved snapshots are unaffected. |
| Pause or resume | Affects this site in the current tab only. Events during a pause cannot be recovered. |
| Site settings → Disable for this site | Removes the site's settings and clears its live records across all tabs. Saved snapshots remain available. |

**Search and type filters apply to the list, copied reports, and Markdown exports. Saving and clearing include every record in the selected pages.** For example, if you search for `500` and click **Clear records**, the operation also removes JavaScript errors hidden by the search in those pages. The confirmation dialog shows how many records are hidden. Records that arrive after the dialog opens are excluded.

## Permissions and privacy

- **Website access.** The extension requests HTTP and HTTPS access so it can capture cross-origin API calls. You enable capture separately for each origin. Changing the scheme, host, or port creates a different origin. Cross-origin Fetch and XHR calls from the top-level page are included automatically. Restricting site access in your browser can leave gaps in capture.
- **Live records.** Each tab keeps up to 100 recent records. Closing the tab, restarting the browser, or reloading the extension clears them.
- **Session storage.** When the storage shared by all tabs fills up, the extension removes older response bodies first, then the oldest live records if needed. The panel displays a notice when this happens. If it reports a write failure, some errors may be missing. Saved snapshots are unaffected.
- **Saved snapshots.** Snapshots are stored locally in IndexedDB. They expire after seven days and are cleaned up periodically. The extension does not automatically upload snapshots or store request bodies or complete sets of request headers. Recorded request URLs contain only the origin and path.
- **Sensitive data.** Before storing live records, the extension tries to hide common passwords, tokens, cookies, and keys in response previews, JavaScript error messages, and stack traces. When you open an older snapshot, the panel applies the same error redaction and hides bodies that look like markup in the displayed copy. The stored snapshot stays unchanged. To remove it before it expires, delete it under **Saved**.
- **Before sharing.** Paths, control names, response bodies, error messages, stack traces, and notes may still contain sensitive information. Review them before sharing.

## Run the demo, test, and build a ZIP

The release ZIP contains only the extension. To run the demo, install Node.js, clone the repository, and start the server from the repository root.

```sh
git clone https://github.com/GuanceCloud/Browser-X-Ray.git
cd Browser-X-Ray
node demo/server.mjs
```

Open the [local demo](http://127.0.0.1:4173) and enable capture and recent actions for that address. The demo page uses Chinese labels, shown below alongside their English meanings. Press Ctrl+C in the terminal to stop the server.

| Try this on the demo page | Expected result |
| --- | --- |
| Expand **筛选** (Filters), choose a time range, enter a search term, then click **保存订单** (Save order). | An HTTP 500 request and an unhandled Promise rejection share a Trace ID. Both show recent actions without the search term. The response preview hides the `token` value. |
| Click **校验订单** (Validate order). | An XHR request returns HTTP 422. Expand the response body to read the text error. |
| With the default 3-second threshold, click **发起慢请求** (Start slow request), immediately click **切换页面路径** (Change page path), then click **触发独立 JS 异常** (Trigger a JS error). | After about three seconds, select **All pages**. The slow request appears under the original page and the JS error under the new one. |
| Click **取消请求** (Cancel request). | The request appears under **Canceled**. |

### Run the regression tests

Use Node.js 24 and run these commands from the repository root. Browser tests use an isolated temporary profile. You can skip the second command if you set the `CHROME_PATH` environment variable to the full path of a local Chrome or Chromium executable.

```sh
npm ci
npx playwright install chromium
npm test
```

### Install from source and build a ZIP

To install from source, load the repository root as an unpacked extension. No build is required. To package it on macOS or Linux, run `./scripts/package.sh`. This creates `dist/Browser-X-Ray.zip` and its SHA-256 checksum using `zip`, `unzip`, and either `shasum` or `sha256sum`.
