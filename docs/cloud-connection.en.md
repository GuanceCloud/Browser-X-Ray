# Console authorization and individual RUM event checks

[User guide](../README.en.md#check-an-individual-event-in-the-panel) · [Progress and roadmap](roadmap.en.md) · [简体中文](cloud-connection.md)

**Updated December 29, 2026.** The standard v0.10.3 build supports local installation checks, RUM health checks, troubleshooting, live debugging and links to the console. Only registered test builds offer **Connect to console** and cloud event checks. A Browser SDK that already supports live debugging needs no new settings.

## Open the debugging guide in the console

On Web RUM pages with browser debugging configured, both standard and registered builds can respond to a local installation check. When the console detects the extension, the guide starts with workspace setup. The check only signals availability. It passes no account, application or workspace details and neither starts capture nor grants access to cloud event checks.

Return to the guide after installation to check again. If you still see the download button, make sure the extension supports detection and has access to the console, then refresh the page. Detection covers recognized consoles, consoles configured in registered builds and local development.

## Use on a business website

1. Enable capture for the site, start **RUM debug** and perform an action. Browser X-Ray identifies the console from the visible intake origin. The website, intake and console can be on three different hosts.
2. Select **Connect to console**, sign in and choose a workspace. The first page lists up to 100 workspaces. Select **Load More** to fetch the next page. You can retry a failed page without losing the current selection. Always select it explicitly, even when the same App ID exists in multiple workspaces. Check the site, member account, Web application and App ID. Select **Allow for 15 minutes**. Denying access creates no connection.
3. Once the panel shows **Console connected**, the workspace, application and expiry, close all console tabs if you like. Keep the business page and panel open. Your console default workspace and manually saved link settings stay unchanged.
4. Expand an event and select **Check event**. The extension checks one event at a time and never scans your history in bulk. After a match, **View event** opens the query in the authorized workspace. Existing links still use your manual settings.
5. Choose **Switch** to authorize another workspace. A successful switch clears earlier results. If the previous grant expires while you switch, the new authorization can still finish. Canceling a switch restores the previous grant only if it is still valid. **Disconnect** stops checks, clears the local connection and requests server revocation. If you see **Disconnected locally**, server access may last until expiry. If the extension cannot confirm local removal, it pauses checks. Select **Retry disconnect**.

## Interpret the result

| Panel state | Meaning and next step |
| --- | --- |
| No connection control | Check the package, callback registration, SDK debugging session and visible intake. An unknown or ambiguous destination disables cloud checks. A manual console URL only controls ordinary links |
| Collected or last batch HTTP 200 | These confirm SDK acceptance or a successful batch request. Individual checks require exact IDs. Filtered events, missing IDs and event types unavailable on this site have no check button |
| Event found | This member can see the ID in the specified application and time range. Views can update repeatedly. A match confirms visibility of the view |
| Not found yet | Ingestion delay, visibility and clock differences can all matter. At most one attempt at 0, 15, 45 and 90 seconds from the first click. Stop the check or retry manually |
| Too many checks | The extension honors `Retry-After` and skips earlier retry slots. Each site, account and workspace combination allows 12 requests per minute and one concurrent request |
| Access denied or expired | Check the member, workspace, Web application and RUM query permissions. Invalid credentials clear the connection. Reconnect to continue. The extension never tries other workspaces |
| Incomplete query or network unavailable | The result remains unknown. Check the network or service and try again manually. Existing links remain available when the feature is off |

Closing the panel, stopping debugging, switching documents or leaving the debugging tab cancels the current check. If the site was unknown when an event occurred, you can check it only in the original session and view. Leaving that view or removing the event from the list stops retries. Events with a known site can continue across views in the same application. Reconnect after restarting the browser, reloading the extension or reaching expiry. Closing console tabs leaves the grant active.

## Register a test site and build

Local troubleshooting works on ordinary websites. This setup is only for consoles that support the RUM event check API. The only accepted callback path is `/browser-xray`, regardless of the site. Register the same full callback URL in the extension, console and backend.

Chrome Web Store publication is optional. A site administrator registers the build once. Each user extracts the same ZIP and loads the unpacked extension.

1. For a team using an unpacked build, keep the `clientId` and `redirectUri` in the [registration example](cloud-registration.example.json). `xray_chrome` is the agreed client name. The build script puts the [public key](../scripts/unpacked-public-key.txt) in [manifest.key](https://developer.chrome.com/docs/extensions/reference/manifest/key) only for a matching callback. The ID then stays the same across directories. Ordinary builds keep their existing identity and permissions. The key fixes the ID. Each connection still requires consent.
2. **The backend `browserXray` section is optional.** Cloud checks are off by default. To enable them, merge the following settings into the top-level configuration of the backend Front service.

```yaml
browserXray:
  enabled: true
  clients:
    xray_chrome: https://napckkknfddifhfogahkgngpdjgaggkd.chromiumapp.org/browser-xray
```

**Both `consoleOrigin` and `issuer` are optional.** Omit both keys when the site URLs match the registered build. If only one differs, override just that key under `browserXray`. An explicit empty value disables cloud checks.

- `consoleOrigin` defaults to the console address of the site’s default brand. Use an HTTPS origin such as `https://console.region.example` for an override.
- `issuer` defaults to the API origin from `frontApiServerUrlPrefixFormat` plus `/api/v1/browser_xray`. Only an empty prefix triggers a lookup of `endpoint.console_api` in `AllSiteCfgSet` for the matching brand, site and console. The backend does not convert HTTP to HTTPS. For an HTTP prefix, set `issuer` to the registered HTTPS API origin with the same path, for example `https://api.region.example/api/v1/browser_xray`.

3. **The console setting `browserXrayClients` is optional.** The console hides the browser debugging entry by default. To show it and enable authorization, merge the following fields into `window.DEPLOYCONFIG`. Match the client and callback to the backend. No build variable is required.

```json
{
  "browserXrayClients": {
    "xray_chrome": "https://napckkknfddifhfogahkgngpdjgaggkd.chromiumapp.org/browser-xray"
  }
}
```

The consent route is `/browser-xray/authorize`. Disable replay, payload logging and embedding on this route. Set `Referrer-Policy: no-referrer` and `Content-Security-Policy: frame-ancestors 'none'`.

4. Copy the [registration example](cloud-registration.example.json) to `registrations.json` in the extension root. `siteId` must match the backend's `currentEnvRegionInfo`. Match the `clientId`, `redirectUri` and endpoints exactly across all three components. Use HTTPS origins for `api`, `console` and `intakes`. Exclude intake tokens, API keys, login data and customer data.
5. Use Node.js 24 in the extension root. The command creates `dist/Browser-X-Ray-cloud.zip` and a checksum separately. Running `./scripts/package.sh` without arguments still creates `Browser-X-Ray.zip`. Only registered builds request `identity` and `offscreen`. Check the ID of the installed build against the registered callback.

```sh
./scripts/package.sh --cloud registrations.json
```

6. Open `chrome://extensions`, enable Developer mode, choose **Load unpacked**, and select the extracted directory containing `manifest.json`. Verify that the ID is `napckkknfddifhfogahkgngpdjgaggkd`. A new ID uses separate storage. Keep the old directory and avoid enabling both extensions on the same site.
7. For other distributions, register the exact result of [`getRedirectURL('browser-xray')`](https://developer.chrome.com/docs/extensions/reference/api/identity#method-getRedirectURL) for each build. Keep different IDs in separate builds. Moving an unpacked extension without a fixed key may change the ID. A callback mismatch disables cloud checks.

## Data and API boundaries

All operations use POST under `/api/v1/browser_xray`. Three authorization operations manage a short-lived connection. Five event types share one read-only diagnostic endpoint.

| Path | Caller and purpose |
| --- | --- |
| `/oauth/authorize` | The console submits an explicit allow or deny decision using its existing member login. Approval yields a single-use code valid for 60 seconds |
| `/oauth/token` | The worker verifies the callback, `state` and `iss`, then exchanges the code with PKCE S256 for up to 15 minutes of `rum:event:check` access. No refresh token |
| `/diagnose` | The worker sends only `capability=rum.event.check`, `eventType`, `eventId` and `occurredAtMs`. The grant defines the site, member, workspace, application and allowed types |
| `/oauth/revoke` | The worker revokes this connection. Other workspaces and existing console sessions remain unchanged |

Requests match `view_id`, `action_id`, `resource_id`, `error_id` or `long_task_id`. The server accepts millisecond timestamps from 24 hours ago through 60 seconds ahead. Each query covers 60 seconds on either side of that event. A successful response contains `found` or `not_found_yet` and the check time.

The extension does not read console login cookies. Only a successful connection creates an [offscreen document](https://developer.chrome.com/docs/extensions/reference/api/offscreen). Its dedicated worker holds the temporary token in memory. The extension service worker connects over a private channel and can reconnect after suspension. The panel receives a summary. Storage change events contain no credential. Disconnecting the last local grant closes the document. Expired grants are removed automatically. Checks exclude business URLs, bodies, action trails, exception stacks, custom attributes and screenshots. After connection, checks and revocation work without any console tabs. This grant does not allow error details, logs, replays or snapshot submissions.

## Validation and rollout

Isolated Chrome tests used a native panel, real SDK uploads, the console consent page, backend authorization, query preprocessing and a dedicated Redis instance. The member directory, applications, audit delivery and final query store used test doubles. Tests covered exact matches for all five types with the console closed and offline, worker restarts, denial, bounded retries, disconnect, permission changes and expired credentials.

Before rollout, verify the registered Chrome and Edge callbacks, membership, gateway, query store, audit delivery, limits and billing on an approved test site. For rollback, stop new grants and checks, revoke access or rotate the site's `epoch`, then disable the feature and remove registrations. Keep unrelated caches intact.
