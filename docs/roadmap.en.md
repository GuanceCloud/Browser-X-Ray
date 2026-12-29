# Browser X-Ray progress and roadmap

[User guide](../README.en.md) · [Console authorization and event checks](cloud-connection.en.md) · [简体中文](roadmap.md)

**Updated December 29, 2026** · Latest public release [v0.10.3](https://github.com/GuanceCloud/Browser-X-Ray/releases/tag/v0.10.3). The standard build includes RUM health checks and missing-data diagnostics. Cloud checks remain limited to registered test builds. Future version numbers are planning targets. Check the release notes for shipped features.

Developers, testers, product teams and support staff can investigate requests, exceptions and slow interactions on any supported site. Sites that use Web RUM can also inspect SDK events and open matching records in the console. Reading cloud results in the panel will require a separate, optional connection.

## Six product goals

| Goal | Available today | Remaining work |
| --- | --- | --- |
| 1. Live debugging | Inspect SDK events, sampling and filters. Resume on return and check **Last received** | — |
| 2. Exact links | Open viewers by event ID, jump to APM traces and session replay | Verify a real backend trace and the replay position |
| 3. Cloud verification | Verified all five types on Testing with the console closed | Check cross-site intake, duplicate App IDs, permission boundaries and distribution callbacks |
| 4. Error Tracking | Open an error by ID, a time range in Error Center or the app's source map manager | Show groups, impact, status and restored frames |
| 5. Incident reporting | Generate, preview, copy and export redacted local reports with optional links | Authorize submission and get an issue number or access-controlled link |
| 6. Start debugging from the console | The Web RUM guide detects the local extension. Users start debugging in the panel | Let the console specify an app and workspace, then confirm a temporary session on the target site |

## Verification so far

- **Compatibility**　The v0.10.0 release passed four integration cases with npm [Full](https://www.npmjs.com/package/@cloudcare/browser-rum/v/3.3.28) and [Slim](https://www.npmjs.com/package/@cloudcare/browser-rum-slim/v/3.3.28) 3.3.28, with the SDK loaded before and after capture started. Version 3.3.27 still supports session and view links. See [Check the SDK on the page](../README.en.md#check-the-sdk-on-the-page).
- **Real events**　All five event types matched by ID in a test application. In a separate Chrome test, a CN3 log page reported to CN4. An Action query returned zero rows initially and one row on refresh with the same ID and time range. An empty first result cannot establish data loss. That production page did not trigger a real JavaScript error.
- **v0.10.1 regression**　All 113 tests passed with the extracted standard ZIP, isolated Chrome profiles and the full Browser RUM 3.3.28 npm bundle. Commit `d1a9137` passed 82 tests. On returning from the console, the original seven events, filter and expanded details were intact. Another click added a new event. Listening pauses while away. Isolated tests measured about 25–28 ms from the SDK callback to the panel update, excluding the SDK's click grouping and cloud queries.

## Deliverables and acceptance criteria

### v0.10.3 · RUM health and missing-data diagnostics

- [x] Show SDK readiness, session context and the most recent upload separately from individual event checks.
- [x] Show the latest sample of each of five event types for the current view. Explain filtering and missing data.
- [x] Load the health panel on demand and update the live list incrementally. The standard build keeps the same browser permissions.
- [x] Registered test builds use the new `/browser-xray` callback. The extension and both site registrations must match.

### v0.10.2 · Installation checks and analysis fixes

- [x] Let the Web RUM guide detect an available extension locally without enabling capture or granting cloud access.
- [x] Skip hidden debug list updates and continue linking resource and error IDs to existing records.
- [x] Preserve filters and report previews during same-document navigation. Keep unknown status codes separate from network errors and offer both Action ID and Trace ID filters.
- [x] Exclude long tasks that started during a pause and start the CLS window at the first eligible shift.

The standard and registered test ZIPs each passed 124 tests in isolated Chrome with the full Browser RUM 3.3.28 npm bundle and local test responses. This release did not repeat the live cloud checks or Edge tests.

### v0.10.1 · Finish the live debugging update

- [x] With the panel open, resume on the same document. Keep identical URLs in separate tabs isolated. Clear the list on reload or stop.
- [x] Display short batches as the SDK delivers events. Distinguish event time, **Last received** and the latest upload status.
- [x] Update both SDK guides and distinguish released behavior from pending changes.
- [x] Test the extracted v0.10.1 archive, update both guides and include the SHA-256 checksum in the release.

**Separate verification**　Use an application with tracing and replay enabled. Verify the actual trace and playback about ten seconds before the event. Cover unsampled requests, missing recordings and denied access. Earlier checks covered the link parameters only.

### v0.11.0 · Optional connection and cloud verification

The backend, console and extension work together locally. They reuse existing Browser SDK event IDs. Standard packages keep the feature off. See [registration and usage](cloud-connection.en.md).

- [x] Site binding, explicit workspace and application selection, 15-minute read-only access, switching and disconnect. Manual link settings stay separate.
- [x] Fetch workspace pages on demand. Keep temporary credentials in background memory. Pause checks and offer a retry if local disconnection is uncertain.
- [x] One diagnostic endpoint checks exact Action, Resource, Error, View and Long Task IDs only upon request.
- [x] Distinguish pending visibility, denial, expiry, incomplete queries and rate limits. Support bounded, cancellable retries.
- [x] Isolated Chrome tests matched all five types after all console tabs closed and the console frontend went offline. Checks also succeeded after the worker restarted. Tests used a real SDK, Redis and query permission processing with a synthetic member and lookup store.
- [x] [RUM health and missing-data diagnostics](../README.en.md#check-rum-health-and-investigate-missing-data) use the extension alone. Standard builds show local evidence. Registered builds reuse the existing grant and query to check individual samples from the current view.
- [x] Signed in to Testing and authorized read-only checks. With the console closed, generated two new sets of events in the [order demo](../demo/testing/README.md). The native panel found all five types in both sets. Some initial misses became visible on retries after about 15 or 45 seconds. Verified manual stop and disconnect.
- [ ] Verify cross-site intake, duplicate App IDs, membership policies, storage, audit delivery, metering and regression on a registered test deployment. Check distribution IDs for Chrome and Edge before release.

### v0.12.0 · Understand the impact of an error

- [ ] **Error Tracking** should use the platform's grouping to show first and last occurrence, occurrences and affected users in the past 24 hours, first affected version, owner and status. Keep the original error accessible when no group is available.
- [ ] **Source maps** should open the restored stack when the version matches and access is allowed. Keep the raw stack and explain any missing mapping.
- [ ] **Traces, logs and replay** should use the available Trace ID for related traces and logs, and check recording availability. Check permissions separately. Offer a choice for multiple results and label broader searches when an exact match is unavailable.

Test errors spanning releases, missing maps, unavailable traces and recordings, and partial permissions. The initial RUM check grant does not cover these additional capabilities.

### v0.13.0 · Report incidents and start debugging from the console

- [ ] **Preview an incident** with a description, steps, stack, request summary, IDs and replay link. Exclude screenshots, bodies and query parameters by default. Require separate write access and explicit confirmation.
- [ ] **Track a submission** by its issue number or access-controlled link. Support linking to an error group or incident. Keep the local snapshot on failure and prevent duplicate submissions on retry.
- [ ] **Start from the console** by selecting a site, workspace, application and target website. Require confirmation in the extension. Show the current session in the console and stop on cancellation, expiry or completion without affecting other sites.

Verify the submission matches the preview, access restrictions hold and expired invitations cannot start a session. Evaluate the current SDK subscription before adding SDK features.

### First phase · Extension-only troubleshooting (released in v0.10.1)

- [x] **Page performance** reads LCP, INP, CLS and long tasks on demand and explains missing samples.
- [x] **Business errors** use opt-in, per-site rules such as `success == false` on readable responses from request history. The HTTP status and matching rule stay visible.
- [x] **A unified timeline** distinguishes exact ID matches from events that happened near one another.
- [x] **Links** open existing console event, log, trace, replay, Error Center and app source map pages. Results depend on data and permissions.
- [x] **Redacted reports** offer a preview and optional console links. Local export works without an SDK or connection.

See [Analyze a problem](../README.en.md#analyze-a-problem) and the [Testing demo](../demo/testing/README.md#排障分析). Isolated Chrome tests covered no SDK, no connection, concurrent requests to the same path, unavailable previews and both languages. The order demo used npm 3.3.28 to verify business errors, HTTP 503, a JS exception, a long task and link parameters. This phase adds no cloud lookup or upload endpoints.

## Keeping this page current

Update the date, public release link and checkboxes at release time. Note the extension version, SDK build, environment and outstanding tests. Keep customer workspaces, real event IDs, business URLs with query parameters and raw snapshots out of public documentation.
