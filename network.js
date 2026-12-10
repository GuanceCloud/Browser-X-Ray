const filter = { urls: ['http://*/*', 'https://*/*'] };
const pendingKey = 'pendingRequests';
const maxPending = 512;
export const SLOW_REQUEST_MS = 3000;

function findTrace(headers = [], source) {
  for (const name of ['x-trace-id', 'traceparent']) {
    const value = headers.find(header => header.name.toLowerCase() === name)?.value?.trim();
    if (!value) continue;

    let traceId;
    if (name === 'x-trace-id') {
      if (/^[a-zA-Z0-9][a-zA-Z0-9._:-]{0,127}$/.test(value)) traceId = value;
    } else {
      const match = /^([0-9a-f]{2})-([0-9a-f]{32})-([0-9a-f]{16})-[0-9a-f]{2}(-\S+)?$/.exec(value);
      if (match && match[1] !== 'ff' && !(match[1] === '00' && match[4]) &&
          !/^0+$/.test(match[2]) && !/^0+$/.test(match[3])) traceId = match[2];
    }
    if (traceId) return { traceId, traceSource: source + ' ' + name };
  }
}

function pageOrigin(details) {
  try {
    const url = new URL(details.type === 'main_frame' ? details.url : details.initiator);
    if (url.protocol === 'http:' || url.protocol === 'https:') return url.origin;
  } catch {
    // Browser requests and opaque initiators cannot be attributed to a site.
  }
}

export function registerNetwork({ isEnabled, getRequestContext, getResponse, appendEvent }) {
  const pending = new Map();
  const tasks = new Map();
  let saved = '[]';
  let timer;
  let saving = false;

  // Restore before consuming any event, including the one that woke the worker.
  const ready = chrome.storage.session.get(pendingKey).then(result => {
    const entries = result[pendingKey] ?? [];
    for (const [id, request] of entries) pending.set(id, request);
    saved = JSON.stringify(entries);
  }).catch(() => console.warn('Browser X-Ray 无法恢复进行中的请求'));

  function scheduleSave() {
    if (timer !== undefined || saving) return;
    // Coalesce bursts. Short-lived requests normally finish before this runs,
    // while the start page and timing survive the worker's idle shutdown.
    timer = setTimeout(async () => {
      timer = undefined;
      const entries = [...pending];
      const snapshot = JSON.stringify(entries);
      if (snapshot === saved) return;
      saving = true;
      try {
        await chrome.storage.session.set({ [pendingKey]: entries });
        saved = snapshot;
      } catch {
        console.warn('Browser X-Ray 无法暂存进行中的请求');
      } finally {
        saving = false;
        if (JSON.stringify([...pending]) !== snapshot) scheduleSave();
      }
    }, 5000);
  }

  function forget(id) {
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

  function onBeforeRequest(details) {
    const id = details.requestId;
    // Start resolving the page immediately, even during worker restoration.
    const contextAtStart = contextFor(details).catch(() => null);
    inOrder(id, async () => {
      // null marks a request that began outside capture (including while paused).
      // A late completion must not move it into a subsequent capture.
      const previous = pending.get(id);
      const context = await contextAtStart;
      if (!context || previous === null) return remember(id, null);
      remember(id, {
        startedAt: previous?.startedAt ?? details.timeStamp,
        context: details.type === 'main_frame' ? context : previous?.context ?? context
      });
    });
  }

  function updateTrace(details, trace) {
    const id = details.requestId;
    inOrder(id, async () => {
      const request = pending.get(id);
      if (request === null || (!trace && !request?.trace)) return;
      if (request) return remember(id, { ...request, trace });
      // The listener can be enabled midway through a request.
      const context = await contextFor(details);
      remember(id, context ? { context, trace } : null);
    });
  }

  function onSendHeaders(details) {
    updateTrace(details, findTrace(details.requestHeaders, '请求头'));
  }

  function onResponseStarted(details) {
    const trace = findTrace(details.responseHeaders, '响应头');
    if (trace) updateTrace(details, trace);
  }

  // The next hop reuses the request ID and start time, but has its own trace.
  function onBeforeRedirect(details) {
    updateTrace(details, undefined);
  }

  async function finish(details, failed) {
    const request = pending.get(details.requestId);
    forget(details.requestId);
    if (request === null) return;
    const elapsed = details.timeStamp - request?.startedAt;
    const timed = Number.isFinite(elapsed) && elapsed >= 0;
    if (!failed && (!timed || elapsed < SLOW_REQUEST_MS)) return;
    const origin = pageOrigin(details);
    const url = new URL(details.url);
    const context = request?.context ?? await contextFor(details);
    if (!origin || !context) return;
    const preview = details.type === 'xmlhttprequest' && details.frameId === 0 && !details.error &&
      details.statusCode >= 400 && details.statusCode < 600
      ? await getResponse(details, origin, request?.startedAt) : undefined;
    await appendEvent(details.tabId, {
      ...context,
      ...preview,
      kind: 'request',
      timestamp: Math.floor(details.timeStamp),
      ...(timed && { startedAt: Math.floor(request.startedAt), durationMs: Math.floor(elapsed) }),
      method: details.method,
      url: (url.origin + url.pathname).slice(0, 2048),
      status: details.statusCode ?? null,
      ...(details.error && { networkError: details.error }),
      ...(findTrace(details.responseHeaders, '响应头') ?? request?.trace)
    }, origin);
  }

  function complete(details, failed) {
    inOrder(details.requestId, () => finish(details, failed));
  }

  const listeners = [
    [chrome.webRequest.onBeforeRequest, onBeforeRequest, []],
    [chrome.webRequest.onSendHeaders, onSendHeaders, ['requestHeaders']],
    [chrome.webRequest.onResponseStarted, onResponseStarted, ['responseHeaders']],
    [chrome.webRequest.onBeforeRedirect, onBeforeRedirect, []],
    [chrome.webRequest.onCompleted, details => complete(details, details.statusCode >= 400 && details.statusCode < 600), ['responseHeaders']],
    [chrome.webRequest.onErrorOccurred, details => complete(details, true), []]
  ];

  // Host access spans HTTP(S), but recording is opt-in per initiating site.
  // Filter before inspecting headers or touching the pending-request cache.
  for (const [event, listener, options] of listeners) {
    event.addListener(details => {
      if (details.tabId < 0) return;
      const origin = pageOrigin(details);
      const api = details.type === 'xmlhttprequest' && details.frameId === 0;
      const id = details.requestId;
      if (!origin || (!api && origin !== new URL(details.url).origin)) {
        // A redirect can leave the monitored site while keeping the request ID.
        if (pending.has(id) || tasks.has(id)) inOrder(id, () => forget(id));
        return;
      }
      void isEnabled(origin).then(enabled => {
        if (enabled) listener(details);
        else if (pending.has(id) || tasks.has(id)) inOrder(id, () => forget(id));
      });
    }, filter, options);
  }
}
