# Guance connection and individual RUM event checks

[User guide](../README.en.md#check-an-individual-event-in-the-panel) · [Progress and roadmap](roadmap.en.md) · [简体中文](guance-connection.md)

**Updated December 28, 2026.** The standard v0.10.2 build supports local installation checks, troubleshooting, live debugging and links to Guance. Only registered test builds offer **Connect Guance** and cloud event checks. A Browser SDK that already supports live debugging needs no new settings.

## Open the debugging guide in the console

On Web RUM pages with browser debugging configured, both standard and registered builds can respond to a local installation check. When the console detects the extension, the guide starts with workspace setup. The check only signals availability. It passes no account, application or workspace details and neither starts capture nor grants access to cloud event checks.

Return to the guide after installation to check again. If you still see the download button, make sure the extension supports detection and has access to the console, then refresh the page. Detection covers built-in Guance consoles, consoles configured in registered builds, Testing and local development.

## Use on a business website

1. Enable capture for the site, start **RUM debug** and perform an action. Browser X-Ray identifies the Guance site from the visible intake origin. The website, intake and console can be on three different hosts.
2. Select **Connect Guance**, sign in and choose a workspace. The first page lists up to 100 workspaces. Select **Load More** to fetch the next page. You can retry a failed page without losing the current selection. Always select it explicitly, even when the same App ID exists in multiple workspaces. Check the site, member account, Web application and App ID. Select **Allow for 15 minutes**. Denying access creates no connection.
3. Once the panel shows **Guance connected**, the workspace, application and expiry, close all console tabs if you like. Keep the business page and panel open. Your console default workspace and manually saved link settings stay unchanged.
4. Expand an event and select **Check in Guance**. The extension checks one event at a time and never scans your history in bulk. After a match, **View event** opens the query in the authorized workspace. Existing links still use your manual settings.
5. Choose **Switch** to authorize another workspace. A successful switch clears earlier results. If the previous grant expires while you switch, the new authorization can still finish. Canceling a switch restores the previous grant only if it is still valid. **Disconnect** stops checks, clears the local connection and requests server revocation. If you see **Disconnected locally**, server access may last until expiry. If the extension cannot confirm local removal, it pauses checks. Select **Retry disconnect**.

## Interpret the result

| Panel state | Meaning and next step |
| --- | --- |
| No connection control | Check the package, callback registration, SDK debugging session and visible intake. An unknown or ambiguous destination disables cloud checks. A manual console URL only controls ordinary links |
| Collected or last batch HTTP 200 | These confirm SDK acceptance or a successful batch request. Individual checks require exact IDs. Filtered events, missing IDs and event types unavailable on this site have no check button |
| Found in Guance | This member can see the ID in the specified application and time range. Views can update repeatedly. A match confirms visibility of the view |
| Not found yet | Ingestion delay, visibility and clock differences can all matter. At most one attempt at 0, 15, 45 and 90 seconds from the first click. Stop the check or retry manually |
| Too many checks | The extension honors `Retry-After` and skips earlier retry slots. Each site, account and workspace combination allows 12 requests per minute and one concurrent request |
| Access denied or expired | Check the member, workspace, Web application and RUM query permissions. Invalid credentials clear the connection. Reconnect to continue. The extension never tries other workspaces |
| Incomplete query or network unavailable | The result remains unknown. Check the network or service and try again manually. Existing links remain available when the feature is off |

Closing the panel, stopping debugging, switching documents or leaving the debugging tab cancels the current check. If the site was unknown when an event occurred, you can check it only in the original session and view. Leaving that view or removing the event from the list stops retries. Events with a known site can continue across views in the same application. Reconnect after restarting the browser, reloading the extension or reaching expiry. Closing Guance tabs leaves the grant active.

## Register a test site and build

Chrome Web Store publication is optional. A site administrator registers the build once. Each user extracts the same ZIP and loads the unpacked extension.

1. For a team using an unpacked build, keep the `clientId` and `redirectUri` in the [registration example](guance-registration.example.json). `xray_chrome` is the agreed client name. The build script puts the [public key](../scripts/unpacked-public-key.txt) in [manifest.key](https://developer.chrome.com/docs/extensions/reference/manifest/key) only for a matching callback. The ID then stays the same across directories. Ordinary builds keep their existing identity and permissions. The key fixes the ID. Each connection still requires consent.
2. Add these two settings on the backend. The site must have trusted HTTPS endpoints. The backend uses the default brand's console URL and `frontApiServerUrlPrefixFormat`. When the API setting is empty, it accepts an `AllSiteCfgSet` endpoint only for the same brand, region and console. Cloud checks stay off if the URLs cannot be resolved. Existing explicit settings such as `issuer`, `consoleOrigin` and `epoch` still apply.

```yaml
browserXray:
  enabled: true
  clients:
    xray_chrome: https://napckkknfddifhfogahkgngpdjgaggkd.chromiumapp.org/guance
```

If the backend cannot resolve its external API, set an issuer for X-Ray only. For example, CN3 may have a valid console URL, an empty API setting and no CN3 entry in the site table. After confirming the actual API host, add `issuer: https://cn3-console-api.guance.com/api/v1/browser_xray` alongside `enabled` under `browserXray`. Leave shared site settings unchanged.

3. Set `DEPLOYCONFIG.browserXrayClients` in the console to the same mapping as `clients`. Alternatively, supply it as a JSON string in `VUE_APP_BROWSER_XRAY_CLIENTS`. The current console API must match the issuer. The consent route is `/browser-xray/authorize`. Disable replay, payload logging and embedding on this route. Set `Referrer-Policy: no-referrer` and `Content-Security-Policy: frame-ancestors 'none'`.
4. Copy the [registration example](guance-registration.example.json) to `registrations.json` in the extension root. `siteId` must match the backend's `currentEnvRegionInfo`. Match the `clientId`, `redirectUri` and endpoints exactly across all three components. Use HTTPS origins for `api`, `console` and `intakes`. Exclude intake tokens, API keys, login data and customer data.
5. Use Node.js 24 in the extension root. The command creates `dist/Browser-X-Ray-cloud.zip` and a checksum separately. Running `./scripts/package.sh` without arguments still creates `Browser-X-Ray.zip`. Only registered builds request `identity` and `offscreen`. Check the ID of the installed build against the registered callback.

```sh
./scripts/package.sh --cloud registrations.json
```

6. Open `chrome://extensions`, enable Developer mode, choose **Load unpacked**, and select the extracted directory containing `manifest.json`. Verify that the ID is `napckkknfddifhfogahkgngpdjgaggkd`. A new ID uses separate storage. Keep the old directory and avoid enabling both extensions on the same site.
7. For other distributions, register the exact result of [`getRedirectURL('guance')`](https://developer.chrome.com/docs/extensions/reference/api/identity#method-getRedirectURL) for each build. Keep different IDs in separate builds. Moving an unpacked extension without a fixed key may change the ID. A callback mismatch disables cloud checks.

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
