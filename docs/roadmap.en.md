# Browser X-Ray progress and roadmap

[User guide](../README.en.md) · [Guance connection and event checks](guance-connection.en.md) · [简体中文](roadmap.md)

**Updated December 25, 2026** · Latest public release [v0.10.0](https://github.com/GuanceCloud/Browser-X-Ray/releases/tag/v0.10.0). The next steps are to finish v0.10.1 and start v0.11.0. Future version numbers are planning targets. Check the release notes for shipped features.

Developers, testers, product teams and support staff can investigate requests, exceptions and slow interactions on any supported site. Sites that use Guance Web RUM can also inspect SDK events and open matching records in Guance. Reading cloud results in the panel will require a separate, optional connection.

## Six product goals

| Goal | Available today | Remaining work |
| --- | --- | --- |
| 1. Live debugging | Inspect View, Action, Resource, Error and Long Task events, sampling, filters and selected attributes | Release automatic resume and the last received time |
| 2. Exact links | Open viewers by event ID, jump to APM traces and session replay | Verify a real backend trace and the replay position |
| 3. Cloud verification | Check the SDK, intake site, IDs and latest visible batch status locally | Confirm a specific event is visible in the selected workspace |
| 4. Error Tracking | Locate a single error by ID | Show error groups, impact, status and source links |
| 5. Incident reporting | Save snapshots locally, redact data, copy summaries and export Markdown | Preview a submission and get an issue number or access-controlled link |
| 6. Start debugging from Guance | Start in the side panel | Let Guance specify an app and workspace, then confirm a temporary session on the target site |

## Verification so far

- **Compatibility**　The v0.10.0 release passed four integration cases with npm [Full](https://www.npmjs.com/package/@cloudcare/browser-rum/v/3.3.28) and [Slim](https://www.npmjs.com/package/@cloudcare/browser-rum-slim/v/3.3.28) 3.3.28, with the SDK loaded before and after capture started. Version 3.3.27 still supports session and view links. See [Check the SDK on the page](../README.en.md#check-the-sdk-on-the-page).
- **Real events**　All five event types matched by ID in a test application. In a separate Chrome test, a CN3 log page reported to CN4. An Action query returned zero rows initially and one row on refresh with the same ID and time range. An empty first result cannot establish data loss. That production page did not trigger a real JavaScript error.
- **Unreleased changes**　Commit `d1a9137` passed 82 tests. On returning from Guance, the original seven events, filter and expanded details were intact. Another click added a new event. Listening pauses while away. Isolated tests measured about 25–28 ms from the SDK callback to the panel update, excluding the SDK's click grouping and cloud queries.

## Deliverables and acceptance criteria

### v0.10.1 · Finish the live debugging update

- [x] With the panel open, resume on the same document. Keep identical URLs in separate tabs isolated. Clear the list on reload or stop.
- [x] Display short batches as the SDK delivers events. Distinguish event time, **Last received** and the latest upload status.
- [x] Update both SDK guides and distinguish released behavior from pending changes.
- [ ] Bump the version, test the extracted archive, review both guides and publish the checksum with the release. Update this page and the README after release.

**Separate verification**　Use an application with tracing and replay enabled. Verify the actual trace and playback about ten seconds before the event. Cover unsampled requests, missing recordings and denied access. Earlier checks covered the link parameters only.

### v0.11.0 · Optional connection and cloud verification

A customer should be able to check whether a specific action is visible in the chosen workspace. This involves the extension, authorization service, console and query service. Reuse the event IDs in SDK 3.3.28.

- [ ] **Connect to Guance** from the panel. Confirm site, workspace and application in Guance. Checks and disconnect must work even after all console tabs close. Reconnect when the grant expires. Keep manual workspace selection and site-only links available without authorization.
- [ ] **Verify one event** from its card. Implement all five types in one read-only diagnostic operation. Offer only the types granted for this connection and verify Action end to end first. Show a match only for the authorized application, type and exact ID.
- [ ] **Explain the next step** for SDK filtering, missing IDs, empty results, denied access, expired connections and failed queries. Support bounded retries, cancellation and manual checks.

Validate a CN3 page reporting to CN4, duplicate App IDs across workspaces, delayed visibility, tab switches and revocation. See the [connection design and test cases](guance-connection.en.md).

### v0.12.0 · Understand the impact of an error

- [ ] **Error Tracking** should use the platform's grouping to show first and last occurrence, occurrences and affected users in the past 24 hours, first affected version, owner and status. Keep the original error accessible when no group is available.
- [ ] **Source maps** should open the restored stack when the version matches and access is allowed. Keep the raw stack and explain any missing mapping.
- [ ] **Traces, logs and replay** should use the available Trace ID for related traces and logs, and check recording availability. Check permissions separately. Offer a choice for multiple results and label broader searches when an exact match is unavailable.

Test errors spanning releases, missing maps, unavailable traces and recordings, and partial permissions. The initial RUM check grant does not cover these additional capabilities.

### v0.13.0 · Report incidents and start debugging from Guance

- [ ] **Preview an incident** with a description, steps, stack, request summary, IDs and replay link. Exclude screenshots, bodies and query parameters by default. Require separate write access and explicit confirmation.
- [ ] **Track a submission** by its issue number or access-controlled link. Support linking to an error group or incident. Keep the local snapshot on failure and prevent duplicate submissions on retry.
- [ ] **Start from Guance** by selecting a site, workspace, application and target website. Require confirmation in the extension. Show the current session in Guance and stop on cancellation, expiry or completion without affecting other sites.

Verify the submission matches the preview, access restrictions hold and expired invitations cannot start a session. Evaluate the current SDK subscription before adding SDK features.

### v1.0.0 · Complete the local troubleshooting workflow

- [ ] **Page performance** should show available LCP, INP, CLS and long tasks alongside nearby actions and requests. Explain unavailable metrics.
- [ ] **Business errors** should use opt-in, per-site rules such as `success == false` on readable responses already approved for capture, even for HTTP 200. Preserve the HTTP status and show the matching rule.
- [ ] **A unified timeline** should distinguish exact ID matches from events that simply happened near one another.
- [ ] **Redacted reports** should offer preview and optional Guance links. Local export must work without an SDK or connection.

Cover sites without an SDK, disconnected users, uncaptured success bodies, concurrent requests to the same path and unavailable browser metrics.

## Keeping this page current

Update the date, public release link and checkboxes at release time. Note the extension version, SDK build, environment and outstanding tests. Keep customer workspaces, real event IDs, business URLs with query parameters and raw snapshots out of public documentation.
