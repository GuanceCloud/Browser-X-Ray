import { prepareUpload, readPageUpload, requestPreview, sanitizedQuery } from './responses.js';
import { findTrace, mergeTrace } from './trace.js';

const filter = { urls: ['http://*/*', 'https://*/*'] };
const pendingKey = 'pendingRequests';
const maxPending = 512;
export const SLOW_REQUEST_MS = 3000;
export const SLOW_THRESHOLDS = [1000, 3000, 5000, 10000];

// A threshold change must not reclassify already captured requests. Earlier
// versions always used three seconds, including in saved snapshots.
export function isSlowRequest(event) {
  return event.kind === 'request' && event.networkError !== 'net::ERR_ABORTED' &&
    event.durationMs >= (event.slowThresholdMs ?? SLOW_REQUEST_MS);
}

function pageOrigin(details) {
  try {
    const url = new URL(details.type === 'main_frame' ? details.url : details.initiator);
    if (url.protocol === 'http:' || url.protocol === 'https:') return url.origin;
  } catch {
    // Browser requests and opaque initiators cannot be attributed to a site.
  }
}

export function registerNetwork({
  isEnabled, getRequestContext, getResponse, appendEvent, getSlowThreshold = () => SLOW_REQUEST_MS,
  isRecallEnabled = () => false, isQueryEnabled = () => false, observeTrace
}) {
  const pending = new Map();
  const tasks = new Map();
  let saved = '[]';
  let timer;
  // Full URLs are needed to distinguish concurrent calls, but must never
  // become part of the session checkpoint.
  const active = new Map();

  // Restore before consuming any event, including the one that woke the worker.
  const ready = chrome.storage.session.get(pendingKey).then(result => {
    const entries = result[pendingKey] ?? [];
    for (const [id, request] of entries) pending.set(id, request);
    saved = JSON.stringify(entries);
  }).catch(() => console.warn('Browser X-Ray 无法恢复进行中的请求'));

  let writes = ready;
  function flush() {
    clearTimeout(timer);
    timer = undefined;
    writes = writes.then(async () => {
      const entries = [...pending].filter(([, request]) => request === null || request.context);
      const snapshot = JSON.stringify(entries);
      if (snapshot === saved) return;
      if (entries.length) await chrome.storage.session.set({ [pendingKey]: entries });
      else await chrome.storage.session.remove(pendingKey);
      saved = snapshot;
    }).catch(() => console.warn('Browser X-Ray 无法暂存进行中的请求'));
    return writes;
  }

  function scheduleSave() {
    // Short requests normally finish before the worker needs a checkpoint.
    if (timer === undefined) timer = setTimeout(flush, 5000);
  }

  async function clearPending({ tabId, origin, page, before = Infinity, trailOnly = false }) {
    await ready;
    for (const [id, request] of pending) {
      if (!request || (tabId != null && request.tabId !== tabId) ||
          (origin && request.origin !== origin) || request.startedAt >= before) continue;
      if (page != null && request.context && request.context.page !== page) continue;
      if (trailOnly) {
        if (request.context) delete request.context.trail;
        else request.skipTrail = true;
      } else if (page != null && !request.context) {
        // Resolve the original route before deciding whether this clear applies.
        (request.clearedPages ??= new Set()).add(page);
      } else {
        active.delete(id);
        pending.set(id, null);
      }
    }
    // Do not let an already scheduled write restore a discarded trail.
    await flush();
  }

  function forget(id) {
    active.delete(id);
    if (pending.delete(id)) scheduleSave();
  }

  function inOrder(id, operation) {
    const task = (tasks.get(id) ?? ready).then(operation)
      .catch(() => console.warn('Browser X-Ray 无法处理请求事件'));
    tasks.set(id, task);
    void task.then(() => {
      if (tasks.get(id) === task) tasks.delete(id);
    });
  }

  function remember(id, request) {
    pending.set(id, request);
    if (pending.size > maxPending) pending.delete(pending.keys().next().value);
    scheduleSave();
  }

  async function contextFor(details) {
    const origin = pageOrigin(details);
    if (!origin) return null;
    return getRequestContext(details, origin);
  }

  async function start(details, contextAtStart, trace) {
    const { requestId: id, tabId } = details;
    const previous = pending.get(id);
    if (previous === null) return;
    const entry = { tabId, origin: pageOrigin(details), startedAt: previous?.startedAt ?? details.timeStamp };
    // A trace header observed midway through a request is not proof that the
    // request began during the current recording. Retain eligibility on redirects.
    const recall = previous ? previous.recall : !trace && details.type === 'xmlhttprequest' &&
      details.frameId === 0 && isRecallEnabled(tabId, entry.origin, entry.startedAt);
    // Register before awaiting the page so pause/clear can cancel this lookup.
    remember(id, entry);
    const context = await contextAtStart;
    if (pending.get(id) !== entry) return;
    const source = details.type === 'main_frame' ? context : previous?.context ?? context;
    if (!context || entry.clearedPages?.has(source.page)) {
      active.delete(id);
      return remember(id, null);
    }
    if (entry.skipTrail) delete source.trail;
    remember(id, {
      tabId, origin: entry.origin, startedAt: entry.startedAt, context: source, trace,
      ...(recall && { recall: true })
    });
  }

  function onBeforeRequest({ requestBody, ...details }) {
    const id = details.requestId;
    if (details.type === 'xmlhttprequest' && details.frameId === 0 && details.documentId) {
      const key = [details.documentId, details.method.toUpperCase(), details.url.split('#')[0]].join(' ');
      const match = { key, ambiguous: false };
      if (requestBody && isRecallEnabled(details.tabId, pageOrigin(details), details.timeStamp)) {
        match.upload = prepareUpload(requestBody, details.url);
      }
      // Native fetch references cached before injection bypass the page hook.
      // The browser sees both calls, so never pair either one by timing alone.
      for (const other of active.values()) {
        if (other.key === key) match.ambiguous = other.ambiguous = true;
      }
      active.set(id, match);
      if (active.size > maxPending) active.delete(active.keys().next().value);
    }
    const contextAtStart = contextFor(details).catch(() => null);
    inOrder(id, () => start(details, contextAtStart));
  }

  function updateTrace(details, trace, phase) {
    const id = details.requestId;
    inOrder(id, async () => {
      const request = pending.get(id);
      // Wait for the initiating page context, even on untraced successes.
      // SDK uploads must not count as business API calls in the self-check.
      if (phase === 'sent' && request?.context?.rum && details.documentId &&
          details.type === 'xmlhttprequest' && details.frameId === 0 && details.method !== 'OPTIONS' &&
          !/\/v1\/write\/(?:rum(?:\/replay)?|logging|replay)\/?$/.test(new URL(details.url).pathname)) {
        observeTrace?.(request, details.documentId, details.timeStamp, trace?.traceProtocol, trace?.traceSampled);
      }
      if (request === null || (!trace && !request?.trace)) return;
      if (request) return remember(id, { ...request, trace: phase === 'response' ? mergeTrace(request.trace, trace) : trace });
      // The listener can be enabled midway through a request.
      await start(details, contextFor(details).catch(() => null), trace);
    });
  }

  function onSendHeaders(details) {
    const match = active.get(details.requestId);
    if (match?.upload) {
      const { upload } = match;
      delete match.upload;
      if (isRecallEnabled(details.tabId, pageOrigin(details), details.timeStamp)) {
        match.preview = requestPreview(upload, details.requestHeaders);
      }
    } else if (match && !match.ambiguous && /^(PATCH|DELETE)$/i.test(details.method)) {
      // Wait for the page context (and its unique request ID binding). Only
      // retain content metadata from onSendHeaders, never cookies or auth.
      const { requestHeaders, ...source } = details;
      const headers = (requestHeaders ?? []).filter(h => /^content-(type|encoding)$/i.test(h.name));
      inOrder(source.requestId, async () => {
        const request = pending.get(source.requestId);
        if (match.ambiguous || !request?.recall || !isRecallEnabled(source.tabId, request.origin, request.startedAt)) return;
        match.pageUpload = await readPageUpload(source, request.startedAt, headers);
      });
    }
    updateTrace(details, findTrace(details.requestHeaders, '请求头'), 'sent');
  }

  function onResponseStarted(details) {
    const trace = findTrace(details.responseHeaders, '响应头');
    if (trace) updateTrace(details, trace, 'response');
  }

  // The next hop reuses the request ID and start time, but has its own trace.
  function onBeforeRedirect(details) {
    updateTrace(details, undefined, 'redirect');
  }

  async function finish(details, failed, match) {
    const request = pending.get(details.requestId);
    forget(details.requestId);
    if (request === null) return;
    const elapsed = details.timeStamp - request?.startedAt;
    const timed = Number.isFinite(elapsed) && elapsed >= 0;
    const slowThreshold = getSlowThreshold() || SLOW_REQUEST_MS;
    const incident = failed || (timed && elapsed >= slowThreshold);
    const origin = pageOrigin(details);
    const api = details.type === 'xmlhttprequest' && details.frameId === 0;
    const recall = Boolean(api && origin && timed && request?.recall &&
      isRecallEnabled(details.tabId, origin, request.startedAt));
    if (!incident && !recall) return;
    const url = new URL(details.url);
    const context = request?.context ?? await contextFor(details);
    if (!origin || !context) return;
    let preview;
    if (api && !details.error && details.statusCode >= (recall ? 200 : 400) && details.statusCode < 600) {
      if (!match) preview = { responseReason: '未获取到页面可读的响应正文' };
      else if (match.ambiguous) preview = { responseReason: '同一接口存在并发请求，无法唯一匹配响应' };
      else preview = await getResponse(details, origin, request?.startedAt, recall);
    }
    const query = recall && isQueryEnabled(details.tabId, origin, request.startedAt) && sanitizedQuery(url);
    // Browser-provided bodies are keyed by ID even during a burst. A page
    // fallback must still be unambiguous when the request finishes.
    const upload = recall && !/^(?:GET|HEAD|OPTIONS)$/.test(details.method) &&
      (match?.preview || (!match?.ambiguous && match?.pageUpload) || requestPreview());
    await appendEvent(details.tabId, {
      ...context,
      ...preview,
      ...upload,
      kind: 'request',
      slowThresholdMs: slowThreshold,
      timestamp: Math.floor(details.timeStamp),
      ...(timed && { startedAt: Math.floor(request.startedAt), durationMs: Math.floor(elapsed) }),
      method: details.method,
      url: (url.origin + url.pathname).slice(0, 2048),
      ...(query && { query }),
      status: details.statusCode ?? null,
      ...(details.error && { networkError: details.error }),
      ...mergeTrace(request?.trace, findTrace(details.responseHeaders, '响应头'))
    }, origin, { recall, incident });
  }

  function complete(details, failed) {
    const match = active.get(details.requestId);
    active.delete(details.requestId);
    inOrder(details.requestId, () => finish(details, failed, match));
  }

  const otherTypes = Object.values(chrome.webRequest.ResourceType).filter(type => type !== 'xmlhttprequest');
  const listeners = [
    [chrome.webRequest.onBeforeRequest, onBeforeRequest, [], { ...filter, types: otherTypes }],
    [chrome.webRequest.onBeforeRequest, onBeforeRequest, ['requestBody'], { ...filter, types: ['xmlhttprequest'] }],
    [chrome.webRequest.onSendHeaders, onSendHeaders, ['requestHeaders']],
    [chrome.webRequest.onResponseStarted, onResponseStarted, ['responseHeaders']],
    [chrome.webRequest.onBeforeRedirect, onBeforeRedirect, []],
    [chrome.webRequest.onCompleted, details => complete(details, details.statusCode >= 400 && details.statusCode < 600), ['responseHeaders']],
    [chrome.webRequest.onErrorOccurred, details => complete(details, true), []]
  ];

  // Host access spans HTTP(S), but recording is opt-in per initiating site.
  // Filter before inspecting headers or touching the pending-request cache.
  for (const [event, listener, options, scope = filter] of listeners) {
    event.addListener(details => {
      if (details.tabId < 0) return;
      const origin = pageOrigin(details);
      const api = details.type === 'xmlhttprequest' && details.frameId === 0;
      const id = details.requestId;
      if (!origin || (!api && origin !== new URL(details.url).origin)) {
        // A redirect can leave the monitored site while keeping the request ID.
        if (pending.has(id) || tasks.has(id) || active.has(id)) inOrder(id, () => forget(id));
        return;
      }
      void isEnabled(origin, details.tabId, details.url).then(enabled => {
        if (enabled) listener(details);
        else if (pending.has(id) || tasks.has(id) || active.has(id)) inOrder(id, () => forget(id));
      });
    }, scope, options);
  }
  return clearPending;
}
