# Guance connection and individual event checks

[Progress and roadmap](roadmap.en.md) · [Current Guance links](../README.en.md#open-guance-from-your-website) · [简体中文](guance-connection.md)

**Draft for v0.11.0, December 25, 2026.** The controls, permission name and check interface below are proposals. The public extension currently opens Guance through links.

## When a connection is needed

| User action | Expected behavior |
| --- | --- |
| Troubleshoot a site or inspect SDK events | Work locally without a Guance connection |
| Open Guance or follow an event link | Keep the current links. The console handles sign-in and access. Without a workspace ID, open only the site home page |
| Check whether an event is visible from the panel | Connect explicitly and grant temporary read access to one site, workspace and application |
| Upload a snapshot or start a session from Guance | Require separate permissions and confirmation in a later release |

**First use case**　Select a click in the panel and choose **Check in Guance**. The same card should confirm a match or explain what to do next. The first release checks one event at a time, sends no business payloads and requires no pasted API key. Browser SDK 3.3.28 supplies the necessary IDs.

## User flow

1. Select **Connect to Guance** on an event card or in **Web RUM check**. Suggest a console using the intake site. The website, intake and console can use three different hosts.
2. Sign in on the official Guance consent page. Confirm account, site, workspace, application, read access and duration. The extension can suggest the current App ID. Guance must verify the application and permissions in the selected workspace. Ask the user to choose if the same App ID exists in multiple workspaces.
3. Show the confirmed scope and expiry in the panel. If the destination differs from a manual link setting, highlight it and let the user decide whether to change that setting. Preserve the debug list and settings if the user cancels or declines.
4. **All console tabs can close after connection.** The proposed read-only grant lasts 15 minutes. The extension worker can check events, retry or revoke independently. Closing a tab does not sign the user out. Open a match in the authorized workspace. Confirm changes to account, workspace or application. Disconnecting immediately stops local queries and leaves standalone features available.

## Changes by component

| Component | Available today | Proposed work |
| --- | --- | --- |
| Distribution and [manifest.json](../manifest.json) | Chrome and Edge, Manifest V3, unpacked installation | Add the `identity` permission. Establish stable extension IDs and register the exact callbacks for each browser and environment |
| [Panel](../panel.js) and [destination selection](../rum.js) | Link settings keyed by website, App ID and intake site | Add connect, expiry, reconnect, disconnect and event checks in both languages. Keep authorization separate from `guanceTargets` |
| [Extension worker](../worker.js) | Separate handling for panel actions and page capture messages | Manage authorization, code exchange, checks and cancellation in the worker. Accept cloud operations only from this extension's panel. Keep sign-in, network requests and retries outside the serialized capture queue |
| Authorization service | Authorization codes, PKCE, client registration and site and workspace confirmation. The existing target resource and identity scopes `openid` and `email` do not grant this operation | Register a dedicated public client. Add a distinct audience, read-only permission and application binding. Isolate issuance and validation from existing clients. Support expiry and revocation |
| Console | Sign-in, workspace picker and consent controls | Show accessible applications, purpose, minimal data scope and duration using verified authorization context. Retain existing login and authorization rules |
| RUM query service | Lookup by application, event ID and time window | Provide a restricted event check. Validate membership, application, data visibility and grant scope on every request. Return minimal results |
| Website and SDK | Exact IDs available for the five event types | No SDK changes planned. Leave sampling, filters, replay and business requests unchanged |

## Authorization and data boundaries

**The extension generates a fresh authorization link for each request.** The platform supplies the authorization and check services for each site and the official client registration. On a user click, the worker creates fresh `state` and PKCE parameters and sends the client ID, exact callback, target resource, scope, state, challenge and suggested App ID to the registered consent page. Users do not need to copy links or paste credentials.

A Chrome callback looks like `https://<extension-id>.chromiumapp.org/guance`. Consent returns a one-time authorization code. Denial returns an error. Both callbacks include the original `state` and the site's issuer `iss`. Neither callback carries business data. On code exchange the service confirms the site, workspace and application bound to the grant. The panel uses that confirmed scope.

- **Settle callback registration first.** Use the [Identity API](https://developer.chrome.com/docs/extensions/reference/api/identity) to obtain the full callback via `getRedirectURL('guance')` and open `launchWebAuthFlow` after a user click. [Edge supports this flow](https://learn.microsoft.com/en-us/microsoft-edge/extensions/developer-guide/api-support). Register each actual callback exactly. Avoid wildcards. For unpacked installations, evaluate [stable IDs](https://developer.chrome.com/docs/extensions/reference/manifest/key) and continuity of settings and snapshots on upgrade. Keep ordinary links available on unregistered builds.
- **Authorize one transaction at a time.** Follow [OAuth security best practices](https://www.rfc-editor.org/rfc/rfc9700.html#section-2.1.1) with an authorization code, PKCE S256 and one-time `state`. The worker checks the callback, request state and issuer before exchanging the code. Keep client secrets out of the extension, console cookies out of the integration and access tokens out of URLs.
- **Limit the grant.** Propose a dedicated resource and `rum:event:check` permission. Isolate issuance and validation by [target resource](https://www.rfc-editor.org/rfc/rfc8707.html). Register the extension separately and preserve existing OAuth clients and console sign-in behavior. Bind the grant to account, site, workspace and application. Contact only preconfigured authorization and query services. A manually entered HTTPS console address controls ordinary navigation only.
- **Keep connections short.** Issue a short-lived access token without a refresh token in the first version. The worker uses [storage.session](https://developer.chrome.com/docs/extensions/reference/api/storage#property-session) with its default restriction on content scripts, separating connections by website origin. Keep credentials out of pages, panel messages, logs, reports, snapshots and persistent storage. Exclude consent, token exchange, callback and verification traffic from capture. Reconnect after browser restart, extension reload or expiry.
- **Disconnect and revoke.** Stop local jobs, ignore late results and clear credentials immediately. The check service must recognize revoked grants. Refresh-token revocation alone does not establish that access tokens stop working immediately. If offline, confirm only the local disconnect. See [RFC 7009](https://www.rfc-editor.org/rfc/rfc7009.html).

## Minimal query contract

The proposal has four operations. The consent page reuses console sign-in and the existing workspace and application lists. After confirmation, the platform issues a single-use code. The extension exchanges it for a short-lived grant and can revoke it separately. One read-only diagnostic operation handles data checks, starting with `rum.event.check`.

The exchange also returns `capabilities`. The extension offers only operations the current build understands and the site has granted. Each request still requires server-side permission checks. Future error summaries, logs, replay and write operations need separate permission.

| Item | Proposal |
| --- | --- |
| Grant result | The platform confirms site, workspace, application, scope, expiry and supported event types. Only the worker holds the credential |
| Check request | The operation name `rum.event.check`, event type, exact event ID and occurrence time in milliseconds. Derive site, workspace and application from the server-side grant |
| ID fields | View → `view_id`, Action → `action_id`, Resource → `resource_id`, Error → `error_id`, Long Task → `long_task_id` |
| Server controls | Restrict event types, time window and request rate. Apply current data visibility rules. Reject arbitrary DQL, destination URLs and workspace overrides |
| Response | Match status and check time. Honor `Retry-After` on rate limits. Omit raw events, profiles, request and response bodies, stacks and attribute values |

Check only SDK-accepted events with exact IDs. A View may be updated more than once. A View match confirms visibility of that View alone. It cannot establish that a specific resource or error is present.

An empty result means the current account cannot see a match within the selected scope yet. Ingestion delays, visibility rules and the time window can all affect results. Report permission or configuration errors only when the platform explicitly identifies them.

## Acceptance tests

| Scenario | Expected result |
| --- | --- |
| Install from different folders, upgrade and reconnect in Chrome and Edge | Registered builds receive the correct callbacks. Unregistered builds explain the limitation. Verify continuity of settings and snapshots. Exclude authorization traffic from records, request history and exports |
| Disconnected, declined, closed consent window or unsupported site | Local debugging, manual workspaces and ordinary links remain available. No background cloud queries |
| A CN3 page reports to CN4 and two workspaces share an App ID | Check only the confirmed CN4 workspace and application. Preserve other workspaces and manual settings |
| Filtered by the SDK, unsampled or missing an exact ID | Explain the evidence and missing information. Skip the query |
| Batch HTTP 200, followed by an empty result and a later match | Show SDK collection, latest batch status and cloud visibility separately. Update only the selected event |
| Repeated empty results, rate limits, offline status or expired grant | Bound empty-result retries, for example at 15, 45 and 90 seconds after the first check. Keep “No match yet” at the limit. Honor server retry intervals, allow manual retry after network failures and stop on explicit denial or expiry |
| Stop debugging, change document or connection, disable capture or disconnect | Cancel associated checks and discard late results. A lengthy consent flow cannot block local capture |
| Close all console tabs and let the extension worker go idle | Checks and disconnect work until expiry. Reconnect after expiry. No console polling |
| Access after revocation or removal of permissions | The service rejects revoked grants. Clear invalid connections and never retry with another workspace or identity automatically |

**Suggested order**　Establish extension IDs and callbacks, then confirm the target resource, application binding and revocation model. Implement checks for all five event types together. Start with an Action to verify consent, closing the console, an initial empty result, a later match and disconnect. Then verify each remaining type.
