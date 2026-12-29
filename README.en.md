# Browser X-Ray

[简体中文](README.md) · English · [Download the extension](https://github.com/GuanceCloud/Browser-X-Ray/releases/latest/download/Browser-X-Ray.zip) · [Release notes and checksum](https://github.com/GuanceCloud/Browser-X-Ray/releases/latest) · [OSS download](https://static.guance.com/browser-x-ray/latest/Browser-X-Ray.zip)

Browser X-Ray is a standalone side panel for Chrome and Edge. When a page fails or slows down, inspect requests, response bodies, Trace IDs, JavaScript stack traces, and the actions leading up to the error. Copy a summary or save a snapshot locally. With request history enabled, you can check what a successful call sent and received even if DevTools was closed. You can use it without Web RUM, changes to your site, or an observability account.

[Update an existing installation](#update-an-existing-installation) · [Investigate your first error](#investigate-your-first-error) · [Configure the Browser SDK](#configure-the-browser-sdk) · [Debug Web RUM in real time](#debug-web-rum-in-real-time) · [RUM health](#check-rum-health-and-investigate-missing-data) · [Progress and roadmap](docs/roadmap.en.md)

## Install and update

Use desktop Chrome 116 or later, or a version of Microsoft Edge that supports extension side panels.

1. Download [Browser-X-Ray.zip](https://github.com/GuanceCloud/Browser-X-Ray/releases/latest/download/Browser-X-Ray.zip). Extract it to a folder you can keep. Open the folder and check that it contains `manifest.json`.
2. Open `chrome://extensions` in Chrome or `edge://extensions` in Edge. Turn on **Developer mode**.
3. Click **Load unpacked** and select the folder containing `manifest.json`. Keep the folder in place while the extension is installed.
4. Find **Browser X-Ray** in the browser's extensions menu. Pin it to the toolbar for quick access.

For browser-specific instructions, see the [Chrome installation guide](https://developer.chrome.com/docs/extensions/get-started/tutorial/hello-world#load-unpacked) or the [Edge installation guide](https://learn.microsoft.com/en-us/microsoft-edge/extensions/getting-started/extension-sideloading).

### Update an existing installation

1. **Save any snapshots you need.** Reloading the extension clears live records and request history across all tabs, along with the active debug list. Saved snapshots keep their original expiration dates.
2. Open `chrome://extensions` or `edge://extensions` and turn on Developer mode. Find **Browser X-Ray**, check its version and look under **Details** for the folder it loads from. Keep the existing installation.
3. For example, to update to [v0.10.3](https://github.com/GuanceCloud/Browser-X-Ray/releases/download/v0.10.3/Browser-X-Ray.zip), copy the extracted files into **that same folder**, replacing matching files. Check that `manifest.json` there contains `"version": "0.10.3"`. Skip this step if you load from source and the folder is already up to date.
4. Click **Reload** (↻) on the extension card and confirm it shows **0.10.3**. Refresh any open tabs for the website, reopen the panel and enable capture for the site. You should see the **RUM debug** tab. Refreshing the website alone leaves the extension's background process unchanged.

If you still see [“Invalid capture action”](#invalid-capture-action), check the folder and version you reloaded. Updating the extension leaves the website's SDK unchanged.

## Choose a language

Click the globe at the top of the panel. **Browser default** (跟随浏览器) uses Simplified Chinese when the browser's interface language is Chinese and English otherwise. Choose **简体中文** or **English** to switch immediately without refreshing the page. Your choice is saved locally for all sites. Select **Browser default** to follow the browser again.

Switching languages updates the panel, including labels on existing records and newly copied summaries. It does not translate the site's error messages, control names, request or response bodies, or your notes.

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

## Review successful requests and recent actions

Suppose the order total looks wrong, but the API returned HTTP 200. Here's how to check what the server sent.

1. **Enable history first.** Request history is off by default. Enable capture for the site and open **Request history**. Optionally turn on recent actions and URL query parameters, then click **Enable request history for this site**. The extension remembers your settings per site and keeps capturing with the panel closed. Earlier requests cannot be recovered.
2. **Check the response and preceding actions.** Look up the orders again and reopen **Request history**. The panel lists Fetch and XHR requests from the top-level page by start time. Filter by successful, failed, slow, or canceled requests. Expand a request to see its request and response bodies and up to **20 actions in the 60 seconds before it started**. Actions are matched by time, so the same click can appear on several requests.
3. **Work back from an error.** In **Records**, expand a failed request or JavaScript error and click **Previous 60s** to see requests recorded in the preceding **60 seconds**. From **Request history**, save a single request or the filtered results. Select request bodies, response bodies, recent actions, and URL query parameters separately when saving. All four are excluded by default.

Changing the query parameter setting affects only new requests. Turning off request history for a site clears its request history across all tabs. Records and saved snapshots remain available.

### Invalid capture action

If you see this message after clicking **Enable request history for this site**, the side panel may have updated while the extension is still running an older version in the background. Refreshing the web page won't update the extension.

1. **Save any records you need first.** Reloading the extension clears live records and request history across all tabs. Saved snapshots are unaffected.
2. Open `chrome://extensions` in Chrome or `edge://extensions` in Edge. Find **Browser X-Ray** and click **Reload** (↻). If you don't see the button, turn on **Developer mode**.
3. Return to the site, reopen the side panel, and select **Request history** → **Enable request history for this site**. The panel should say “Request history enabled for this site.” Repeat an action that sends a request and check that the new request appears in the list.

## Analyze a problem

Available in v0.10.1 and later. Enable capture on the site and open **Analyze**. Reproduce the issue and choose **Refresh** in the panel. You can keep reading a snapshot while new events arrive. Navigating within the same document preserves filters and the report preview. Reloading, opening a new document or leaving this panel view closes the analysis.

1. **Timeline** shows retained actions, requests, JavaScript errors and long tasks from this site and tab. Requests use their start time, newest first. Enable recent actions for control names, request history for successful calls and RUM debug for SDK events before reproducing the problem. Existing retention limits apply. If the SDK returns status `0` without a browser-reported network failure, the panel displays **Status hidden** and excludes the request from the issue count.
2. **Correlation** uses a shared local record ID or an exact event ID within one region, app, session and view. When an entry shares both an Action ID and a Trace ID with other events, expand it to filter by either ID independently. “Nearby in time” means an action occurred in the preceding two seconds. Proximity does not prove causation. Concurrent requests without a unique match stay separate. Standalone RUM entries can overlap local records.
3. **Business errors** are off by default. With request history enabled, select a site rule such as `success = false`, `code ≠ 0` or `code ≠ 200`. Rules examine only top-level JSON fields in existing HTTP 200 previews. Use a boolean for `success` or an integer of up to nine digits or its decimal string for `code`. Unavailable, oversized or ambiguous bodies, missing fields and unsupported values are skipped. Matches retain HTTP 200 and the reason. The original request, incident count and badge remain unchanged. Turning off request history clears the rule.
4. **Page performance** reads the current top document's browser buffers on demand. LCP measures loading, INP responsiveness and CLS layout stability. Interact with the page and refresh the analysis. Missing samples show an explanation. SPA route changes do not reset document metrics. Tasks that start while capture is paused are excluded from the count, timeline and report. The timeline includes up to 100 recent browser long tasks. Browser and SDK tasks within 1 ms of both start and duration are shown once with an overlap label. Buffers may be partial. These document estimates use [Web Vitals thresholds](https://web.dev/articles/defining-core-web-vitals-thresholds).
5. **Create report** previews Markdown for up to 100 of the latest matching entries. The default replaces paths, action names and IDs with aliases. It omits bodies, query parameters, custom attributes and raw error text, retaining the error class and selected stack line and column numbers. Optional console links appear when a workspace is configured and links are available. Review the site, workspace, app and event IDs before sharing. Copy and download use exactly the previewed text. The extension does not submit the report.

For example, if an HTTP 200 response contains `{"success":false,"code":410}`, select `success = false` and filter by **Business**. Local analysis and export work without a RUM SDK or cloud connection.

## Link records to Web RUM

### Configure the Browser SDK

**Local troubleshooting works without an SDK.** To link sessions and events, the website needs a compatible Web RUM SDK. If your site already uses it, [check the SDK on the page](#check-the-sdk-on-the-page) first. Keep your existing initialization. The extension requires no special SDK flag or intake token.

| Goal | What the site needs | What to do in Browser X-Ray |
| --- | --- | --- |
| Inspect errors, request and response bodies, existing Trace IDs and recent actions | No code changes | Enable capture for the site. Turn on **Request history** before a successful call. Enable recent actions separately. |
| Link to a RUM session and view | The top-level page's `window.DATAFLUX_RUM.getInternalContext()` provides application, session and view IDs | Look for **Linked** in **Web RUM check**. [Set a workspace ID](#open-the-console-from-your-website) for filtered searches. Leave it blank to open the console home page. |
| Inspect live SDK events and locate individual requests or errors | A Browser SDK build with the live debug API | Select **RUM debug → Start debugging** before reproducing the issue. Keep the side panel open. |

**Version compatibility**　Extension v0.10.0 has been tested with [`@cloudcare/browser-rum` 3.3.28](https://www.npmjs.com/package/@cloudcare/browser-rum/v/3.3.28) and [`@cloudcare/browser-rum-slim` 3.3.28](https://www.npmjs.com/package/@cloudcare/browser-rum-slim/v/3.3.28) from npm. Both support live debugging and individual event links. Version 3.3.27 still supports session and view links. Upgrade the SDK loaded by the website for live debugging. The extension ZIP does not include the SDK.

<details>
<summary>Set up Web RUM for the first time with npm, a CDN or a private DataKit</summary>

Get the application ID and intake settings from the Web application's setup page in the console. This npm example is for a **test environment**. Run `npm install @cloudcare/browser-rum`, replace the placeholders and initialize the SDK once in the site's browser entry point.

```js
import { datafluxRum } from '@cloudcare/browser-rum'

const rumConfig = {
  applicationId: '<APPLICATION_ID>',
  site: '<PUBLIC_DATAWAY_URL>',
  clientToken: '<RUM_CLIENT_TOKEN>',
  service: 'orders-web',
  env: 'test',
  version: '1.0.0',
  sessionSampleRate: 100,
  sessionReplaySampleRate: 0,
  trackUserInteractions: true
}

datafluxRum.init(rumConfig)
```

- **Public DataWay** uses both `site` and `clientToken`. The SDK's `site` is the intake URL. **Set console URL** in the extension takes the HTTPS console URL. The optional workspace ID (`wksp_…`) belongs in the extension. Keep the Web application's own ID in `applicationId`.
- **Private DataKit** uses the same `applicationId`. Remove both `site` and `clientToken` and use `datakitOrigin: 'https://datakit.example.com'` with your actual endpoint. Check that the browser can reach it and the RUM collector is enabled.
- **CDN integration** is an alternative to npm. Use the loader provided by the console. Keep `rumConfig`, remove the import and replace the last line with `window.DATAFLUX_RUM.onReady(() => window.DATAFLUX_RUM.init(rumConfig))`. The official browser entry exposes `window.DATAFLUX_RUM` automatically. The extension cannot read an instance confined to an iframe from the top-level page.
- **Sampling and actions**　The `service`, `env` and `version` fields describe your app. The example samples every test session with replay off. Keep your production sampling and privacy settings. `trackUserInteractions: true` enables automatic click capture in the SDK. The extension tracks recent actions independently and manages its own subscription. Live debugging works without replay or calls to `addDebugSession` and `clearDebugSession` in your app.
- **Optional APM correlation** uses `allowedTracingUrls` to limit SDK trace headers to the intended APIs. Choose a `traceType` your backend supports. Cross-origin APIs must accept the headers, and your backend must send traces to the target workspace. You can inspect RUM events without configuring tracing.

For more options, see the [sample SDK integration guide](https://docs.guance.com/en/real-user-monitoring/web/app-access/).

</details>

### Check the SDK on the page

Click **Enable for this site** and perform a search on the website. Select **Web RUM check → Check again**. If the check is missing at the top of the panel, open **Site settings → Capture on this site**. **Linked confirms that the IDs are available.** To test live debugging, select **RUM debug → Start debugging**, trigger a new Fetch or XHR request and look for a new Resource event.

For troubleshooting, developers can run this read-only check in the top-level page's console. It omits IDs, intake URLs and tokens.

```js
(() => {
  const sdk = window.DATAFLUX_RUM
  const ctx = sdk?.getInternalContext?.()
  return {
    sdkFound: !!sdk,
    hasIds: !!(ctx?.application?.id && ctx?.session?.id && ctx?.view?.id),
    debugSession: sdk?.getDebugSession?.()
  }
})()
```

| Result | Next step |
| --- | --- |
| `sdkFound: false` | Check that the SDK loads in the top-level page. Check again after asynchronous loading finishes. |
| `hasIds: false` | Check initialization and whether the session was sampled. With `trackViewsManually: true`, confirm the site has called `startView()`. |
| `debugSession: false` | The SDK is ready. Start debugging. |
| `debugSession: true` | A debugger is attached to this page. Stop the active session in the other panel or tool first if needed. |
| `debugSession: undefined` | Wait for initialization and retry. If the page is already linked, upgrade the SDK the site actually loads and refresh the page. Older SDKs can expose placeholder methods with the same names. |

### Inspect linked records

1. Once the check shows **Linked**, reproduce the issue on the site. New records capture the available context. The extension cannot recover the original context for earlier requests.
2. Expand a record in **Records** or **Request history**, then open **Web RUM**. Fetch and XHR records retain the IDs from the start of the request, even if the page changes before the response arrives. JavaScript errors and unhandled Promise rejections use the context at the time of the error. An Action ID appears only when the SDK provides one and the match is unambiguous. The extension’s recent actions feature works independently.
3. Copy one ID using its icon or click **Copy Web RUM IDs** to copy all of them. To find records from the same session in the current list, select **All pages** and paste the Session ID into search. Select **Include Web RUM IDs** when saving or exporting if needed. **Copy summary** omits these fields.

### Debug Web RUM in real time

> v0.10.1 adds automatic resume and **Last received**. In v0.10.0, switching tabs clears the list and you need to restart debugging.

1. [Check SDK support](#check-the-sdk-on-the-page), enable capture for the site, open **RUM debug** and click **Start debugging**. Full, DOM and Slim builds with the live debug API all work.
2. Keep the panel open and perform an action such as saving an order. The panel shows **View, Action, Resource, Error and Long Task** events with the newest timestamps first. Filter by type or search by path, action name, custom attribute or ID. The SDK may update the same View more than once.
3. Expand an event to see its service, environment, version, session sampling, IDs, and any available status and duration. By default only filtered custom attribute names appear. Select **Preview custom attribute values** before starting to see up to 12 simple values. Strings are limited to 100 characters. Nested values and common sensitive fields are excluded. Previews can still contain business data.
4. Select **Filtered** to see events that the SDK reports as rejected by `beforeSend`, rate limited or outside a tracked session. These rows show only type, time and reason. Disabled collectors, events processed before debugging and requests that never reach SDK event assembly do not appear.

**Collected** means the SDK accepted the event. Cards show when the event occurred. **Last received** shows when the panel received the latest debug events. To detect repeated clicks, the SDK may wait about a second after a single click before producing an Action. The panel displays the event without waiting for a network upload.

**Last batch** shows the most recent visible upload status for this page. A batch can contain many events. HTTP 200 alone cannot confirm individual ingestion. If the RUM viewer initially shows no data, keep the same event ID and time range and click **Refresh** in the viewer a little later. You can leave the original page open without repeating the action.

<details>
<summary>Example · Find a single HTTP 500 resource in the console</summary>

<img src="docs/images/rum-debug-en.png" width="320" alt="Example order request in RUM debug showing its resource and trace IDs, console links and custom attributes">

</details>

**Returning from the console** — Keep the side panel open and switch back to the original browser tab. Debugging pauses while you are away and resumes on the same page with your events, filters and expanded details intact. Events processed while away are skipped. Start debugging separately in each tab, even for identical URLs.

Debugging is off by default. It leaves sampling, replay and `beforeSend` unchanged. A green dot shows that debugging stays active in **Records**, **Request history** and **Analyze**. The panel keeps receiving events and linking IDs, then updates the list when you return to **RUM debug**. Each debugged tab keeps its last 100 events in memory. The trash button clears the list and keeps listening. Stopping debugging, pausing or disabling capture, closing the tab, reloading or loading a new document ends debugging for that page. Closing the panel clears all its debug lists.

If the same Fetch response, XHR or error object uniquely matches an event in the same app, session and view, its event ID is added to the record and to request history if enabled. Matched IDs stay with the original records after debugging stops. Custom attribute previews are never included in snapshots or reports.

### Check RUM health and investigate missing data

**Available in the standard build since v0.10.3.** You can run local checks without signing in. Cloud checks require a [registered test build](#check-an-individual-event-in-the-panel) and a temporary read-only grant.

1. Enable capture on your site and open **RUM debug → RUM health**. You can check SDK readiness, the available App ID, session context and the last upload before starting a debug session.
2. Select **Start debugging**, interact with the page and select **Recheck**. The panel picks the latest sample of each type in the current app, session and view from the debug list. It shows View, Action, Resource, Error and Long Task separately. New arrivals trigger a hint and leave the selected samples in place. Recheck if a sample is evicted.
3. Expand **Troubleshooting** for suggested checks. In a connected build, select **Check** beside a sample. The sample and its event card share the result, retries and stop control. **Recheck** refreshes local evidence without starting a batch query. Results stay in panel memory.

| Status | Meaning and next step |
| --- | --- |
| SDK not detected or incomplete context | Check the SDK script, initialization and session sampling in the top page. Missing IDs alone cannot establish the sampling decision. |
| Not observed | No sample is available in this view. Check when debugging started, which events are enabled and whether the interaction occurred. A page may have no errors or long tasks. |
| Session not tracked, filtered by `beforeSend` or SDK rate limit | The SDK reported the reason. These records carry only a type, time and reason. Counts cover the debug list and cannot be tied to a particular view or request. |
| Collected or HTTP 200 | The SDK accepted the sample or the last upload succeeded. Neither confirms ingestion of an individual event. Use Network to inspect a hidden status. |
| Not found yet or access denied | Allow for ingestion delay and retry. If still missing or access is denied, check the authorized workspace, application and RUM permissions. Saved links have their own workspace setting. |
| Found | That sample is visible in the authorized workspace. Select **Found** to open its viewer. Check other samples individually. |

### Check an individual event in the panel

**Available in registered test builds only.** The public ZIP includes local checks and omits cloud controls. Use the same Browser SDK that supports live debugging. The site administrator must first [register the site and extension](docs/cloud-connection.en.md).

1. On the business website, start **RUM debug**. When the extension detects a single registered intake site, select **Connect to console**.
2. Sign in on the consent page and choose a workspace. The first page lists up to 100 workspaces. Select **Load More** to see the next page. Check the account, site and application, then select **Allow for 15 minutes**. You can close every console tab once connected. Your link preferences stay unchanged.
3. Expand a View, Action, Resource, Error or Long Task with an exact ID and select **Check event**. A match offers **View event** in the authorized workspace. A View match confirms visibility of the view, not a particular update.
4. **Not found yet** may reflect a delay or restricted visibility. The extension can retry once each at 15, 45 and 90 seconds after the first click. Stop at any time. Incomplete queries, access denial and expiry are shown separately. Select **Disconnect** to end access or **Switch** to authorize another workspace.

### Open the console from your website

On a site using the Web RUM SDK, expand **Web RUM** at the top of the panel or inside a record. You don't need an open console tab or an API key.

- **Open the site**. The extension identifies the console from a recognized public RUM intake address visible to the browser. **Open console** opens the console home page in a new tab without workspace, application, session or time parameters.
- **Find this session**. Click **Set workspace**, check the console URL, enter the workspace ID (`wksp_…`) and save. **View session** filters the session explorer by application and Session ID. The top panel uses the time of the check. An individual record uses the time the request started or the error occurred. Sign in with an account that has access to the workspace.
- **Use a proxy or private DataKit**. If the extension cannot identify a single site, click **Set console URL**. Enter a trusted HTTPS console URL such as `https://console.example.com`. Omit intake URLs, tokens and query parameters.

Browser X-Ray stores workspace settings on this device for each website, App ID and detected console. For example, the same app can have separate workspaces in CN3 and CN4. Clear the workspace ID and save to open only the home page again. **Reset** clears the current site's link settings. Disabling capture clears all console link settings for that website.

When the extension identifies a single public console at request start or when an error occurs, it keeps that site with the record. A request that finishes after a region change still uses the original region's workspace settings. Snapshots include the detected public console address only if you select **Include Web RUM IDs**. They omit the workspace ID and intake token.

### Investigate a record

After setting a workspace ID, expand **Web RUM** in a record or open a live debug event. If saving an order fails, open **This resource** to check the request, then **Replay** to see what happened before the failure. Exact searches open a viewer filtered by the event ID. They require matching data and access.

| Link | What opens in the console |
| --- | --- |
| View session, View | Search by Session ID or View ID from four hours before to one minute after the event. |
| This resource, This error, This long task | Search by the Resource ID, Error ID or Long Task ID generated by the SDK. |
| Resources, Errors | Requests offer **Resources** and JavaScript errors offer **Errors**. Both search by View ID within one minute either side of the request start or error. Use the time and path or error message to identify the right result. |
| Action, Long tasks | **Action** appears when an Action ID is available. **Long tasks** searches the same View ID and time window for stalls. |
| APM trace | Search the configured console site and workspace by Trace ID within five minutes of the request start. Prefer the matched SDK Trace ID, then a valid ID from the request record. A header explicitly marked unsampled is insufficient. The backend must send traces to this workspace. |
| Trace logs | Filter logs by Trace ID within five minutes on either side of the event. Matching logs and access are required. |
| Error Center · time range | Filter by RUM source and five minutes on either side of the error. Multiple groups may match. Use **This error** to look up the raw event by Error ID. |
| App source maps | Open source map management for the app. Check the original error details for mapped frames when a matching version and access are available. |
| Replay | Seek to ten seconds before the request ended or the error occurred. An existing recording and access are required. The top panel uses the time of the check. |

Standard links send the workspace, app, relevant IDs and time to the console only when you follow them. The link excludes the business page path, request parameters, bodies, error stacks and intake tokens. The extension leaves sampling unchanged, never starts recording and never uploads data automatically.

**Why does View session show no data?** A new view can appear before the session summary. Return to the original tab, expand the same record and click **View** to search by View ID. Try the session again later. If both lists are empty, check the intake site, workspace, application and time range.

**Why are some IDs missing?** The SDK may still be loading, or the page may have cached a request function before capture started. When several requests to the same endpoint overlap, the extension shows only IDs it can reliably match. If the match is ambiguous, it omits the association.

### Web RUM check

Expand **Web RUM check**, trigger an API call on the current page and click **Check again**. The panel lists SDK availability and version when available, context IDs, the latest visible `/v1/write/rum` status, the detected console, outgoing trace headers and replay status. Expand **Troubleshooting** for suggestions. **Copy diagnostics** includes available RUM IDs and suggestions. Review them before sharing.

- **No API calls observed**. Trigger a Fetch or XHR call on the current page. Successful calls count even with request history off. The check ignores standard SDK uploads for RUM, logs and replay. It keeps the observation, protocol and sampling flag in worker memory for the current document, page path, app, session and view. The check does not retain the API URL or Trace ID. Trigger another call after navigation, resuming capture or a worker restart.
- **Not sampled**. A request header may carry a Trace ID even when the SDK omits it from the RUM resource. Expand **Web RUM** on the request and click **Resources** to search by View ID and request time.
- **None observed** under **Last trace header**. Check the SDK's `allowedTracingUrls` and tracing sample rate. A response Trace ID alone cannot confirm that the outgoing request carried a trace header.
- **Status unavailable**. A proxy may change the intake path and the browser may hide cross-origin status codes. **Linked** means the extension obtained IDs locally. HTTP 200 and sampling flags cannot confirm ingestion.

## Read the side panel

For long paths, hover over the collapsed request header or focus it with Tab to scroll the path horizontally. With reduced motion enabled, expand the card to read the full path.

### Toolbar badge and global settings

The toolbar badge covers the current site in the current tab. A **red number** counts failed requests and JavaScript errors. If there are none, an **orange number** counts slow requests. A green dot means capture is running with no such records. Two vertical bars mean capture is paused. Canceled requests do not count toward the badge.

Click the gear in the upper right of the panel to access **Global settings**.

- Set **Slow request threshold** to 1, 3, 5, or 10 seconds. The default is 3 seconds. Changes apply across all sites to requests that finish after the change. Existing records and saved snapshots keep their original classifications.
- Expand **Enabled sites** to see where capture, actions and request history are enabled. Click the × beside a site and confirm to disable capture and clear its live records in every tab. Saved snapshots remain available.

### Pages, search, and filters

**Records** defaults to **Follow current page**. **Request history** defaults to **All pages**. Choose a specific path to keep it in view as you navigate, or select **All pages** to group this site's records by path in the current tab. Each request belongs to the page where it started. Page grouping ignores query strings and ordinary anchors but keeps routes such as `#/path` and `#!/path`.

Search by path, HTTP method, status code, Trace ID, Web RUM ID, error message, or function name. Search also checks action names, stack traces, request and response bodies, and captured URL parameters. A badge identifies matches in collapsed details. It ignores case and works alongside the page and record type filters.

| Filter in Records | What it shows |
| --- | --- |
| All | Every record in the selected pages. Canceled requests are collapsed by default. |
| Failed | HTTP 400–599 responses and network errors. An application error in an HTTP 200 response does not count as a failed request. |
| Errors | Uncaught JavaScript errors and unhandled Promise rejections in the top-level page. Errors handled by the app, ordinary pop-ups, and `console.error` alone do not create records. |
| Slow | Requests that reached the threshold in effect when they finished, excluding cancellations. A slow request that fails appears under both **Failed** and **Slow**. |
| Canceled | Requests the browser reports as `net::ERR_ABORTED`. |

### Trace IDs and related records

Expand a record to see the source, protocol and available sampling flag. When a response echoes the same Trace ID, Browser X-Ray fills in missing protocol and sampling information from the request. If the IDs conflict, the valid response ID wins. If the response has no valid ID, the extension uses the request ID. It recognizes `X-Trace-Id`, W3C `traceparent`, `x-gc-trace-id`, DDTrace, Zipkin B3 single and multiple headers, Jaeger and SkyWalking `sw8`. A JavaScript error can also supply a valid string in its own `traceId` or `trace_id` property.

For convertible 64-bit IDs, expand **Decimal** or **Hexadecimal** to copy the other representation. Search accepts either form. In dual-header W3C 64-bit mode, the extension displays the decimal RUM ID when both headers represent the same value. It keeps the original hexadecimal ID available for copying and matching related errors. It never truncates 128-bit IDs.

When a request and an error have the same Trace ID, use **Related errors** or **Related requests** to jump between them. If several records match, pick one from the list. Matching stays within the selected pages of the current live view or a single saved snapshot. If no ID is available, compare timestamps, paths, response bodies, and stack traces.

### Recent actions

Action recording is off by default. Once capture is enabled, click **Actions off** beside the site name to start recording or **Actions on** to stop. You can also toggle recording in **Site settings**. The setting applies to the site, and each tab has its own action history.

- Failed requests and JavaScript errors in **Records**, as well as all requests in **Request history**, can include up to **20 actions from the previous 60 seconds**. For requests, the cutoff is when the request started. For errors, it is when the error occurred. Actions taken while waiting for a response are excluded from that request's history.
- The extension records navigation, clicks, typing, selections, and switches between tabs within the page. It groups continuous typing and rapid repeated clicks. It records control names and omits typed values, selected values, and URL query strings. It skips sensitive fields such as passwords and verification codes, as well as rich-text editors.
- The extension first looks for a fixed name on the control or an ancestor, such as `data-action-name="Save order"`. Keep user input, personal names, and business identifiers out of this attribute.
- If no usable fixed name is available, the extension checks labels, button text, accessible names, and icon hints for familiar control names. For dynamic text, it may keep only the verb, such as **Save**, or use a label such as **Button #1**. It numbers recognized custom dropdowns and options to avoid recording the selected text.
- Turning off action recording clears the rolling history. Actions already attached to a record stay with that record. In **Records**, successful slow requests and canceled requests have no action history.

### Request and response bodies

**Enabling request history also enables request body capture.** This covers JSON, plain text, and URL-encoded forms up to **16 KiB**. Actions omit typed values, but submitted requests and responses may contain them. The extension skips the entire request body for sensitive endpoints such as login and password changes, or when it detects password or verification fields such as `password`, `pwd`, or `smsCode`. For other requests it tries to hide sensitive values such as `token`. Changing the URL query parameter setting does not affect request body capture. File uploads, binary or streamed bodies, and bodies the browser does not expose are skipped. The request details explain why.

The extension can preview text and JSON responses from Fetch or XMLHttpRequest calls made by the top-level page when the page can read the response. It uses a response copy or the existing result without resending the request. When the browser has already parsed an XHR response as JSON and may have rounded a large integer, the extension skips the preview and explains why.

- **Records** previews only HTTP 4xx and 5xx responses up to **8 KiB**. **Request history** also previews successful responses, with a **64 KiB** limit per response. The extension skips bodies over the applicable limit, binary data, XML and other markup, and concurrent responses it cannot match to a single request.
- If a site adds custom methods such as `abort()` to the Promise returned by Fetch, the extension leaves the original return value intact and skips the preview. Network errors, cancellations, and browser restrictions can also prevent a preview.

## Copy, save, and clear records

| Action | What happens |
| --- | --- |
| Copy summary | Copies a summary of the record. If exactly one other record matches, it adds the related request or the first line of the related error. It omits recent actions, request and response bodies, full stack traces, and request URL query strings. |
| Copy with steps | Appends the record's recent actions to the summary. Expand **Response body** or **Stack trace** to copy either separately. |
| Records → Export Markdown | Click the download icon and confirm the filtered selection. The report includes available stack traces. Recent actions, response bodies, and Web RUM IDs are separate options, all off by default. |
| Records → Save snapshot | Saves the records for the selected pages, page paths, browser version, and operating system. You can add a note. Recent actions, response bodies, and Web RUM IDs are separate options, all off by default. Click **View now** to open the new snapshot. |
| Request history → Save results or export Markdown | Includes only filtered records. Request bodies, response bodies, recent actions, URL query parameters, and Web RUM IDs are separately opt-in. A single saved request uses its method and path as the title when the note is blank. |
| Saved | Check counts by type and time until expiry, or delete individual snapshots. Open a snapshot and click the pencil to edit its note. Editing does not extend the retention period. |
| Saved snapshot → Copy report or export Markdown | The report includes the stack traces, recent actions, and response bodies saved with the filtered records. To include saved Web RUM IDs, select the option again after opening the snapshot. Check for sensitive information, especially any saved request bodies and URL query parameters, before sharing. |
| Clear records | Clears the selected pages in the current view. Clearing request history includes requests outside the 60-second window and those hidden by filters. Saved snapshots are kept. |
| Pause or resume | Affects this site in the current tab only. Events during a pause cannot be recovered. |
| Site settings → Disable for this site | Removes the site's settings and clears its live records across all tabs. Saved snapshots remain available. |

**In Records, search and type filters apply to the list, copied reports, and Markdown exports. Saving and clearing include every record in the selected pages.** For example, if you search for `500` and click **Clear records**, the operation also removes JavaScript errors hidden by the search in those pages. The confirmation dialog shows how many records are hidden. Records that arrive after the dialog opens are excluded.

## Permissions and privacy

- **Website access.** The extension requests HTTP and HTTPS access so it can capture cross-origin API calls. You enable capture separately for each origin. Changing the scheme, host, or port creates a different origin. Cross-origin Fetch and XHR calls from the top-level page are included automatically. Restricting site access in your browser can leave gaps in capture.
- **Local installation check.** Starting with v0.10.2, the [Web RUM guide](docs/cloud-connection.en.md#open-the-debugging-guide-in-the-console) can detect the extension on supported consoles and local development hosts even with capture off. The check only signals availability. It sends no network request, starts no capture and grants no cloud access.
- **Optional cloud checks.** Registered builds use `identity` for consent and `offscreen` to keep an active connection in memory. Connection includes the App ID. Each manual check and its bounded retries send the capability name, event type, event ID and occurrence time to the registered API. The temporary credential stays in background memory. The panel receives a connection summary. Extension storage, snapshots and exports exclude the credential. Closing the console keeps access active. Reconnect after a browser restart, extension reload or expiry. If only local removal is confirmed, remote access may last until expiry. If local removal is uncertain, checks pause. Select **Retry disconnect**.
- **Live records.** Each tab keeps up to 100 entries in **Records**. **Request history** separately keeps up to **200 requests per tab** from the last **10 minutes**. All sites and tabs share a history budget of about **4 MiB**, so older requests can disappear sooner. Closing a tab clears its temporary records. Restarting the browser or reloading the extension clears all temporary records.
- **Session storage.** When space runs low, the extension clears older request history entries first, followed by older failure previews and, if needed, the oldest entries in **Records**. If the panel reports a write failure, some entries may be missing. Saved snapshots are unaffected.
- **Saved snapshots.** Snapshots are stored locally in IndexedDB. They expire after seven days and are cleaned up periodically. The extension does not automatically upload snapshots or store complete sets of request headers. A snapshot includes request bodies only if you select that option when saving from request history. Recorded request URLs contain only the origin and path by default. If you enable URL query parameters in **Request history**, the extension records names and values separately and tries to skip sensitive parameters.
- **Sensitive data.** Before storing live records, the extension tries to hide common passwords, tokens, cookies, and keys in request bodies, response previews, JavaScript error messages, and stack traces. When you open an older snapshot, the panel applies the same error redaction and hides bodies that look like markup in the displayed copy. The stored snapshot stays unchanged. To remove it before it expires, delete it under **Saved**.
- **Before sharing.** Paths, query parameters, control names, request and response bodies, error messages, stack traces, and notes may still contain sensitive information. Review them before sharing.

## Run the demo, test, and build a ZIP

The release ZIP contains only the extension. To run the demo, install Node.js, clone the repository, and start the server from the repository root.

```sh
git clone https://github.com/GuanceCloud/Browser-X-Ray.git
cd Browser-X-Ray
node demo/server.mjs
```

Open the [local demo](http://127.0.0.1:4173) and enable capture and recent actions for that address. If the port is in use, run `PORT=4188 node demo/server.mjs` and open the address printed in the terminal. The demo page uses Chinese labels, shown below alongside their English meanings. Press Ctrl+C in the terminal to stop the server.

| Try this on the demo page | Expected result |
| --- | --- |
| Enable request history and URL query parameters. Close the panel, click **查询订单** (Look up orders) once, then reopen the panel. | Both the Fetch POST and XHR GET return 200. They show the same click and different Trace IDs. For `/orders/search`, check the `limit=20` parameter and the status 已支付 (paid) in the request body. The `token` values are hidden in both the request and response bodies. |
| Expand **筛选** (Filters), choose a time range, enter a search term, then click **保存订单** (Save order). | An HTTP 500 request and an unhandled Promise rejection share a Trace ID. Both show recent actions without the search term. The response preview hides the `token` value. |
| Click **校验订单** (Validate order). | An XHR request returns HTTP 422. Expand the response body to read the text error. |
| With the default 3-second threshold, click **发起慢请求** (Start slow request), immediately click **切换页面路径** (Change page path), then click **触发独立 JS 异常** (Trigger a JS error). | After about three seconds, select **All pages**. The slow request appears under the original page and the JS error under the new one. |
| Click **取消请求** (Cancel request). | The request appears under **Canceled**. |

### Test with a real SDK build

Set `XRAY_RUM_SDK` to a local Browser SDK bundle to enable the **Web RUM 联调** section. Leave it unset for the standalone demo.

```sh
XRAY_RUM_SDK=/path/to/browser-sdk/packages/rum/bundle/dataflux-rum.js node demo/server.mjs
```

Open the local demo, start debugging and try **自定义操作** (custom action), **触发 beforeSend 过滤** (filtered event), **模拟长任务** (long task) and **保存订单** (save order). Compare the IDs in the debug list and the failed records. The demo sends events only to the local server. The extension ZIP does not include the SDK.

### Run the regression tests

Use Node.js 24 and run these commands from the repository root. Browser tests use an isolated temporary profile. You can skip the second command if you set the `CHROME_PATH` environment variable to the full path of a local Chrome or Chromium executable.

```sh
npm ci
npx playwright install chromium
npm test
```

Set the bundle path to include real SDK correlation tests, for example `XRAY_RUM_SDK=/path/to/dataflux-rum.js npm test`.

### Install from source and build a ZIP

To install from source, load the repository root as an unpacked extension. No build is required. To package it on macOS or Linux, run `./scripts/package.sh`. This creates `dist/Browser-X-Ray.zip` and its SHA-256 checksum using `zip`, `unzip`, and either `shasum` or `sha256sum`.

See the [release guide](docs/release.md) for GitLab CI, OSS and GitHub Releases.
