// Run once in the top frame's ISOLATED world. Reading the browser's own
// buffers avoids a persistent observer, DOM access and a page-side clock.
export function readPageTimings(origin) {
  if (location.origin !== origin || window !== window.top) return
  if (typeof PerformanceObserver !== 'function') return {}
  function read(type, select) {
    if (!PerformanceObserver.supportedEntryTypes?.includes(type)) return
    const observer = new PerformanceObserver(() => {})
    try {
      observer.observe({ type, buffered: true, ...(type === 'event' && { durationThreshold: 16 }) })
      // Buffered entries are queued by observe(), before the callback runs.
      return observer.takeRecords().map(select)
    } catch {
      return undefined
    } finally {
      observer.disconnect()
    }
  }
  const interaction = e => [e.interactionId, e.duration]
  return {
    originTime: performance.timeOrigin,
    activation: performance.getEntriesByType('navigation')[0]?.activationStart || 0,
    hiddenAt: read('visibility-state', e => e.name === 'hidden' ? e.startTime : null)?.find(t => t != null),
    paint: read('largest-contentful-paint', e => e.startTime),
    first: read('first-input', interaction),
    events: read('event', interaction),
    count: performance.interactionCount,
    shifts: read('layout-shift', e => [e.startTime, e.hadRecentInput ? 0 : e.value]),
    tasks: read('longtask', e => [e.startTime, e.duration])
  }
}

function layoutScore(shifts) {
  let start = 0, last = 0, score = 0, best = 0
  for (const [at, value] of shifts) {
    if (!value) continue
    if (at - last >= 1000 || at - start >= 5000) {
      start = at
      score = 0
    }
    last = at
    score += value
    best = Math.max(best, score)
  }
  return best
}

function latency({ events, first, count }) {
  const durations = new Map()
  for (const [id, ms] of [...events, ...(first ?? [])]) {
    if (id > 0 && ms >= 0) durations.set(id, Math.max(durations.get(id) ?? 0, ms))
  }
  const worst = [...durations.values()].sort((a, b) => b - a)
  // p98 excludes one outlier per 50 interactions. A late observer can
  // lack shorter events. Don't substitute a missing percentile with zero.
  return worst[Math.floor(Math.max(count || 0, worst.length) / 50)]
}

export function summarizeVitals(raw, unavailable = 'unsupported') {
  if (!raw) return { unavailable, tasks: [] }
  const { paint, hiddenAt, activation = 0, shifts, events, tasks, originTime } = raw
  const last = paint?.filter(at => at >= activation && (hiddenAt == null || at < hiddenAt)).at(-1)
  const lcp = last == null ? undefined : Math.round(last - activation)
  const inp = events && latency(raw)
  return {
    lcp, inp, cls: shifts && layoutScore(shifts),
    lcpReason: !paint ? 'unsupported' : hiddenAt != null ? 'hidden' : 'paint',
    inpReason: !events ? 'unsupported' : 'interaction',
    taskCount: tasks?.length,
    tasks: (tasks ?? []).slice(-100).map(([start, ms]) => ({
      at: Math.floor(originTime + start), ms: Math.round(ms), kind: 'long_task', source: 'browser'
    }))
  }
}

export async function pageVitals({ origin, paused, tabId }, documentId) {
  if (paused) return summarizeVitals(null, 'paused')
  try {
    const [frame] = await chrome.scripting.executeScript({
      target: documentId ? { tabId, documentIds: [documentId] } : { tabId },
      world: 'ISOLATED', func: readPageTimings, args: [origin]
    })
    return summarizeVitals(frame?.result, 'unavailable')
  } catch {
    return summarizeVitals(null, 'unavailable')
  }
}
