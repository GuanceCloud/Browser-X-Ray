import { rumIds, rumViewKey } from './rum.js'
import { taskVisible } from './vitals.js'

// Only inspect the existing, redacted, complete recall preview. A missing,
// redacted or differently typed field is not a business failure.
export function checkBusiness(event, rule) {
  if (!rule || !event.recall || event.kind !== 'request' || event.status !== 200 ||
      event.networkError || event.responseReason || event.responseTruncated) return
  const body = event.responseBody
  if (typeof body !== 'string' || body.length > 65536 || !/^\s*\{/.test(body)) return
  let data
  try { data = JSON.parse(body) } catch { return }
  if (rule === 'success' && Object.hasOwn(data, 'success') && typeof data.success === 'boolean') {
    return data.success ? null : 'success = false'
  }
  if ((rule === 'code0' || rule === 'code200') && Object.hasOwn(data, 'code')) {
    const code = data.code
    if (typeof code !== 'number' && typeof code !== 'string') return
    if (!/^-?(?:0|[1-9]\d{0,8})$/.test(String(code))) return
    const expected = rule === 'code0' ? 0 : 200
    return Number(code) === expected ? null : 'code = ' + code + ' ≠ ' + expected
  }
}

const keys = { request: 'resourceId', error: 'errorId', action: 'actionId', long_task: 'longTaskId', view: 'viewId' }
function rumKey({ ids, kind }) {
  const id = ids?.[keys[kind]]
  if (id) return [ids.site || '', rumViewKey(ids), kind, id].join('/')
}

function relate(rows) {
  const counts = new Map()
  for (const row of rows) {
    const { ids, traceId } = row
    if (ids?.actionId) row.actionKey = [ids.site || '', rumViewKey(ids), ids.actionId].join('/')
    if (traceId && !/^0+$/.test(traceId)) row.traceKey = [ids?.site || '', ids?.appId || '', traceId].join('/')
    for (const key of [row.actionKey, row.traceKey]) {
      if (key) counts.set(key, (counts.get(key) || 0) + 1)
    }
  }
  let lastAction
  for (const row of rows) {
    row.links = []
    if (counts.get(row.actionKey) > 1) row.links.push('action')
    if (counts.get(row.traceKey) > 1) row.links.push('trace')
    if (row.kind === 'action') lastAction = row
    else if (!row.links.length && lastAction && row.at - lastAction.at <= 2000) {
      row.near = { at: lastAction.at, name: lastAction.name, step: lastAction.step }
    }
  }
}

// An opaque response also reports status 0. Only a browser failure identifies
// a network error. Use the same wording in the timeline and exported report.
export function requestStatus({ networkError, status }, pick) {
  if (networkError === 'net::ERR_ABORTED') return pick('取消', 'Canceled')
  if (networkError) return pick('网络错误', 'Network error')
  if (status === 0) return pick('状态不可见', 'Status hidden')
  if (Number.isInteger(status)) return 'HTTP ' + status
}

function requestPath(url) {
  try { return new URL(url).pathname } catch { return '' }
}

// Project only the summary needed by the side panel. Do not keep the bodies,
// query parameters, custom attributes or SDK DOM references in the result.
export function analyze(state, debug, vitals) {
  const rows = []
  const seenSteps = new Set()
  const local = new Map()
  const byRum = new Map()
  const rule = state.recallEnabled ? state.rule : ''
  let checked = 0, skipped = 0
  function addSteps(steps) {
    if (!steps) return
    const repeats = new Map()
    for (const step of steps) {
      const key = [step.timestamp, step.action, step.label].join('/')
      const n = (repeats.get(key) || 0) + 1
      repeats.set(key, n)
      if (seenSteps.has(n + '/' + key)) continue
      seenSteps.add(n + '/' + key)
      rows.push({
        at: step.timestamp, source: 'local', kind: step.action === 'page' ? 'view' : 'action',
        step: { action: step.action, label: step.label }
      })
    }
  }
  addSteps(state.steps)
  for (const event of state.events) {
    if (event.origin === state.origin) local.set(event.id, event)
  }
  if (state.recallEnabled) {
    for (const event of state.recallEvents ?? []) {
      if (event.origin === state.origin && event.recall) local.set(event.id, event)
    }
  }
  for (const event of local.values()) {
    const { kind, status, method, networkError, page, stack, durationMs: ms, timestamp } = event
    const at = event.startedAt ?? timestamp
    const ids = rumIds(event.rum)
    const business = checkBusiness(event, rule)
    if (rule && event.recall && status === 200) {
      if (business === undefined) skipped++
      else checked++
    }
    const row = {
      at, end: timestamp, ms, kind, status, method, page, stack, networkError, ids, business,
      traceId: ids?.traceId || event.traceId, unsampled: !ids?.traceId && event.traceSampled === false,
      name: kind === 'request' ? requestPath(event.url) : event.message, source: 'local'
    }
    addSteps(event.trail)
    rows.push(row)
    const key = rumKey(row)
    // A conflicting ID must not collapse two distinct browser requests.
    if (key) byRum.set(key, byRum.has(key) ? null : row)
  }
  for (const event of debug) {
    if (event.reason) continue
    const { type, date: at, name, method, status, ms } = event
    if (type === 'long_task' && !taskVisible(at, state.taskWindows)) continue
    const kind = type === 'resource' ? 'request' : type
    const ids = rumIds(event.ids)
    const row = { at, kind, name, method, status, ms, ids, traceId: ids?.traceId || event.traceId, source: 'rum' }
    const key = rumKey(row)
    const existing = key && byRum.get(key)
    if (existing) {
      if (existing.source === 'local') existing.source = 'both'
      continue
    }
    if (key && !byRum.has(key)) byRum.set(key, row)
    rows.push(row)
  }
  // The SDK consumes the same browser long-task entries. Present a matching
  // time interval once, keeping the SDK row and its own ID. Never assign
  // that ID to a local record or use this heuristic for requests/errors.
  const rumTasks = rows.filter(row => row.kind === 'long_task')
  for (const task of vitals.tasks) {
    const match = rumTasks.find(row => !row.overlap &&
      Math.abs(row.at - task.at) <= 1 && Math.abs(row.ms - task.ms) <= 1)
    if (match) match.overlap = true
    else rows.push({ ...task })
  }
  rows.sort((a, b) => a.at - b.at || Number(b.kind === 'action') - Number(a.kind === 'action'))
  for (const row of rows) {
    row.issue = row.kind === 'error' || !!row.business || (row.kind === 'request' &&
      row.networkError !== 'net::ERR_ABORTED' && (!!row.networkError || row.status >= 400))
  }
  relate(rows)
  return { rows: rows.reverse(), vitals, rule, checked, skipped }
}
