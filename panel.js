import { SLOW_REQUEST_MS, isSlowRequest as slow } from './network.js'
import { alternateTrace, protocolLabel } from './trace.js'
import { redactText } from './responses.js'
import { SNAPSHOT_RETENTION_MS } from './snapshots.js'
import { applyLanguage, locale, pick, t } from './i18n.js'
import { consoleOrigin, diagnoseRum, consoleLink, rumViewKey, validWorkspace } from './rum.js'
import { readDebug, startDebug } from './rum-debug.js'
import { cloudPanel } from './cloud-panel.js'

const byId = id => document.getElementById(id)
const settingsToggle = byId('settings-toggle')
const settings = byId('site-settings')
const pages = byId('page-filter')
const keywordInput = byId('keyword-filter')
const types = byId('type-filter')
const list = byId('events')
const timeline = byId('recall-events').firstElementChild
const dialog = byId('action-dialog')
const consoleDialog = byId('console-dialog')
const languageSelect = byId('language')
let clock
function setLanguage(preference) {
  if (!applyLanguage(preference)) return
  clock = new Intl.DateTimeFormat(locale, { hour: '2-digit', minute: '2-digit', second: '2-digit', hourCycle: 'h23' })
  return true
}
function recordCount(n) {
  return pick(n + ' 条', n + (n === 1 ? ' record' : ' records'))
}
function formatClockMs(ts) {
  const ms = Math.abs(Math.floor(ts)) % 1000
  return clock.format(ts) + '.' + String(ms).padStart(3, '0')
}
function formatDuration(ms) {
  return ms < 1000 ? ms + ' ms' : (ms / 1000) + ' s'
}
function formatDelta(stepTs, eventTs) {
  const diff = eventTs - stepTs
  if (!Number.isFinite(diff) || diff <= 0) return '0ms'
  if (diff < 1000) return '-' + Math.round(diff) + 'ms'
  return '-' + (diff / 1000).toFixed(1) + 's'
}
const textEncoder = new TextEncoder()
function formatBytes(bytes) {
  return bytes < 1024 ? bytes + ' B' : (bytes / 1024).toFixed(1) + ' KiB'
}
function trailDeltaBase(event) {
  return event.kind === 'request' && Number.isFinite(event.startedAt) ? event.startedAt : event.timestamp
}
function anchorLabel(event) {
  if (event.kind === 'request') {
    const path = new URL(event.url).pathname
    const short = path.length > 26 ? '…' + path.slice(-24) : path
    return event.method + ' ' + short
  }
  const match = /^(?:Uncaught (?:\(in promise\) )?)?([\w.]*Error):\s*/.exec(event.message)
  return match?.[1] || (event.errorType === 'unhandledrejection' ? 'Promise' : 'JS')
}
const followPage = '@current'
let slowThresholdMs = SLOW_REQUEST_MS
const filters = {
  all: () => true,
  failure: failed,
  success: event => event.kind === 'request' && !cancelled(event) && !failed(event),
  error: event => event.kind === 'error',
  slow,
  cancelled
}

function newView(page) {
  return { page, type: 'all', query: '', cards: new Map(), disclosures: new Map(), scroll: 0 }
}

let current = { events: [], enabledSites: [], slowThresholdMs: SLOW_REQUEST_MS }
let snapshot = null
let liveView = newView(followPage)
let recallActive = false
let debugActive = false
let analysisActive = false
let analysisPane
let recallView = newView('')
let savedView
let busy = false
let readVersion = 0
let historyVersion = 0
let refreshTimer
let feedbackTimer

function activeView() {
  return snapshot ? savedView : recallActive ? recallView : liveView
}

function activeState() {
  if (snapshot || !recallActive) return snapshot || current
  const { anchor } = recallView
  const anchorAt = typeof anchor === 'object' ? anchor?.at : anchor
  const items = current.recallEvents ?? []
  const events = anchorAt ? items.filter(item => {
    const at = item.startedAt ?? item.timestamp
    return at <= anchorAt && at >= anchorAt - 60_000
  }) : items
  return { ...current, events }
}

function element(tag, className, text) {
  const node = document.createElement(tag)
  if (className) node.className = className
  if (text) node.textContent = text
  return node
}

function icon(name) {
  const ns = 'http://www.w3.org/2000/svg'
  const svg = document.createElementNS(ns, 'svg')
  const use = document.createElementNS(ns, 'use')
  svg.setAttribute('class', 'icon')
  svg.setAttribute('aria-hidden', 'true')
  use.setAttribute('href', 'icons/ui.svg#' + name)
  svg.append(use)
  return svg
}

function feedback(message, problem = false, action = null) {
  const node = byId('feedback')
  clearTimeout(feedbackTimer)
  node.classList.toggle('problem', problem)
  node.replaceChildren()
  if (message) {
    node.append(element('span', '', message))
    if (action) {
      const btn = element('button', 'feedback-action', action.label)
      btn.type = 'button'
      btn.addEventListener('click', () => {
        feedback('')
        action.onClick()
      })
      node.append(btn)
    }
    const timeout = action ? 6500 : (problem || message.length > 20 ? 6000 : 2600)
    feedbackTimer = setTimeout(() => { node.replaceChildren() }, timeout)
  }
}

function showSettings(open) {
  settings.hidden = !open
  if (open) {
    window.scrollTo(0, 0)
    void checkRum()
  }
  settingsToggle.setAttribute('aria-expanded', String(open))
}

settingsToggle.addEventListener('click', () => showSettings(settings.hidden))
document.addEventListener('keydown', event => {
  if (event.key === 'Escape' && !settings.hidden && !dialog.open && !consoleDialog.open) {
    showSettings(false)
    settingsToggle.focus()
  }
})
document.addEventListener('click', event => {
  if (settings.hidden || dialog.open || consoleDialog.open) return
  if (!settings.contains(event.target) && !settingsToggle.contains(event.target)) {
    showSettings(false)
  }
})

async function message(payload) {
  const response = await chrome.runtime.sendMessage(payload)
  if (!response?.ok) throw new Error(t(response?.error || '无法读取扩展数据。'))
  return response
}

function selectForCopy(container, label, text) {
  container.querySelector('.manual-copy')?.remove()
  const field = element('textarea', 'manual-copy')
  field.readOnly = true
  field.setAttribute('aria-label', label)
  field.value = text
  container.append(field)
  field.addEventListener('blur', () => field.remove(), { once: true })
  field.focus()
  field.select()
}

function copyButton(value, label, withSteps = false, actionLabel = '') {
  const summary = typeof value === 'function'
  const copy = element('button', withSteps ? 'copy-trail' : summary ? 'copy-incident' : 'copy square')
  copy.type = 'button'
  copy.title = pick('复制' + label, 'Copy ' + label.trim())
  copy.append(icon('copy'))
  if (summary) {
    copy.append(actionLabel || (withSteps ? t('连同步骤复制') : t('复制现场')))
    if (!actionLabel) copy.title = withSteps ? t('复制现场摘要及操作轨迹') : t('仅复制摘要，不含操作轨迹、响应正文和错误栈')
  } else copy.setAttribute('aria-label', copy.title)
  let resetTimer
  copy.addEventListener('click', async () => {
    const text = summary ? value() : value.textContent
    try {
      await navigator.clipboard.writeText(text)
      if (!copy.isConnected) return
      clearTimeout(resetTimer)
      copy.firstElementChild.replaceWith(icon('check'))
      resetTimer = setTimeout(() => {
        if (copy.isConnected) copy.firstElementChild.replaceWith(icon('copy'))
      }, 1600)
      feedback(pick('已复制' + label, 'Copied ' + label.trim() + '.'))
    } catch {
      if (!copy.isConnected) return
      if (summary) selectForCopy(copy.closest('.event-body'), label.trim(), text)
      else window.getSelection().selectAllChildren(value)
      feedback(pick('已选中' + label + '，请手动复制。', 'Selection ready. Copy it manually.'))
    }
  })
  return copy
}

function samplingLabel(flag) {
  return flag === true ? pick('已采样', 'Sampled') :
    flag === false ? pick('未采样', 'Not sampled') : pick('采样未知', 'Sampling unknown')
}

function traceDetails(event) {
  const box = element('div', 'trace')
  const label = element('div', 'trace-line')
  label.append(element('strong', '', 'Trace ID'))
  if (event.traceProtocol && event.traceProtocol !== 'X-Trace-ID') {
    label.append(element('span', '', protocolLabel(event.traceProtocol)))
    label.append(element('span', 'trace-sample', samplingLabel(event.traceSampled)))
  }
  const value = element('code', '', event.traceId)
  box.append(label, value, copyButton(value, ' Trace ID'))
  if (event.traceSource) {
    const source = [event.traceRequestSource, event.traceSource].filter(Boolean)
      .map(value => value.replace(/^(请求头|响应头|异常对象)/, t)).join(' · ')
    box.append(element('span', 'trace-source', source))
  }
  const alternative = alternateTrace(event)
  if (alternative) {
    const format = alternative.base === 16 ? pick('十六进制', 'Hexadecimal') : pick('十进制', 'Decimal')
    const details = disclosure('trace-alt', format + (event.traceProtocol === 'W3C 64-bit' ? ' · traceparent' : ''))
    const code = element('code', '', alternative.value)
    details.append(code, copyButton(code, ' ' + format + ' Trace ID'))
    box.append(details)
  }
  return box
}

function disclosure(name, label) {
  const details = element('details', name)
  const summary = element('summary')
  summary.append(icon('chevron-right'), label)
  details.append(summary)
  return details
}

function rumFields(ids) {
  return [['App ID', ids.appId], ['Session ID', ids.sessionId], ['View ID', ids.viewId],
    ['Action ID', ids.actionId], ['Resource ID', ids.resourceId], ['Error ID', ids.errorId],
    ['Long Task ID', ids.longTaskId], ['Trace ID', ids.traceId]].filter(([, value]) => value)
}

function rumRows(fields) {
  const box = element('div', 'rum-rows')
  for (const [label, id] of fields) {
    const value = element('code', '', id)
    value.title = id
    box.append(element('span', '', label), value, copyButton(value, ' ' + label))
  }
  return box
}

// A customer origin and App ID can occur in more than one region.
const consoleRows = new WeakMap()
const siteInput = byId('console-site')
const workspaceInput = byId('console-workspace')
let guanceTargets = {}
let editingTarget

function consoleAnchor(className) {
  const link = element('a', className)
  link.target = '_blank'
  link.rel = 'noopener noreferrer'
  return link
}

function consoleRow(origin, ids, timestamp, kind, occurredAt = timestamp, traceId) {
  const row = element('div', 'console-row')
  const edit = element('button', 'console-edit')
  edit.type = 'button'
  edit.setAttribute('aria-haspopup', 'dialog')
  const scope = { origin, ids, timestamp, kind, occurredAt, traceId, key: origin + '/' + ids?.appId }
  consoleRows.set(row, scope)
  edit.addEventListener('click', () => editConsole(scope))
  const replay = consoleAnchor('console-target')
  replay.dataset.target = 'replay'
  row.append(consoleAnchor('console-link'), replay, edit, element('div', 'console-shortcuts'))
  updateConsoleRow(row)
  return row
}

function matchesCurrentRum(ids) {
  return rumViewKey(ids) === rumViewKey(lastRum?.ids)
}

function targetsBySite(key) {
  const targets = guanceTargets[key]
  // A v0.8 entry is only valid in its original region. An explicit manual
  // console remains available for proxies with no detectable public intake.
  if (consoleOrigin(targets?.site)) {
    return { [targets.auto ? targets.site : 'manual']: { site: targets.site, workspace: targets.workspace } }
  }
  return targets ?? {}
}

function consoleTarget({ origin, ids, key }) {
  const detected = ids?.site ?? (origin === current.origin && matchesCurrentRum(ids) ? lastRum?.console : undefined)
  const slot = detected || 'manual'
  const saved = ids && targetsBySite(key)[slot]
  return consoleOrigin(saved?.site) ? { detected, slot, site: saved.site, workspace: saved.workspace, saved: true } :
    { detected, slot, site: detected }
}

function updateConsoleRow(row) {
  const scope = consoleRows.get(row)
  const { site, workspace } = consoleTarget(scope)
  // Re-checking the SDK must not remove a focused link in an unchanged card.
  const destination = JSON.stringify([site, workspace, locale])
  if (scope.destination === destination) return
  scope.destination = destination
  const [link, replay, edit, shortcuts] = row.children
  const { kind, ids } = scope
  const primary = kind === 'request' && ids?.resourceId ? 'resource' :
    kind === 'error' && ids?.errorId ? 'error' :
    kind === 'long_task' && ids?.longTaskId ? 'long_task' :
    kind === 'action' && ids?.actionId ? 'action' : kind === 'view' ? 'view' : 'session'
  const labels = {
    session: pick('查看会话', 'View session'), view: pick('页面', 'View'), action: pick('操作', 'Action'),
    resource: pick('本条资源', 'This resource'), error: pick('本条错误', 'This error'),
    long_task: pick('本条长任务', 'This long task')
  }
  const url = consoleLink(site, workspace, ids, scope.timestamp, primary)
  const linked = !!url && validWorkspace(workspace) && !!scope.ids
  link.hidden = !url
  if (linked) link.dataset.target = primary
  else delete link.dataset.target
  if (url) {
    link.href = url
    const label = linked ? labels[primary] : pick('打开控制台', 'Open console')
    link.replaceChildren(label, icon('external-link'))
    link.title = pick('在新标签页打开 ', 'Open in a new tab · ') + new URL(url).host
  } else link.removeAttribute('href')
  edit.hidden = !scope.ids
  edit.title = t('控制台跳转设置')
  const editLabel = !url ? pick('设置控制台地址', 'Set console URL') :
    linked ? pick('跳转设置', 'Link settings') : pick('设置空间', 'Set workspace')
  edit.setAttribute('aria-label', editLabel)
  edit.replaceChildren(icon('settings'), element('span', '', editLabel))
  shortcuts.replaceChildren()
  replay.hidden = shortcuts.hidden = !linked
  if (!linked) {
    replay.removeAttribute('href')
    return
  }
  replay.href = consoleLink(site, workspace, scope.ids, scope.occurredAt, 'replay')
  replay.replaceChildren(pick('回放现场', 'Replay'), icon('external-link'))
  replay.title = replay.textContent + ' · ' + link.title

  const add = (target, label = labels[target]) => {
    if (primary === target) return
    const href = consoleLink(site, workspace, scope.ids, scope.timestamp, target, scope.traceId)
    if (!href) return
    const anchor = consoleAnchor('console-target')
    anchor.dataset.target = target
    anchor.href = href
    anchor.title = label + ' · ' + link.title
    anchor.append(label, icon('external-link'))
    shortcuts.append(anchor)
  }
  if (kind === 'request') {
    add('resource', pick('资源', 'Resources'))
  }
  if (ids.traceId || scope.traceId) {
    add('trace', pick('APM 链路', 'APM trace'))
    add('logs', pick('关联日志', 'Trace logs'))
  }
  if (kind === 'error') {
    add('error', pick('错误', 'Errors'))
    add('error_center', pick('错误中心 · 同期', 'Error Center · time range'))
    add('sourcemap', pick('应用 Source Map', 'App source maps'))
  }
  add('session')
  add('view')
  if (ids.actionId) add('action')
  add('long_task', pick('长任务', 'Long tasks'))
  const replayTime = scope.kind ? pick('事发前', 'before the event') : pick('检测前', 'before this check')
  shortcuts.append(element('p', 'hint', pick(
    '回放定位到' + replayTime + ' 10 秒，需有录制数据和查看权限。',
    'Replay seeks to 10 s ' + replayTime + '. A recording and access are required.')))
  if (kind === 'error') shortcuts.append(element('p', 'hint', pick(
    '在原始错误详情查看还原堆栈，需匹配版本的 Source Map。错误中心仅按时间和 RUM 来源筛选。',
    'Open the original error to see mapped frames if a matching source map exists. Error Center filters by time and RUM source.')))
}

function refreshConsoleRows() {
  refreshCloud()
  // Filters and mode switches detach cards without discarding them.
  for (const view of [liveView, recallView, savedView]) {
    if (!view) continue
    for (const card of view.cards.values()) {
      const row = card.querySelector('.console-row')
      if (row) updateConsoleRow(row)
    }
  }
  const diagnostic = byId('rum-result').querySelector('.console-row')
  if (diagnostic) updateConsoleRow(diagnostic)
  if (analysisPane) {
    for (const row of byId('analysis').querySelectorAll('.console-row')) updateConsoleRow(row)
  }
  for (const event of debugging?.events ?? []) {
    const row = event.card?.querySelector('.console-row')
    if (row) updateConsoleRow(row)
  }
}

function editConsole(scope) {
  const { site, detected, workspace, slot, saved } = consoleTarget(scope)
  editingTarget = { key: scope.key, slot }
  // Offer only destinations for this app, never a provider's full region list.
  const choices = new Set([detected, ...Object.values(targetsBySite(scope.key)).map(item => item?.site)])
  byId('console-sites').replaceChildren(...[...choices].filter(consoleOrigin).map(url => new Option(url, url)))
  byId('console-scope').textContent = new URL(scope.origin).host + ' · ' + scope.ids.appId
  byId('console-detection').textContent = detected
    ? pick('上报地址对应 ', 'Detected from intake · ') + new URL(detected).host
    : pick('无法自动识别，请填写可信的 HTTPS 控制台地址。', 'Site unknown. Enter a trusted HTTPS console URL.')
  siteInput.value = site || ''
  workspaceInput.value = workspace || ''
  byId('console-error').textContent = ''
  byId('reset-console').hidden = !saved
  consoleDialog.showModal()
  const firstField = site ? workspaceInput : siteInput
  firstField.focus()
}

async function saveConsole(reset) {
  const { key, slot } = editingTarget
  const site = consoleOrigin(siteInput.value.trim())
  const workspace = workspaceInput.value.trim()
  const warning = byId('console-error')
  if (!reset && !site) {
    warning.textContent = pick('请填写 HTTPS 控制台地址，不含路径、账号或参数。', 'Enter an HTTPS console URL without a path, credentials or parameters.')
    siteInput.focus()
    return
  }
  if (!reset && workspace && !validWorkspace(workspace)) {
    warning.textContent = pick('工作空间 ID 应以 wksp_ 开头，后接字母或数字。', 'Use wksp_ followed by letters or numbers.')
    workspaceInput.focus()
    return
  }
  const targets = { ...guanceTargets }
  const scoped = { ...targetsBySite(key) }
  if (reset) delete scoped[slot]
  else scoped[slot] = { site, workspace }
  if (Object.keys(scoped).length) targets[key] = scoped
  else delete targets[key]
  try {
    await chrome.storage.local.set({ guanceTargets: targets })
    consoleDialog.close()
  } catch {
    warning.textContent = pick('无法保存跳转设置，请重试。', 'Could not save link settings. Try again.')
  }
}

byId('console-form').addEventListener('submit', event => {
  event.preventDefault()
  void saveConsole(false)
})
byId('reset-console').addEventListener('click', () => void saveConsole(true))
byId('cancel-console').addEventListener('click', () => consoleDialog.close())
consoleDialog.addEventListener('close', () => {
  if (consoleDialog.open) return
  editingTarget = undefined
  byId('console-form').reset()
  byId('console-scope').textContent = byId('console-detection').textContent = ''
})

function rumDetails(event) {
  const ids = event.rum
  const details = disclosure('rum', 'Web RUM')
  const fields = rumFields(ids)
  const app = element('span', 'rum-app', ids.appId)
  app.title = ids.appId
  details.firstElementChild.append(app)
  const copy = copyButton(() => fields.map(([key, id]) => key + ': ' + id).join('\n'),
    ' Web RUM ID', false, pick('复制关联信息', 'Copy Web RUM IDs'))
  copy.className = 'copy-rum'
  details.append(rumRows(fields), consoleRow(event.origin, ids, trailDeltaBase(event), event.kind, event.timestamp,
    event.traceSampled === false ? undefined : event.traceId), copy)
  details.addEventListener('toggle', () => {
    if (details.open && !snapshot && (!lastRum?.console || !matchesCurrentRum(ids))) void checkRum()
  })
  return details
}

const diagnostics = byId('rum-diagnostics')
let lastRum
let rumRevision = 0
let rumRetry
let diagnosticText

function rumChecks({ version, ids, missing, recording, http, multipleIntakes, console: site, traffic }) {
  const names = { appId: 'App ID', sessionId: 'Session ID', viewId: 'View ID' }
  const trace = !traffic ? pick('暂时无法检测', 'Check unavailable') :
    traffic.protocol ? protocolLabel(traffic.protocol) + ' · ' + samplingLabel(traffic.sampled) :
    traffic.observed ? pick('未见追踪头', 'None observed') : pick('未观察到接口请求', 'No API calls observed')
  const rows = [
    ['SDK', version || pick('接口已就绪', 'API ready')],
    [pick('关联信息', 'Context'), ids ? pick('完整', 'Complete') :
      pick('缺少 ', 'Missing ') + missing.map(key => names[key]).join(', ')],
    [pick('最近上报请求', 'Latest intake'), http ? 'HTTP ' + http :
      http === 0 ? pick('状态码不可见', 'Status unavailable') : pick('未观察到', 'Not observed')],
    [pick('自动识别站点', 'Detected site'), site ? new URL(site).host :
      multipleIntakes ? pick('多个上报地址', 'Multiple intakes') : pick('未识别', 'Unknown')],
    [pick('最近的追踪头', 'Last trace header'), trace],
    [pick('会话重放', 'Replay'), recording === true ? pick('录制中', 'Recording') :
      recording === false ? pick('未录制', 'Not recording') : pick('状态未知', 'Unknown')]
  ]
  const tips = []
  if (http >= 400) tips.push(pick('上报返回 HTTP ' + http + '，请检查上报地址、授权和代理响应。',
    'Intake returned HTTP ' + http + '. Check the endpoint, authorization and proxy response.'))
  if (http === 0) tips.push(pick('浏览器可能隐藏了跨域状态码，请在 Network 中核对上报结果。',
    'The browser may hide cross-origin status codes. Check the intake in Network.'))
  if (http == null) tips.push(pick('尚未看到上报。操作页面并稍后重查，代理改写路径也可能影响识别。',
    'Use the page and check again after the next upload. A proxy may rewrite the intake path.'))
  if (!site && http != null) tips.push(pick('无法确定唯一的控制台站点，可按应用手动设置控制台地址。',
    'The site is ambiguous or private. Set the console URL for this app manually.'))
  if (traffic?.sampled === false) tips.push(pick('请求头标记为未采样，RUM 资源记录可能没有 Trace ID。请按 View ID 和请求时间查找。',
    'The header indicates no sampling. The RUM resource may lack a Trace ID. Search by View ID and request time.'))
  if (traffic && !traffic.protocol) tips.push(traffic.observed ?
    pick('已看到 Fetch/XHR，请检查 allowedTracingUrls 是否匹配该接口，以及追踪采样配置。',
      'Fetch/XHR observed. Check allowedTracingUrls and tracing sampling for the API.') :
    pick('触发一次业务 Fetch 或 XHR 后重新检测，成功请求也可以。',
      'Trigger a Fetch or XHR API call and check again. Successful calls count too.'))
  if (recording === false) tips.push(pick('当前未录制，请核对回放采样率和启动条件。插件不会启动录制。',
    'Check replay sampling and start conditions. The extension never starts recording.'))
  return { rows, tips }
}

function renderRum(data) {
  lastRum = data
  renderDebugStatus()
  healthPane?.render('probe')
  const { status, ids } = data
  const label = {
    linked: pick('已关联', 'Linked'),
    detected: pick('关联信息不完整', 'Incomplete context'),
    absent: pick('未检测到 SDK', 'SDK not detected'),
    pending: pick('接口未就绪', 'API not ready'),
    unavailable: pick('暂时无法检测', 'Check unavailable')
  }[status]
  const slot = byId(status === 'absent' || status === 'unavailable' ? 'settings-rum-slot' : 'rum-slot')
  if (diagnostics.parentElement !== slot) slot.append(diagnostics)
  diagnostics.hidden = false
  diagnostics.dataset.status = status
  byId('rum-status').textContent = label
  const box = byId('rum-result')
  const lines = ['Web RUM · ' + label]
  const tipsOpen = box.querySelector('.rum-tips')?.open
  box.replaceChildren()
  if (ids || status === 'detected') {
    const { rows, tips } = rumChecks(data)
    for (const [key, value] of rows) {
      const row = element('div', 'rum-check')
      row.append(element('span', '', key), element('span', '', value))
      box.append(row)
      lines.push(key + ': ' + value)
    }
    if (tips.length) {
      const details = disclosure('rum-tips', pick('排查建议', 'Troubleshooting') + ' · ' + tips.length)
      details.open = !!tipsOpen
      const list = element('ul', 'hint')
      for (const tip of tips) list.append(element('li', '', tip))
      details.append(list)
      box.append(details)
      lines.push(...tips.map(tip => '- ' + tip))
    }
    if (ids) {
      const fields = rumFields(ids)
      box.append(rumRows(fields))
      for (const [key, id] of fields) lines.push(key + ': ' + id)
    }
    if (ids || data.console) box.append(consoleRow(current.origin, ids, data.checkedAt))
  }
  refreshConsoleRows()
  const hint = {
    linked: pick('仅检查当前页面。请求头和上报状态码不能确认数据已入库。', 'Current document only. Trace headers and HTTP status do not confirm ingestion.'),
    detected: pick('SDK 未返回完整的关联信息，请检查初始化和会话采样设置。', 'The SDK returned incomplete context. Check initialization and session sampling.'),
    absent: pick('未检测到兼容的 Web RUM SDK。仍可在本机采集。', 'No compatible Web RUM SDK detected. Local capture still works.'),
    pending: pick('页面尚未提供可用的 SDK 接口，请稍后重新检测。', 'The SDK API is not ready. Check again shortly.'),
    unavailable: pick('请在页面加载完成后重新检测。', 'Check again once the page has loaded.')
  }[status]
  box.append(element('p', 'hint', hint))
  diagnosticText = [...lines, hint].join('\n')
}

async function checkRum(retry = false) {
  const { enabled, paused, tabId, origin } = current
  if (!enabled || paused || byId('live').hidden) return
  clearTimeout(rumRetry)
  const revision = ++rumRevision
  const data = await diagnoseRum(tabId, origin)
  if (revision !== rumRevision) return
  if (analysisPane) verifyAnalysisDocument(analysisPane, data.documentId)
  data.checkedAt = Date.now()
  if (data.documentId && data.ids) {
    data.traffic = await message({
      type: 'rum-traffic', tabId, origin, documentId: data.documentId, view: rumViewKey(data.ids)
    }).catch(() => undefined)
  }
  if (revision !== rumRevision) return
  renderRum(data)
  if (retry && !data.ids) rumRetry = setTimeout(() => void checkRum(), 2000)
}

diagnostics.addEventListener('toggle', () => { if (diagnostics.open) void checkRum() })
byId('check-rum').addEventListener('click', async () => {
  await checkRum()
  if (!diagnostics.hidden) feedback(pick('已重新检测 Web RUM。', 'Web RUM checked.'))
})
byId('copy-rum-diagnostics').addEventListener('click', async () => {
  try {
    await navigator.clipboard.writeText(diagnosticText)
    feedback(pick('已复制 Web RUM 诊断信息。', 'Web RUM diagnostics copied.'))
  } catch {
    selectForCopy(byId('rum-result'), 'Web RUM', diagnosticText)
    feedback(pick('已选中诊断信息，请手动复制。', 'Diagnostics selected. Copy them manually.'))
  }
})

// Keep the exact response text when adding colour, including escapes and whitespace.
function highlightJSON(code) {
  const text = code.textContent
  const fragment = document.createDocumentFragment()
  let offset = 0
  for (const token of text.matchAll(/"(?:\\.|[^"\\])*"|-?\d+(?:\.\d+)?(?:e[+-]?\d+)?|true|false|null/gi)) {
    const end = token.index + token[0].length
    if (text[end] === ':') continue
    fragment.append(text.slice(offset, token.index), element('span', 'json-value', token[0]))
    offset = end
  }
  fragment.append(text.slice(offset))
  code.replaceChildren(fragment)
}

function responseDetails(event) {
  if (!event.responseBody) {
    const reason = t(event.responseReason || (snapshot ? '保存现场时未附带响应正文。' : '当前请求没有可读取的响应正文。'))
    return element('p', 'hint no-response', pick('无响应正文 · ', 'No response body · ') + reason)
  }
  const bytes = Number.isFinite(event.responseBytes) ? event.responseBytes : textEncoder.encode(event.responseBody).length
  return bodyDetails('response', t('响应正文'), event.responseBody, formatBytes(bytes))
}

function bodyDetails(name, title, text, metaText = '') {
  const details = disclosure(name, title)
  if (metaText) details.firstElementChild.append(element('span', 'step-count', metaText))
  const preview = element('div', 'body-preview')
  const body = element('pre', '', text)
  if (text.startsWith('{\n') || text.startsWith('[\n')) {
    details.addEventListener('toggle', () => highlightJSON(body), { once: true })
  }
  preview.append(body, copyButton(body, title))
  details.append(preview)
  return details
}

function cancelled(event) {
  return event.networkError === 'net::ERR_ABORTED'
}

function failed(event) {
  return event.kind === 'request' && !cancelled(event) && (event.status >= 400 || !!event.networkError)
}

function traceFields(event) {
  return [event.traceId, alternateTrace(event)?.value, protocolLabel(event.traceProtocol), event.traceSource, event.traceRequestSource]
}

function matchesQuery(event, rawQuery) {
  const query = rawQuery.trim().toLowerCase()
  if (!query) return true
  const fields = [
    event.url, event.method, event.page, ...traceFields(event), ...Object.values(event.rum ?? {}),
    event.status != null ? String(event.status) : '',
    event.networkError, event.message, event.stack, event.responseBody, event.requestBody, event.query,
    ...(event.trail ?? []).map(step => step.label)
  ]
  return fields.some(value => typeof value === 'string' && value.toLowerCase().includes(query))
}

function matchFieldHint(event, rawQuery) {
  const query = rawQuery.trim().toLowerCase()
  if (!query) return ''
  const visibleFields = [
    event.url, event.method,
    event.status != null ? String(event.status) : '',
    event.networkError, event.message
  ]
  if (visibleFields.some(v => typeof v === 'string' && v.toLowerCase().includes(query))) return ''
  const hiddenFields = [
    [event.requestBody, t('请求体')],
    [event.responseBody, t('响应正文')],
    [event.query, t('URL 查询参数')],
    [event.stack, t('错误栈')],
    [traceFields(event).join('\n'), 'Trace ID'],
    [Object.values(event.rum ?? {}).join('\n'), 'Web RUM'],
    [(event.trail ?? []).map(s => s.label).join('\n'), t('操作轨迹')],
    [event.page, t('页面')]
  ]
  const found = hiddenFields.find(([v]) => typeof v === 'string' && v.toLowerCase().includes(query))
  return found ? pick('命中：' + found[1], 'Match: ' + found[1]) : ''
}

function updateMatchHint(card, event, query) {
  const text = matchFieldHint(event, query)
  let badge = card.querySelector('.match-hint')
  if (!text) {
    badge?.remove()
    return
  }
  if (!badge) {
    badge = element('span', 'match-hint')
    const sub = card.querySelector('.event-meta .event-sub')
    if (sub) sub.append(badge)
    else card.append(badge)
  }
  if (badge.textContent !== text) badge.textContent = text
}

function relatedEvents(event) {
  if (event.recall || !event.traceId) return []
  const page = pageScope()
  return (snapshot || current).events.filter(other => {
    if ((page && other.page !== page) || other.kind === event.kind || !other.traceId) return false
    if (other.traceId === event.traceId) return true
    // Only relate to the alternate form when both IDs were present on the wire.
    const request = event.kind === 'request' ? event : other
    return request.traceProtocol === 'W3C 64-bit' &&
      alternateTrace(request)?.value === (request === event ? other : event).traceId
  })
}

function incidentText(event) {
  const related = relatedEvents(event)
  // Only add a counterpart when there is a single match. Never infer a
  // cause from timestamps or copy the card DOM (which can contain a body).
  const match = related.length === 1 ? related[0] : null
  const request = event.kind === 'request' ? event : match
  const error = event.kind === 'error' ? event : match
  const lines = [pick('页面：', 'Page: ') + (snapshot || current).origin + event.page,
    pick('时间：', 'Time: ') + new Date(event.recall ? event.startedAt ?? event.timestamp : event.timestamp).toLocaleString(locale, { hourCycle: 'h23' })]
  if (match && match.page !== event.page) lines.push(pick('关联页面：', 'Related page: ') + match.page)
  if (request) {
    const url = new URL(request.url)
    lines.push(pick('请求：', 'Request: ') + request.method + ' ' + url.origin + url.pathname,
      pick('状态：', 'Status: ') + (request.networkError || request.status || t('未知')))
    if (Number.isFinite(request.durationMs)) lines.push(pick('耗时：', 'Duration: ') + formatDuration(request.durationMs))
  }
  if (error) lines.push(pick('异常：', 'Error: ') + redactText(error.message.split(/[\r\n]/, 1)[0]))
  if (event.traceId) lines.push(pick('Trace ID：', 'Trace ID: ') + event.traceId)
  if (related.length > 1) lines.push(pick(
    '同一 Trace 下有 ' + related.length + (request ? ' 条异常' : ' 条请求'),
    related.length + (request ? ' errors' : ' requests') + ' share this trace.'))
  return lines.join('\n')
}

const stepTypes = {
  page: ['进入', 'Visited', 'file'], click: ['点击', 'Clicked', 'pointer'],
  input: ['输入', 'Typed in', 'type'], change: ['选择', 'Selected', 'check'],
  tab: ['切换至', 'Switched to', 'layers'], failure: ['', '', 'alert'],
  success: ['', '', 'check'], cancelled: ['', '', 'ban']
}

function trailRows(event) {
  const action = cancelled(event) ? 'cancelled' : filters.success(event) ? 'success' : 'failure'
  const label = event.kind === 'error' ? t('前端异常') : cancelled(event) ? t('请求取消') :
    event.networkError ? t('网络错误') : (failed(event) ? t('请求失败') : t('请求成功')) + ' · ' + event.status
  return [...event.trail, { action, timestamp: event.timestamp, label }]
}

function stepText(step) {
  if (!stepTypes[step.action][0]) return step.label
  const [zh, en] = stepTypes[step.action]
  if (step.action === 'page') return pick(zh, en) + ' ' + step.label
  const name = step.label.replace(/^(按钮|选项|下拉框|链接|输入框|选项卡)(?= #\d+$)/, t)
  return pick(zh + '「' + name + '」', en + ' “' + name + '”')
}

// Page content can contain Markdown links, HTML or closing code fences.
// Keep the rendered text literal even in viewers that allow raw HTML.
function reportText(text) {
  return text.replace(/[\r\n]+/g, ' ').replace(/[\\`*_[\]<>!#~|&]/g, '\\$&')
}

function codeFence(text) {
  let length = 3
  for (const run of text.matchAll(/`+/g)) length = Math.max(length, run[0].length + 1)
  return '`'.repeat(length)
}

function buildMarkdownReport(title, metaLines, events, includeRum = false) {
  const lines = ['# ' + reportText(title), '']
  for (const line of metaLines) if (line) lines.push('- ' + reportText(line))
  lines.push('')
  events.forEach((event, idx) => {
    const at = event.recall ? event.startedAt ?? event.timestamp : event.timestamp
    const timeStr = new Date(at).toLocaleString(locale, { hourCycle: 'h23' }) + ' (' + formatClockMs(at) + ')'
    if (event.kind === 'request') {
      const url = new URL(event.url)
      const statusText = event.networkError || ('HTTP ' + (event.status ?? t('未知')))
      lines.push(`## ${idx + 1}. ${reportText(event.method + ' ' + url.pathname + ' · ' + statusText)}`)
      lines.push(`- ${pick('时间', 'Time')}: ${timeStr}`)
      lines.push(`- ${pick('页面', 'Page')}: ${reportText(event.page)}`)
      lines.push(`- ${pick('请求', 'Request')}: ${reportText(event.method + ' ' + url.origin + url.pathname)}`)
      if (Number.isFinite(event.durationMs)) lines.push(`- ${pick('耗时', 'Duration')}: ${formatDuration(event.durationMs)}`)
    } else {
      const kindLabel = event.errorType === 'unhandledrejection' ? 'Promise' : 'JS'
      lines.push(`## ${idx + 1}. ${kindLabel} · ${reportText(redactText(event.message.split(/[\r\n]/, 1)[0]))}`)
      lines.push(`- ${pick('时间', 'Time')}: ${timeStr}`)
      lines.push(`- ${pick('页面', 'Page')}: ${reportText(event.page)}`)
    }
    if (event.traceId) lines.push(`- Trace ID: \`${event.traceId}\``)
    if (includeRum && event.rum) {
      for (const [label, id] of rumFields(event.rum)) lines.push(`- Web RUM ${label}: \`${id}\``)
    }
    if (event.stack) {
      const stack = redactText(event.stack)
      const fence = codeFence(stack)
      lines.push('', `### ${t('错误栈')}`, fence, stack, fence)
    }
    if (event.trail?.length) {
      const rows = trailRows(event)
      const base = trailDeltaBase(event)
      lines.push('', `### ${t('操作轨迹')}`)
      for (const step of rows) {
        const delta = step === rows.at(-1) ? '' : ` (${formatDelta(step.timestamp, base)})`
        lines.push(`- \`${formatClockMs(step.timestamp)}\`${delta} ${reportText(stepText(step))}`)
      }
    }
    for (const [key, label] of [['query', 'URL 查询参数'], ['requestBody', '请求体']]) {
      if (!event[key]) continue
      const fence = codeFence(event[key])
      lines.push('', '### ' + t(label), fence, event[key], fence)
    }
    if (event.responseBody) {
      const lang = event.responseBody.startsWith('{') || event.responseBody.startsWith('[') ? 'json' : ''
      const fence = codeFence(event.responseBody)
      lines.push('', `### ${t('响应正文')}`, fence + lang, event.responseBody, fence)
    }
    lines.push('')
  })
  return lines.join('\n').trim() + '\n'
}

function downloadMarkdown(filename, content) {
  const blob = new Blob([content], { type: 'text/markdown;charset=utf-8' })
  const url = URL.createObjectURL(blob)
  const link = element('a')
  link.href = url
  link.download = filename
  link.click()
  setTimeout(() => URL.revokeObjectURL(url), 1000)
}

function safeFileSlug(text) {
  return text.replace(/[^a-z0-9\u4e00-\u9fff._-]+/gi, '-').replace(/^-+|-+$/g, '').slice(0, 48) || 'browser-x-ray'
}

function trailDetails(event) {
  const details = disclosure('trail', t('操作轨迹'))
  details.firstElementChild.append(element('span', 'step-count', pick(event.trail.length + ' 步', '(' + event.trail.length + ')')))
  const rows = trailRows(event)
  const steps = element('ol', 'steps')
  const copy = copyButton(() => {
    const lines = rows.map(step => clock.format(step.timestamp) + '  ' + stepText(step))
    return [incidentText(event), '', t('操作轨迹'), ...lines].join('\n')
  }, t('现场摘要和操作轨迹'), true)
  details.append(copy, steps)
  // Don't build up to 2,000 hidden timeline rows when opening a busy tab.
  details.addEventListener('toggle', () => {
    const base = trailDeltaBase(event)
    for (const step of rows) {
      const row = element('li', 'step ' + step.action)
      const time = element('time', '', clock.format(step.timestamp))
      time.dateTime = new Date(step.timestamp).toISOString()
      time.title = formatClockMs(step.timestamp)
      const marker = element('span', 'step-marker')
      marker.append(icon(stepTypes[step.action][2]))
      const labelNode = element('span', 'step-label', stepText(step))
      row.append(time, marker, labelNode)
      if (step !== rows.at(-1)) {
        const delta = element('span', 'step-delta', formatDelta(step.timestamp, base))
        delta.title = formatClockMs(step.timestamp)
        row.append(delta)
      }
      steps.append(row)
    }
  }, { once: true })
  return details
}

function locateEvent(target) {
  const view = activeView()
  let changed = false
  if (!filters[view.type](target) || !matchesQuery(target, view.query)) {
    view.query = ''
    keywordInput.value = ''
    byId('clear-keyword').hidden = true
    changeFilters(view.page, 'all')
    changed = true
  }
  if (changed) feedback(t('已切换到「全部」，显示关联记录。'))
  const card = view.cards.get(target.id)
  if (!card) return
  const group = card.closest('.cancelled-group')
  if (group) group.open = true
  card.querySelector('.record').open = true
  const stack = card.querySelector('.stack')
  if (stack) stack.open = true
  const heading = card.querySelector('.event-meta')
  heading.focus()
  heading.scrollIntoView({ block: 'center' })
  card.classList.add('located')
  heading.addEventListener('blur', () => card.classList.remove('located'), { once: true })
}

function updateRelated(card, event) {
  const related = relatedEvents(event)
  const slot = card.querySelector('.related')
  const key = related.map(item => item.id).join(',')
  if ((slot.dataset.ids || '') === key) return
  slot.dataset.ids = key
  slot.replaceChildren()
  if (!related.length) return
  const label = pick((event.kind === 'request' ? '关联异常 ' : '关联请求 ') + related.length + ' 条',
    (event.kind === 'request' ? 'Related errors' : 'Related requests') + ' (' + related.length + ')')
  if (related.length === 1) {
    const button = element('button', '', label)
    button.type = 'button'
    button.append(icon('chevron-right'))
    button.addEventListener('click', () => locateEvent(related[0]))
    slot.append(button)
  } else {
    const picker = element('select')
    picker.setAttribute('aria-label', label)
    picker.add(new Option(label, ''))
    picker.options[0].disabled = true
    for (const item of related) {
      const text = item.kind === 'error' ? item.message : item.method + ' ' + new URL(item.url).pathname
      picker.add(new Option(clock.format(item.timestamp) + ' · ' + item.page + ' · ' + text, item.id))
    }
    picker.selectedIndex = 0
    picker.addEventListener('change', () => {
      const target = related[picker.selectedIndex - 1]
      picker.selectedIndex = 0
      locateEvent(target)
    })
    slot.append(picker)
  }
}

function setupPathScroll(meta, endpoint) {
  const text = element('span', 'path-text')
  text.append(...endpoint.childNodes)
  endpoint.append(text)
  meta.classList.add('request-meta')

  function measure() {
    if (meta.parentElement.open) return
    const overflow = endpoint.scrollWidth - endpoint.clientWidth
    text.classList.toggle('can-pan', overflow > 0)
    if (overflow > 0) endpoint.style.setProperty('--path-time', Math.min(10000, Math.max(3200, overflow * 32)) + 'ms')
  }
  meta.addEventListener('pointerenter', measure)
  meta.addEventListener('focus', measure)
}

function eventCard(event, expanded, saved = !!snapshot) {
  const card = element('li', 'event')
  card.dataset.id = event.id
  const record = element('details', 'record')
  record.open = expanded
  const meta = element('summary', 'event-meta')
  const body = element('div', 'event-body')
  record.append(meta, body)
  card.append(record)
  const date = new Date(event.recall ? event.startedAt ?? event.timestamp : event.timestamp)
  const time = element('time', '', clock.format(date))
  time.dateTime = date.toISOString()
  time.title = date.toLocaleString(locale) + ' (' + formatClockMs(date.valueOf()) + ')'

  if (event.kind === 'request') {
    const url = new URL(event.url)
    const slowOnly = !event.recall && slow(event) && !failed(event)
    const badge = element('span', 'event-type')
    if (slowOnly) {
      badge.classList.add('slow')
      badge.append(icon('clock-3'), t('慢请求'))
    } else if (cancelled(event)) {
      badge.classList.add('cancelled')
      record.classList.add('cancelled')
      badge.textContent = pick('取消', 'Canceled')
    } else if (event.recall && !failed(event)) {
      badge.classList.add('success')
      record.classList.add('success')
      badge.textContent = event.status
    } else {
      badge.textContent = event.status || t('网络')
      badge.title = event.status ? 'HTTP ' + event.status : t('网络失败')
      record.classList.add('failure')
    }
    const endpoint = element('strong', 'endpoint')
    for (const part of url.pathname.slice(1).split('/')) {
      endpoint.append(element('wbr'), '/' + part)
    }
    if (url.pathname.length > 28) meta.classList.add('long-path')
    endpoint.title = event.method + ' ' + event.url
    setupPathScroll(meta, endpoint)
    meta.append(badge, element('span', 'method', event.method), endpoint)
    if (slowOnly) {
      const elapsed = element('span', 'elapsed', formatDuration(event.durationMs))
      elapsed.title = event.durationMs + ' ms'
      meta.append(elapsed)
    }
    const sub = element('div', 'event-sub')
    sub.append(icon('globe'), element('span', 'host', url.host))
    if (Number.isFinite(event.durationMs)) {
      const duration = element('span', 'duration')
      duration.append(icon('clock-3'))
      if (slow(event)) {
        duration.classList.add('slow')
        if (!slowOnly) duration.append(t('慢请求') + ' ')
      }
      duration.append(formatDuration(event.durationMs))
      if (event.durationMs >= 1000) duration.title = event.durationMs + ' ms'
      sub.append(duration)
    }
    if (slowOnly) {
      sub.append(element('span', 'http-status', 'HTTP ' + event.status), time)
    } else meta.append(time)
    if (event.recall) {
      if (Number.isFinite(event.responseBytes)) {
        const n = event.responseBytes
        sub.append(element('span', 'size', n < 1024 ? n + ' B' : (n / 1024).toFixed(1) + ' KiB'))
      }
      meta.append(sub)
      body.append(element('span', 'request-page', t('页面') + ' · ' + event.page))
    } else body.append(sub)
    if (event.networkError) {
      const reason = cancelled(event) ? t('请求已取消，无响应正文') : t('网络错误，无响应正文')
      body.append(element('p', 'network-error', reason + ' · ' + event.networkError))
    }
    if (!event.traceId) body.append(element('p', 'hint no-trace', t('未捕获到 Trace ID')))
  } else {
    const rejected = event.errorType === 'unhandledrejection'
    const match = /^(?:Uncaught (?:\(in promise\) )?)?([\w.]*Error):\s*/.exec(event.message)
    const badge = element('span', 'event-type js', rejected ? 'Promise' : 'JS')
    badge.title = rejected ? t('未处理的 Promise 拒绝') : t('JS 异常')
    record.classList.add('exception')
    meta.append(badge, element('strong', 'endpoint', match?.[1] || (rejected ? t('未捕获异常') : t('页面异常'))), time)
    body.append(element('p', 'headline', match ? event.message.slice(match[0].length) : event.message))
    if (event.stack) {
      const details = disclosure('stack', t('错误栈'))
      details.open = expanded
      const preview = element('div', 'body-preview')
      const pre = element('pre', '', event.stack)
      preview.append(pre, copyButton(pre, t('错误栈')))
      details.append(preview)
      body.append(details)
    } else {
      body.append(element('p', 'hint no-trace', t('浏览器未提供错误栈')))
    }
  }
  meta.append(icon('chevron-down'))
  if (event.traceId) body.append(traceDetails(event))
  if (event.rum) body.append(rumDetails(event))
  if (event.trail?.length) body.append(trailDetails(event))
  if (event.query) {
    const items = event.query.split('\n').filter(Boolean).length
    body.append(bodyDetails('query', t('URL 查询参数'), event.query, pick(items + ' 项', '(' + items + ')')))
  }
  if (event.requestBody) {
    const bytes = Number.isFinite(event.requestBodyBytes) ? event.requestBodyBytes : textEncoder.encode(event.requestBody).length
    body.append(bodyDetails('request-body', t('请求体'), event.requestBody, formatBytes(bytes)))
  } else if (event.requestBodyReason) body.append(element('p', 'hint no-response', t('请求体') + ' · ' + t(event.requestBodyReason)))
  if ((event.recall || failed(event)) && !event.networkError) body.append(responseDetails(event))
  const actions = element('div', 'incident-actions')
  actions.append(element('span', 'related'))
  if (!saved && (event.recall || current.recallEnabled)) {
    const action = element('button', 'recall-action', event.recall ? t('保存此请求') : t('回溯前 60 秒'))
    action.type = 'button'
    action.prepend(icon(event.recall ? 'bookmark-plus' : 'history'))
    action.addEventListener('click', () => event.recall ? saveRecall([event]) : switchMode(true, { at: event.timestamp, label: anchorLabel(event) }))
    actions.append(action)
  }
  actions.append(copyButton(() => incidentText(event), t('现场摘要')))
  body.append(actions)
  return card
}

// Keep open details and keyboard focus when live results are prepended.
function place(parent, child, index) {
  const next = parent.children[index] ?? null
  if (next === child) return
  if (child.isConnected && parent.moveBefore) parent.moveBefore(child, next)
  else parent.insertBefore(child, next)
}

function pageGroup(page) {
  const section = element('section', 'page-group')
  section.dataset.page = page
  const muted = element('details', 'cancelled-group')
  muted.append(element('summary'), element('ol'))
  const heading = element('h3', 'path')
  heading.append(icon('file'), page)
  section.append(heading, element('ol'), muted)
  return section
}

function renderEvents(events, view) {
  const groups = new Map()
  for (const event of events) {
    if (!groups.has(event.page)) groups.set(event.page, [])
    groups.get(event.page).push(event)
  }
  const sections = new Map([...list.children].map(node => [node.dataset.page, node]))
  // Keep the native disclosure state across filters, but never reuse a live
  // card in a saved snapshot (which may exclude the response body).
  const cards = view.cards
  const visible = new Set(events.map(event => event.id))
  for (const [id, card] of cards) {
    if (!visible.has(id)) card.remove()
  }
  // Open useful examples on first display, leaving manual choices alone during live updates.
  const firstFailure = !list.querySelector('.record.failure') && events.find(failed)
  const firstError = !list.querySelector('.record.exception') && events.find(event => event.kind === 'error')
  const firstCancelled = !list.querySelector('.record.cancelled') && events.find(cancelled)
  let index = 0
  for (const [page, items] of groups) {
    const section = sections.get(page) || pageGroup(page)
    sections.delete(page)
    place(list, section, index++)
    const [heading, normal, muted] = section.children
    heading.hidden = !!pages.value
    let shown = 0
    let hidden = 0
    for (const event of items) {
      const card = cardFor(view, event, event === firstFailure || event === firstError || event === firstCancelled)
      updateMatchHint(card, event, view.query)
      if (event.traceId) updateRelated(card, event)
      if (view.type === 'all' && cancelled(event)) place(muted.lastElementChild, card, hidden++)
      else place(normal, card, shown++)
    }
    muted.hidden = hidden === 0
    if (hidden) {
      muted.firstElementChild.replaceChildren(icon('ban'), pick('请求取消 · ' + hidden + ' 条', 'Canceled requests · ' + hidden), icon('chevron-right'))
    }
  }
  for (const node of sections.values()) node.remove()
}

function byRequestStart(a, b) {
  return (b.startedAt ?? b.timestamp) - (a.startedAt ?? a.timestamp)
}

// Keep only disclosure names when releasing a view's cached bodies.
function releaseCards(view) {
  for (const [id, card] of view.cards) {
    view.disclosures.set(id, [...card.querySelectorAll('details[open]')].map(node => node.classList[0]))
  }
  view.cards.clear()
}

function cardFor(view, event, expanded = false) {
  const old = view.cards.get(event.id)
  if (old) {
    // The SDK may finish assembling an event after its incident is visible.
    const key = event.rum?.resourceId || event.rum?.errorId
    if (!key || old.dataset.linked === key) return old
    view.disclosures.set(event.id, [...old.querySelectorAll('details[open]')].map(node => node.classList[0]))
    old.remove()
  }
  const open = view.disclosures.get(event.id)
  const card = eventCard(event, open ? open.includes('record') : expanded)
  const linked = event.rum?.resourceId || event.rum?.errorId
  if (linked) card.dataset.linked = linked
  if (open) {
    for (const detail of card.querySelectorAll('.event-body details')) detail.open = open.includes(detail.classList[0])
    view.disclosures.delete(event.id)
  }
  view.cards.set(event.id, card)
  return card
}

function renderTimeline(events, view) {
  // Group by the last recorded interaction, without assuming it caused the request.
  const items = [...events].sort(byRequestStart)
  const visible = new Set(items.map(event => event.id))
  for (const [id, card] of view.cards) if (!visible.has(id)) card.remove()
  for (const row of timeline.querySelectorAll('.action-marker')) row.remove()
  let index = 0
  let lastStep
  const grouped = items.some(event => event.trail?.length)
  for (const event of items) {
    const step = event.trail?.at(-1)
    if (step) {
      if (!lastStep || step.timestamp !== lastStep.timestamp || step.label !== lastStep.label || step.action !== lastStep.action) {
        const marker = element('li', 'action-marker')
        marker.append(icon(stepTypes[step.action][2]), element('span', '', stepText(step)), element('time', '', clock.format(step.timestamp)))
        place(timeline, marker, index++)
      }
    } else if (grouped && (lastStep || index === 0)) {
      const marker = element('li', 'action-marker unattributed')
      marker.append(icon('clock-3'), element('span', '', t('无关联操作')))
      place(timeline, marker, index++)
    }
    lastStep = step
    const card = cardFor(view, event)
    updateMatchHint(card, event, view.query)
    place(timeline, card, index++)
  }
}

// Only the active document has a listener. Suspended lists belong to this
// panel, never to the worker or storage, and contain no detached DOM trees.
const suspendedDebug = new Map()
let debugging
let debugNotice
const healthBox = byId('rum-health')
let healthPane
const cloud = cloudPanel(byId('cloud-checks'), ts => clock.format(ts), () => healthPane?.render())
function debugVisible() {
  return debugActive && !byId('live').hidden && !snapshot
}

function refreshCloud(relabel) {
  if (!cloud.enabled) return
  const active = debugVisible() && debugging?.ready
  if (!active || !lastRum?.ids) return cloud.clear()
  const key = debugging.origin + '/' + lastRum.ids.appId
  const saved = consoleTarget({ origin: debugging.origin, ids: lastRum.ids, key })
  cloud.update(debugging, lastRum, saved.workspace, relabel)
}
const debugList = byId('debug-events')
// Chrome reparses the external sprite for each new <use> in the live list.
const debugChevron = byId('debug-chevron').content
const debugType = byId('debug-type')
const debugSearch = byId('debug-search')
const debugTypes = { view: 'View', action: 'Action', resource: 'Resource', error: 'Error', long_task: 'Long Task' }

function closeHealth() {
  healthBox.open = false
  healthPane = undefined
  const host = byId('health-result')
  if (host.firstChild) host.replaceChildren()
}

function healthUnavailable() {
  healthPane = undefined
  if (healthBox.open) byId('health-result').textContent = pick('检查暂不可用，请收起后重试。', 'Close and reopen this section to try again.')
}

healthBox.addEventListener('toggle', async () => {
  if (!healthBox.open || !debugVisible() || current.paused) return closeHealth()
  const host = byId('health-result')
  try {
    // Fetch local styles and the optional module together on first open.
    if (!byId('health-styles')) {
      const stylesheet = document.createElement('link')
      stylesheet.id = 'health-styles'
      stylesheet.rel = 'stylesheet'
      stylesheet.href = './health.css'
      document.head.append(stylesheet)
    }
    const { createHealth } = await import('./health-panel.js')
    if (!healthBox.open || healthPane || !debugVisible() || current.paused) return
    healthPane = createHealth(host, {
      element, icon, debugTypes, cloud, checkRum, clock: ts => clock.format(ts),
      page: () => lastRum, debug: () => debugging, unavailable: healthUnavailable
    })
    healthPane.render()
  } catch {
    healthUnavailable()
  }
})

function debugText(id, text) {
  const node = byId(id)
  if (node.textContent !== text) node.textContent = text
}

function renderDebugStatus() {
  const live = !!debugging?.ready
  refreshCloud()
  if (byId('debug-live').hidden === live) {
    byId('rum-debug-tab').classList.toggle('enabled', live)
    byId('debug-intro').hidden = live
    byId('debug-live').hidden = !live
  }
  if (live) {
    if (!debugVisible()) return
    const { events, lost, receivedAt } = debugging
    const latest = events.find(e => e.ids)
    const app = byId('debug-app')
    const appId = latest?.ids.appId || lastRum?.ids?.appId || ''
    if (app.title !== appId) app.textContent = app.title = appId
    const filtered = events.filter(e => e.reason).length
    const count = events.length - filtered
    debugText('debug-count', pick('已采集 ' + count + ' · 已过滤 ' + filtered,
      count + ' collected · ' + filtered + ' filtered') +
      (lost ? pick(' · 已移除 ' + lost, ' · ' + lost + ' evicted') : '') +
      (receivedAt ? pick(' · 最近收到 ', ' · Last received ') + formatClockMs(receivedAt) : ''))
    const http = lastRum?.http
    const result = http ? 'HTTP ' + http : http === 0 ? pick('状态不可见', 'status hidden') : pick('未观察到', 'not observed')
    debugText('debug-intake', !byId('cloud-checks').hidden ?
      pick('最近批次上报 ' + result + ' · 单条事件需单独核验', 'Last batch · ' + result + '. Check individual events separately.') :
      pick('最近批次上报 ' + result + '，单条入库请到控制台核对。',
      'Last batch · ' + result + '. Check individual events in the console.'))
    byId('debug-clear').disabled = !events.length
    return
  }
  const notice = byId('debug-notice')
  const reason = current.paused ? 'paused' : debugNotice ?? (lastRum?.status === 'absent' ? 'absent' : '')
  const tips = {
    paused: pick('已暂停采集。请先恢复采集。', 'Resume capture to start debugging.'),
    absent: pick('未检测到兼容的 Web RUM SDK。请检查页面的 SDK 接入情况。', 'No compatible Web RUM SDK detected. Check the SDK setup on this page.'),
    refresh: pick('请刷新业务页面以加载新版采集脚本。', 'Reload the page to update the capture script.'),
    unsupported: pick('请确认 Web RUM 已初始化并支持实时调试。旧版 SDK 仍可使用接入自检和页面范围查询。',
      'Check that Web RUM is ready and supports live debugging. Older SDKs still support checks and view-based queries.'),
    busy: pick('此页面已有调试会话。请先结束它，或稍后重试。', 'Another debugger is active. Stop it or retry shortly.'),
    changed: pick('页面已更新或调试已断开。请重新开始调试。', 'The page changed or disconnected. Start debugging again.')
  }
  notice.textContent = tips[reason] || ''
  notice.hidden = !notice.textContent
  byId('debug-start').disabled = !!current.paused || !!debugging
}

function debugReason(reason) {
  if (reason === 'beforeSend') return pick('beforeSend 过滤', 'Filtered by beforeSend')
  if (reason === 'rateLimit') return pick('SDK 限流', 'Rate limited')
  if (reason === 'session') return pick('会话未采集', 'Session not tracked')
}

function debugCard(event) {
  const { type, ids, reason, date, ms } = event
  const reasonText = debugReason(reason)
  const title = reasonText || [event.method, event.name].filter(Boolean).join(' ') ||
    (type === 'long_task' ? pick('主线程阻塞', 'Main thread blocked') : debugTypes[type])
  const row = element(reason ? 'div' : 'details', 'debug-event')
  row.dataset.type = type
  row.classList.toggle('filtered', !!reason)
  const header = element(reason ? 'div' : 'summary', 'debug-summary')
  const line = element('div', 'debug-line')
  line.append(element('span', 'debug-tag', debugTypes[type]))
  if (event.status != null) line.append(element('span', event.status >= 400 ? 'debug-failed' : '',
    event.status === 0 ? pick('状态不可见', 'Status hidden') : String(event.status)))
  if (ms != null && !reason) line.append(element('span', 'debug-duration', formatDuration(ms)))
  line.append(element('time', '', formatClockMs(date)))
  if (!reason) line.append(debugChevron.cloneNode(true))
  const name = element('div', 'debug-name', title)
  name.title = title
  header.append(line, name)
  row.append(header)
  if (reason) return row
  // Build the heavier links and copy controls only when inspected.
  function showBody() {
    if (!row.open || row.childElementCount > 1) return
    const body = element('div', 'debug-body')
    const tags = [['service', event.service], ['env', event.env], ['version', event.version]].filter(([, value]) => value)
    if (event.status === 0) tags.push(['status', '0'])
    if (ids) tags.push([pick('会话采样', 'Session'), pick('已采样', 'Sampled') +
      (event.sampleRate == null ? '' : pick(' · 配置 ', ' · rate ') + event.sampleRate + '%')])
    if (tags.length) {
      const tagsBox = element('div', 'debug-fields')
      for (const [key, value] of tags) tagsBox.append(element('span', '', key), element('code', '', value))
      body.append(tagsBox)
    }
    const fields = ids ? rumFields(ids) : []
    if (event.traceId && !ids?.traceId) fields.push(['Trace ID', event.traceId])
    if (fields.length) body.append(rumRows(fields))
    if (ids) {
      const kind = type === 'resource' ? 'request' : type
      const at = type === 'resource' ? date + (ms || 0) : date
      cloud.addRow(body, event)
      body.append(consoleRow(current.origin, ids, date, kind, at, event.traceId))
    }
    if (event.fields.length) {
      body.append(element('strong', 'debug-attributes', pick('自定义属性', 'Custom attributes')))
      const attrs = element('div', 'debug-fields')
      for (const [key, value] of event.fields) {
        attrs.append(element('span', '', key), element('code', '', value ?? pick('未展示', 'Hidden')))
      }
      body.append(attrs)
    }
    row.append(body)
  }
  row.addEventListener('toggle', showBody)
  if (event.open) {
    row.open = true
    showBody()
    delete event.open
  }
  return row
}

function setDebugVisible(visible) {
  const view = byId('rum-debug')
  if (view.hidden === !visible) return
  if (!visible) closeHealth()
  if (visible && debugging?.background) {
    void readDebug(debugging, 'foreground').catch(() => {})
  }
  view.hidden = !visible
  // Keep expanded cards on their events, but detach the list once so hidden
  // evictions release their cards without doing DOM work on every batch.
  if (!visible && debugging?.ready && debugList.childElementCount) {
    debugList.replaceChildren()
    debugging.dirty = true
  }
}

function renderDebugEvents(relabel = false, added = 0) {
  if (relabel) refreshCloud(true)
  if (!debugging?.ready || !debugVisible()) {
    if (debugging?.ready) debugging.dirty = true
    renderDebugStatus()
    return
  }
  const languageChanged = debugging.locale !== locale
  debugging.locale = locale
  debugging.dirty = false
  const type = debugType.value
  const query = debugSearch.value.trim().toLowerCase()
  // The old cards are already in order when the entire incoming batch
  // precedes the previous first card. Late arrivals use full reconciliation.
  const { events } = debugging
  const prepend = added && !languageChanged && !type && !query &&
    events[added]?.card === debugList.firstElementChild && debugList.childElementCount === events.length - added
  const limit = prepend ? added : events.length
  let index = 0
  for (let i = 0; i < limit; i++) {
    const event = events[i]
    const selected = type === 'filtered' ? event.reason : !type || event.type === type
    if (languageChanged && event.card) {
      const old = event.card
      event.card = debugCard(event)
      event.card.open = old.open
      old.replaceWith(event.card)
    }
    if (!selected || (query && !event.search.includes(query))) {
      event.card?.remove()
      continue
    }
    event.card ??= debugCard(event)
    place(debugList, event.card, index++)
  }
  const empty = byId('debug-empty')
  if (empty.hidden !== !!index) empty.hidden = !!index
  if (!index) debugText('debug-empty', events.length ? pick('没有匹配的事件。', 'No matching events.') :
    pick('正在监听。请点击页面或发起请求。SDK 处理完事件后就会显示，无需等待批次上报。',
      'Listening. Click or make a request. Events appear when the SDK finishes processing them, before the batch upload.'))
  renderDebugStatus()
}

function suspendDebug(session) {
  session.active = debugActive
  session.scroll = window.scrollY
  session.type = debugType.value
  session.query = debugSearch.value
  for (const event of session.events) {
    if (event.card?.open) event.open = true
    delete event.card
  }
  // The previous read may already be in transit. Drain the last entries and
  // release the SDK before the same document can be subscribed again.
  const tail = readDebug(session, 'suspend').catch(() => undefined)
  session.closed = Promise.all([session.pending, tail]).then(([, batch]) => {
    if (batch) appendDebug(session, batch)
  })
  suspendedDebug.set(session.tabId, session)
}

function stopDebug(reason, suspend = false) {
  const session = debugging
  closeHealth()
  if (session?.ready) byId('debug-intro').before(healthBox)
  debugging = undefined
  debugNotice = reason
  if (session?.ready) {
    if (suspend) suspendDebug(session)
    else {
      session.version++
      void readDebug(session, 'stop').catch(() => {})
    }
  }
  debugList.replaceChildren()
  debugType.value = debugSearch.value = ''
  byId('debug-values').checked = false
  renderDebugStatus()
}

function appendDebug(session, batch) {
  if (batch.events.length) {
    session.receivedAt = Date.now()
    const matches = []
    for (const event of batch.events) {
      if (event.key) matches.push({ key: event.key, ids: event.ids })
      delete event.key
      event.search = [event.name, event.method, event.status, event.traceId, event.reason, event.type,
        event.service, event.env, event.version, ...Object.values(event.ids ?? {}), ...(event.fields ?? []).flat()].join(' ').toLowerCase()
    }
    if (matches.length) {
      void message({ type: 'link-rum-events', tabId: session.tabId, origin: session.origin, matches })
        .catch(() => { if (session === debugging) feedback(pick('部分事件 ID 未能关联。', 'Some IDs could not be linked.'), true) })
    }
    session.events.unshift(...batch.events.reverse())
    session.events.sort((a, b) => b.date - a.date)
    const removed = session.events.splice(100)
    for (const event of removed) if (event.card?.isConnected) event.card.remove()
    session.lost += batch.lost + removed.length
    if (healthPane && session === debugging) healthPane.notify(removed)
  }
}

async function receiveDebug(session, clear = false) {
  const version = ++session.version
  session.background = !debugVisible()
  const batch = await readDebug(session, clear ? 'clear' : 'take', session.background).catch(() => undefined)
  if (session.version !== version) return
  if (batch) appendDebug(session, batch)
  if (session !== debugging) return
  if (!batch) return stopDebug('changed')
  if (batch.events.length) {
    if (debugVisible()) renderDebugEvents(false, batch.events.length)
    else session.dirty = true
    analysisPane?.notify()
  }
  // Reuse the page's intake observer. Idle sessions don't need periodic scans
  // of the full Resource Timing buffer.
  if (batch.intakeChanged) session.recheck = true
  if (session.recheck && Date.now() - (lastRum?.checkedAt ?? 0) > 2000) {
    session.recheck = false
    void checkRum()
  }
  session.pending = receiveDebug(session)
}

function beginDebug(saved) {
  const session = debugging = {
    tabId: current.tabId, origin: current.origin, owner: crypto.randomUUID(),
    documentId: saved?.documentId, values: saved?.values ?? byId('debug-values').checked,
    events: [], lost: 0, version: 0
  }
  renderDebugStatus()
  const connected = connectDebug(session, saved)
  // A second switch during reconnection must wait for the first attempt.
  if (saved) saved.closed = connected
}

async function connectDebug(session, saved) {
  if (saved) await saved.closed
  if (debugging !== session) return
  const result = await startDebug(session).catch(() => 'changed')
  if (debugging !== session) {
    if (result === 'active') await readDebug(session, 'stop').catch(() => {})
    return
  }
  suspendedDebug.delete(session.tabId)
  if (result !== 'active') return stopDebug(typeof result === 'string' ? result : 'changed')
  if (saved) {
    session.events = saved.events
    session.lost = saved.lost
    session.receivedAt = saved.receivedAt
    debugType.value = saved.type
    debugSearch.value = saved.query
    byId('debug-values').checked = saved.values
  }
  session.ready = true
  byId('cloud-checks').after(healthBox)
  renderDebugEvents()
  healthPane?.render()
  if (saved?.active && debugActive && !snapshot && byId('history').hidden) window.scrollTo(0, saved.scroll)
  session.pending = receiveDebug(session)
}

byId('debug-start').addEventListener('click', () => {
  if (!debugging && current.enabled && !current.paused && debugActive) beginDebug()
})
byId('debug-clear').addEventListener('click', () => {
  if (!debugging?.ready) return
  cloud.clear()
  debugList.replaceChildren()
  debugging.events = []
  debugging.lost = 0
  debugging.receivedAt = undefined
  healthPane?.render('reset')
  renderDebugEvents()
  debugging.pending = receiveDebug(debugging, true)
})
byId('debug-stop').addEventListener('click', () => stopDebug())
debugSearch.addEventListener('input', () => renderDebugEvents())
debugType.addEventListener('change', () => renderDebugEvents())
window.addEventListener('pagehide', () => {
  suspendedDebug.clear()
  stopDebug()
})

// The analysis view is a point-in-time read. No new background listeners,
// body inspection or timing probes run while the user is in other views.
function closeAnalysis() {
  analysisActive = false
  analysisPane?.close()
  analysisPane = undefined
  byId('analysis').hidden = true
}

// Chrome also emits 'loading' for pushState, replaceState and hash changes.
// Reuse the existing top-frame check whenever capture is enabled.
function verifyAnalysisDocument(pane, id) {
  if (pane === analysisPane && pane.documentId && pane.documentId !== id) {
    closeAnalysis()
    renderRecords()
  }
}

async function openAnalysis() {
  const host = byId('analysis')
  host.textContent = pick('正在分析…', 'Analyzing…')
  try {
    const { createAnalysis } = await import('./analysis-panel.js')
    if (!analysisActive || analysisPane) return
    analysisPane = createAnalysis(host, {
      message, element, icon, stepText, formatClockMs, formatDuration, feedback, downloadMarkdown,
      current: () => current, debug: () => debugging, documentId: () => lastRum?.documentId,
      showRecall: () => switchMode(true), consoleRow, rumFields, rumRows,
      target: ids => consoleTarget({ origin: current.origin, ids, key: current.origin + '/' + ids.appId })
    })
    await analysisPane.load()
  } catch {
    if (analysisActive) host.textContent = pick('分析暂不可用，请重新打开此标签。', 'Reopen this tab to retry analysis.')
  }
}

function switchMode(recall, anchor, mode = '') {
  const debug = mode === 'debug'
  const analysis = mode === 'analysis'
  if (busy || snapshot || !current.enabled ||
      (recall === recallActive && debug === debugActive && analysis === analysisActive)) return
  if (!debugActive && !analysisActive) activeView().scroll = window.scrollY
  if (analysisActive) closeAnalysis()
  recallActive = recall
  debugActive = debug
  analysisActive = analysis
  refreshCloud()
  if (anchor) recallView = { ...newView(''), anchor }
  if (!recall) {
    releaseCards(recallView)
    delete current.recallEvents
  }
  list.replaceChildren()
  timeline.replaceChildren()
  showSettings(false)
  feedback('')
  renderRecords()
  const tab = byId(selectedTab())
  tab.focus({ preventScroll: true })
  // On re-entry the timeline has no rows until the worker returns its data.
  if (recall) recallView.restoreScroll = true
  else window.scrollTo(0, debug || analysis ? 0 : liveView.scroll)
  if (analysis) {
    void openAnalysis()
    return
  }
  if (debug) void checkRum()
  void refresh()
}

byId('incidents-tab').addEventListener('click', () => switchMode(false))
byId('recall-tab').addEventListener('click', () => switchMode(true))
byId('analysis-tab').addEventListener('click', () => switchMode(false, null, 'analysis'))
byId('rum-debug-tab').addEventListener('click', () => switchMode(false, null, 'debug'))
byId('mode-tabs').addEventListener('keydown', event => {
  if (!['Home', 'End', 'ArrowLeft', 'ArrowRight'].includes(event.key)) return
  event.preventDefault()
  const tabs = [...byId('mode-tabs').children]
  const index = tabs.indexOf(event.target)
  const target = event.key === 'Home' ? 0 : event.key === 'End' ? tabs.length - 1 :
    (index + (event.key === 'ArrowRight' ? 1 : -1) + tabs.length) % tabs.length
  tabs[target].click()
})
byId('enable-recall').addEventListener('click', () => {
  void updateSite({
    type: 'set-recall', enabled: true,
    trailEnabled: !current.trailEnabled && byId('recall-trail-option').checked,
    queryEnabled: byId('recall-query-option').checked
  }, t('已开启本站请求回溯。'))
})
byId('dismiss-recall-pressure').addEventListener('click', () => {
  byId('recall-pressure').hidden = true
})
byId('recall-query').addEventListener('change', event => {
  void updateSite({ type: 'set-recall-query', enabled: event.target.checked }, t('已更新回溯设置，仅影响新请求。'))
})
byId('disable-recall').addEventListener('click', () => {
  confirmAction(t('关闭本站请求回溯？'), t('将清空所有标签页中本站的临时回溯。现场记录和已保存现场不受影响。'),
    t('关闭回溯'), { type: 'set-recall', enabled: false })
})
function clearRecallWindow() {
  delete recallView.anchor
  renderRecords()
  byId('recall-tab').focus()
}
byId('recall-window').addEventListener('click', clearRecallWindow)
byId('clear-window-btn').addEventListener('click', () => {
  recallView.page = recallView.query = ''
  recallView.type = 'all'
  clearRecallWindow()
})

function selectedTab() {
  return analysisActive ? 'analysis-tab' : debugActive ? 'rum-debug-tab' : recallActive ? 'recall-tab' : 'incidents-tab'
}

function renderMode(recalling, intro) {
  const selectedId = selectedTab()
  for (const tab of byId('mode-tabs').children) {
    const selected = tab.id === selectedId
    tab.setAttribute('aria-selected', String(selected))
    tab.tabIndex = selected ? 0 : -1
  }
  setDebugVisible(debugActive && !snapshot)
  byId('analysis').hidden = !analysisActive || !!snapshot
  byId('records').hidden = (debugActive || analysisActive) && !snapshot
  if ((debugActive || analysisActive) && !snapshot) return
  const liveRecall = !snapshot && recallActive
  list.hidden = recalling
  byId('recall-events').hidden = !recalling || intro
  byId('recall-intro').hidden = !intro
  byId('recall-trail-row').hidden = !!current.trailEnabled
  byId('recall-controls').hidden = !liveRecall || intro
  byId('recall-query').checked = !!current.queryEnabled
  const range = byId('recall-window')
  const anchor = liveRecall ? recallView.anchor : null
  range.hidden = !anchor
  if (anchor) {
    const at = clock.format(typeof anchor === 'object' ? anchor.at : anchor)
    const label = anchor.label || ''
    const time = pick(at + ' 前 60 秒', '60s before ' + at)
    range.replaceChildren(element('span', 'window-text', time), icon('x'))
    if (label) range.prepend(element('span', 'window-source', label), ' · ')
    range.title = [label, time, pick('移除时间限制', 'Clear time filter')].filter(Boolean).join(' · ')
  }
  byId('success-filter').hidden = !recalling
  types.querySelector('input[value="error"]').parentElement.hidden = recalling
  byId('records-heading').querySelector('h2').textContent = recalling ? t('请求时间线') : t('现场记录')
  byId('save-snapshot').lastChild.nodeValue = liveRecall ? t('保存结果') : t('保存现场')
  const clear = byId('clear-events')
  clear.title = liveRecall ? t('清空所选页面的回溯') : t('清空记录')
  clear.setAttribute('aria-label', clear.title)
  keywordInput.placeholder = recalling ? t('搜索接口、操作、请求体或响应…') : t('搜索路径、状态码、Trace ID 或报错…')
}

function pageScope() {
  const page = activeView().page
  return page === followPage ? current.page : page || null
}

function renderRecords() {
  const state = activeState()
  const view = activeView()
  const recalling = snapshot ? !!snapshot.recall : recallActive
  const intro = !snapshot && recallActive && !state.recallEnabled
  renderMode(recalling, intro)
  if (analysisActive && !snapshot) return
  if (debugActive && !snapshot) {
    if (debugging?.dirty) renderDebugEvents()
    else renderDebugStatus()
    return
  }
  if (intro) {
    byId('filters').hidden = byId('records-heading').hidden = byId('empty').hidden = true
    return
  }
  const canRead = !!snapshot || state.enabled
  const paths = new Set(state.page ? [state.page] : [])
  const pathCounts = new Map()
  const retained = new Map()
  for (const event of state.events) {
    paths.add(event.page)
    pathCounts.set(event.page, (pathCounts.get(event.page) || 0) + 1)
    retained.set(event.id, event)
  }
  if (!recalling || state.recallEvents) {
    for (const id of view.disclosures.keys()) if (!retained.has(id)) view.disclosures.delete(id)
  }
  for (const [id, card] of view.cards) {
    if (!retained.has(id) || (!retained.get(id).responseBody && card.querySelector('.response .body-preview') && retained.get(id).kind === 'request')) {
      card.remove()
      view.cards.delete(id)
    }
  }
  if (view.page && view.page !== followPage) paths.add(view.page)
  const suffix = n => n > 0 ? ' (' + n + ')' : ''
  const options = []
  if (!snapshot) {
    const currentCount = state.page ? (pathCounts.get(state.page) || 0) : 0
    options.push(new Option(t('跟随当前页') + ' · ' + (state.page || '—') + suffix(currentCount), followPage))
  }
  options.push(new Option(t('全部页面') + suffix(state.events.length), ''))
  for (const path of paths) options.push(new Option(path + suffix(pathCounts.get(path) || 0), path))
  // Do not rebuild the native picker while its options are unchanged.
  if (options.length !== pages.length || options.some((o, i) => o.text !== pages.options[i].text)) {
    pages.replaceChildren(...options)
  }
  pages.value = view.page
  pages.title = pages.selectedOptions[0].text
  if (keywordInput.value !== view.query) keywordInput.value = view.query
  byId('clear-keyword').hidden = !view.query
  const slowLabel = types.querySelector('input[value="slow"]')?.parentElement
  if (slowLabel) {
    const secs = slowThresholdMs / 1000
    slowLabel.title = pick('新请求的慢请求阈值为 ' + secs + ' 秒', 'Threshold for new requests: ' + secs + 's')
  }
  const page = pageScope()
  const scoped = state.events.filter(event => !page || event.page === page)
  const searched = view.query.trim() ? scoped.filter(event => matchesQuery(event, view.query)) : scoped
  const visible = searched.filter(filters[view.type])
  for (const input of types.querySelectorAll('input')) {
    input.checked = input.value === view.type
    const number = searched.filter(filters[input.value]).length
    const count = input.nextElementSibling
    if (count.textContent !== String(number)) count.textContent = number
  }
  byId('records-heading').hidden = !canRead
  byId('filters').hidden = !canRead
  byId('record-actions').hidden = !!snapshot || !state.enabled
  const clearableCount = recalling && !snapshot
    ? (current.recallEvents ?? []).filter(event => !page || event.page === page).length
    : scoped.length
  byId('clear-events').disabled = busy || clearableCount === 0
  byId('save-snapshot').disabled = busy || !(recalling ? visible : scoped).length
  byId('export-live').disabled = busy || visible.length === 0
  byId('copy-report').disabled = byId('export-snapshot').disabled = visible.length === 0
  byId('count').textContent = recordCount(visible.length)
  const empty = byId('empty-text')
  byId('empty').hidden = visible.length > 0
  const hasQuery = Boolean(view.query.trim())
  byId('clear-window-btn').hidden = !canRead || !recalling || !!snapshot || !view.anchor || hasQuery || visible.length > 0
  byId('clear-search-btn').hidden = !canRead || !hasQuery
  byId('show-all').hidden = !canRead || !!view.anchor || hasQuery || scoped.length > 0 || !state.events.length
  byId('reload-tab').hidden = recalling || !canRead || !!snapshot || hasQuery || state.paused || state.events.length > 0
  if (!state.origin) empty.textContent = t('请打开 HTTP 或 HTTPS 网页。')
  else if (!canRead) empty.textContent = t('启用后自动记录本站的失败请求、慢请求和页面异常，包括跨域接口请求。')
  else if (hasQuery && !searched.length) empty.textContent = pick(
    '没有匹配「' + view.query.trim() + '」的记录。',
    'No records match “' + view.query.trim() + '”.')
  else if (scoped.length) empty.textContent = pick(
    '该类型暂无记录。所选页面共 ' + scoped.length + ' 条。' + (snapshot || recalling ? '' : '保存和清空包含全部类型。'),
    'No matches in ' + recordCount(scoped.length) + '.' + (snapshot || recalling ? '' : ' Save and clear apply to all types.'))
  else if (state.events.length) empty.textContent = pick('该页面暂无记录，其他页面有 ' + state.events.length + ' 条。',
    'No records for this page. Other pages have ' + recordCount(state.events.length) + '.')
  else if (state.paused) empty.textContent = t('采集已暂停。继续采集后可记录新事件。')
  else if (recalling) empty.textContent = view.anchor ? t('这段时间内没有可回溯的请求。') : t('暂无请求。请在网页上执行查询等操作，关闭侧栏后也会继续记录。')
  else empty.textContent = t('请重现刚才的操作。如果异常发生在页面加载时，请刷新一次。')
  if (recalling) renderTimeline(visible, view)
  else renderEvents(visible, view)
}

function changeFilters(page, type) {
  const view = activeView()
  view.page = page
  view.type = type
  renderRecords()
  feedback('')
}

pages.addEventListener('change', () => changeFilters(pages.value, types.querySelector(':checked').value))
types.addEventListener('change', event => changeFilters(pages.value, event.target.value))
keywordInput.addEventListener('input', () => {
  const view = activeView()
  view.query = keywordInput.value
  renderRecords()
})
function clearSearch() {
  const view = activeView()
  view.query = ''
  keywordInput.value = ''
  renderRecords()
  keywordInput.focus()
}
byId('clear-keyword').addEventListener('click', clearSearch)
byId('clear-search-btn').addEventListener('click', clearSearch)
byId('show-all').addEventListener('click', () => {
  changeFilters('', 'all')
  pages.focus()
})
byId('reload-tab').addEventListener('click', () => {
  if (current.tabId != null) void chrome.tabs.reload(current.tabId).catch(() => {})
})

let sitesKey
function renderEnabledSites(enabledSites = []) {
  // Live events must not replace the button a keyboard user is focused on.
  const key = JSON.stringify([locale, enabledSites])
  if (sitesKey === key) return
  sitesKey = key
  byId('enabled-sites-count').textContent = pick(enabledSites.length + ' 个', '(' + enabledSites.length + ')')
  byId('enabled-sites-empty').hidden = enabledSites.length > 0
  const ul = byId('enabled-sites-list')
  ul.replaceChildren()
  for (const item of enabledSites) {
    const li = element('li', 'enabled-site-row')
    const info = element('div', 'enabled-site-info')
    const host = element('span', 'enabled-site-host', new URL(item.origin).host)
    host.title = item.origin
    info.append(host)
    if (item.trailEnabled) info.append(element('span', 'site-tag', t('轨迹')))
    if (item.recallEnabled) info.append(element('span', 'site-tag', pick('回溯', 'History')))
    const remove = element('button', 'square danger')
    remove.type = 'button'
    const label = pick('停用 ' + new URL(item.origin).host, 'Disable ' + new URL(item.origin).host)
    remove.title = label
    remove.setAttribute('aria-label', label)
    remove.append(icon('x'))
    remove.addEventListener('click', () => {
      confirmAction(
        t('停用站点采集？'),
        pick('将停止采集 ' + item.origin + ' 并清空所有标签页中该站的临时记录。已保存现场保留。',
          'Stop capturing ' + item.origin + ' and clear its temporary records in every tab. Saved snapshots stay available.'),
        t('停用采集'),
        { type: 'disable-origin', targetOrigin: item.origin }
      )
    })
    li.append(info, remove)
    ul.append(li)
  }
}

function render(state) {
  const changed = state.origin !== current.origin || state.tabId !== current.tabId
  const moved = current.page !== state.page
  const reset = changed || state.enabled !== current.enabled
  const recheck = reset || moved || state.paused !== current.paused
  if (analysisActive && (reset || state.paused !== current.paused || state.recallEnabled !== current.recallEnabled)) {
    closeAnalysis()
  }
  // The SDK can initialize or change apps/sessions without navigating.
  const newRum = lastRum && ['events', 'recallEvents'].some(key => {
    const latest = state[key]?.[0]
    return latest?.rum && latest.id !== current[key]?.[0]?.id && !matchesCurrentRum(latest.rum)
  })
  if (state.slowThresholdMs) slowThresholdMs = state.slowThresholdMs
  const switched = state.tabId != null && state.tabId !== current.tabId
  if (reset || (state.paused && !current.paused)) stopDebug(undefined, switched)
  const saved = switched && suspendedDebug.get(state.tabId)
  const resume = saved && state.enabled && !state.paused && state.origin === saved.origin
  if (!resume && (reset || state.paused)) suspendedDebug.delete(state.tabId)
  if (reset) {
    showSettings(false)
    liveView = newView(followPage)
    recallActive = false
    debugActive = !!(resume && saved.active)
  }
  if (reset || state.recallEnabled !== current.recallEnabled) {
    recallView = newView('')
    byId('recall-options').open = false
    byId('recall-pressure').hidden = true
    byId('recall-query-option').checked = byId('recall-trail-option').checked = false
    if (!reset) releaseCards(liveView)
    if (!snapshot && byId('history').hidden) {
      if (dialog.open && current.recallEnabled && !state.recallEnabled) dialog.close()
      list.replaceChildren()
      timeline.replaceChildren()
    }
  }
  current = state
  if (resume) beginDebug(saved)
  if (recheck) {
    rumRevision++
    clearTimeout(rumRetry)
    diagnostics.hidden = true
    if (reset || state.paused) diagnostics.open = false
    lastRum = undefined
    healthBox.hidden = !!state.paused
    healthPane?.render()
    byId('rum-result').replaceChildren()
    refreshConsoleRows()
    diagnosticText = ''
    void checkRum(true)
  } else if (newRum) void checkRum()
  byId('mode-tabs').hidden = !state.enabled
  byId('recall-tab').classList.toggle('enabled', !!state.recallEnabled)
  byId('site').textContent = state.origin ? new URL(state.origin).host : t('当前页面不可用')
  byId('site').title = state.origin || ''
  const warning = byId('storage-warning')
  warning.hidden = !state.enabled || !(state.storageWarning || state.writeFailed)
  byId('storage-warning-text').textContent = state.writeFailed ? t('临时记录写入失败，部分错误可能未记录。')
    : t('本次会话存储空间不足，已清理部分旧响应正文或记录。')
  const badge = byId('capture-status')
  badge.textContent = state.paused ? t('已暂停') : state.enabled ? t('采集中') : t('未采集')
  badge.classList.toggle('active', state.enabled && !state.paused)
  badge.classList.toggle('paused', state.enabled && !!state.paused)
  const trailBadge = byId('trail-badge')
  trailBadge.hidden = !state.enabled
  trailBadge.classList.toggle('active', !!state.trailEnabled)
  trailBadge.textContent = state.trailEnabled ? t('含轨迹') : t('无轨迹')
  trailBadge.title = state.trailEnabled ? t('点击关闭操作轨迹') : t('点击开启操作轨迹')
  trailBadge.setAttribute('aria-pressed', String(!!state.trailEnabled))
  byId('toggle-site').hidden = !state.origin || state.enabled
  byId('start-trail-option').hidden = byId('toggle-site').hidden
  byId('current-site-settings').hidden = !state.enabled
  if (reset) byId('start-trail').checked = false
  byId('enable-trail').checked = !!state.trailEnabled
  byId('slow-threshold').value = String(slowThresholdMs)
  renderEnabledSites(state.enabledSites)
  settingsToggle.hidden = byId('live').hidden
  const pause = byId('pause-capture')
  pause.hidden = !state.enabled
  const label = state.paused ? t('继续采集') : t('暂停采集')
  if (pause.title !== label) {
    pause.setAttribute('aria-label', label)
    pause.title = label
    pause.replaceChildren(icon(state.paused ? 'play' : 'pause'))
  }
  if (snapshot || !byId('history').hidden) return
  if (moved && !dialog.open) feedback('')
  if (reset) {
    if (dialog.open) dialog.close()
    if (consoleDialog.open) consoleDialog.close()
    feedback('')
    list.replaceChildren()
  }
  renderRecords()
  if (recallActive && recallView.restoreScroll && state.recallEvents) {
    delete recallView.restoreScroll
    window.scrollTo(0, recallView.scroll)
  }
}

async function refresh() {
  const version = ++readVersion
  try {
    const [tab] = await chrome.tabs.query({ active: true, currentWindow: true })
    const state = tab?.id == null ? {} : await message({ type: 'panel-state', tabId: tab.id, includeRecall: recallActive })
    if (version === readVersion) render({ tabId: tab?.id, events: [], enabledSites: [], ...state })
  } catch (error) {
    if (version !== readVersion) return
    render({ events: [], enabledSites: [] })
    feedback(error.message, true)
  }
}

function scheduleRefresh() {
  if (refreshTimer !== undefined) return
  refreshTimer = setTimeout(() => {
    refreshTimer = undefined
    void refresh()
  }, 60)
}

async function updateSite(payload, successMessage) {
  if (busy) return
  busy = true
  const { tabId, origin } = current
  const controls = document.querySelectorAll('#live :is(button, input, select), #recall-intro :is(button, input), #recall-controls :is(button, input)')
  for (const control of controls) control.disabled = true
  try {
    await message({ tabId, origin, ...payload })
    await refresh()
    if (tabId === current.tabId && origin === current.origin && !snapshot) {
      feedback(successMessage)
    }
  } catch (error) {
    byId('enable-trail').checked = !!current.trailEnabled
    if (tabId === current.tabId && origin === current.origin) feedback(error.message, true)
  } finally {
    busy = false
    for (const control of controls) control.disabled = false
    if (!snapshot && byId('history').hidden) renderRecords()
  }
}

byId('toggle-site').addEventListener('click', () => {
  const trailEnabled = byId('start-trail').checked
  void updateSite({ type: 'set-site', enabled: true, trailEnabled }, t('已开始采集。捕获页面加载阶段的异常时，请刷新一次。'))
})
byId('enable-trail').addEventListener('change', event => {
  const enabled = event.target.checked
  void updateSite({ type: 'set-trail', enabled }, enabled ? t('已开启本站操作轨迹。') : t('已停止记录新操作。'))
})
byId('trail-badge').addEventListener('click', () => {
  const enabled = !current.trailEnabled
  void updateSite({ type: 'set-trail', enabled }, enabled ? t('已开启本站操作轨迹。') : t('已停止记录新操作。'))
})
byId('pause-capture').addEventListener('click', () => {
  const paused = !current.paused
  void updateSite({ type: 'set-paused', paused }, paused ? t('已暂停当前标签页的采集。') : t('已继续采集。'))
})
byId('dismiss-warning').addEventListener('click', async () => {
  try {
    await message({ type: 'dismiss-storage-warning' })
    await refresh()
  } catch (error) {
    feedback(error.message, true)
  }
})
byId('slow-threshold').addEventListener('change', async event => {
  const thresholdMs = Number(event.target.value)
  try {
    await message({ type: 'set-slow-threshold', thresholdMs })
    await refresh()
    const secs = thresholdMs / 1000
    feedback(pick('慢请求阈值已设为 ' + secs + ' 秒。', 'Slow request threshold set to ' + secs + 's.'))
  } catch (error) {
    byId('slow-threshold').value = String(slowThresholdMs)
    feedback(error.message, true)
  }
})

function snapshotRequestLabel(item) {
  if (item.requestLabel) return item.requestLabel
  if (item.events?.length === 1 && item.events[0].recall) {
    return item.events[0].method + ' ' + new URL(item.events[0].url).pathname
  }
  return ''
}

function snapshotName(item) {
  return item.note || snapshotRequestLabel(item) || item.origin + (item.page || ' · ' + t('全部页面'))
}

function savedTime(item) {
  return new Date(item.createdAt).toLocaleString(locale, { hourCycle: 'h23' })
}

function expiryMeta(createdAt) {
  const remaining = createdAt + SNAPSHOT_RETENTION_MS - Date.now()
  const days = Math.ceil(remaining / (24 * 60 * 60 * 1000))
  if (days <= 1) return { text: pick('不足 1 天过期', 'Expires <1d'), urgent: true }
  return { text: pick('剩余 ' + days + ' 天', days + 'd left'), urgent: false }
}

function breakdownText(b) {
  if (!b) return ''
  const parts = []
  if (b.success) parts.push(pick('成功 ' + b.success, b.success + ' successful'))
  if (b.failure) parts.push(pick('失败 ' + b.failure, b.failure + ' failed'))
  if (b.error) parts.push(pick('异常 ' + b.error, b.error + (b.error === 1 ? ' error' : ' errors')))
  if (b.slow) parts.push(pick('慢请求 ' + b.slow, b.slow + ' slow'))
  if (b.cancelled) parts.push(pick('取消 ' + b.cancelled, b.cancelled + ' canceled'))
  return parts.join(' · ')
}

function renderHistoryToggle() {
  const live = !byId('live').hidden
  const label = live ? t('已保存') : t('返回实时')
  const toggle = byId('history-toggle')
  toggle.title = label
  toggle.setAttribute('aria-label', label)
  toggle.replaceChildren(icon(live ? 'bookmark' : 'arrow-left'), label)
}

function showView(view) {
  if (view !== 'live' && analysisActive) closeAnalysis()
  if (view !== 'live') cloud.clear()
  list.replaceChildren()
  timeline.replaceChildren()
  byId('history').hidden = view !== 'history'
  byId('live').hidden = view !== 'live'
  if (view === 'live') void checkRum(true)
  byId('snapshot').hidden = view !== 'snapshot'
  setDebugVisible(view === 'live' && debugActive)
  byId('records').hidden = view === 'history' || (view === 'live' && debugActive)
  byId('note-edit-form').hidden = true
  showSettings(false)
  settingsToggle.hidden = view !== 'live'
  renderHistoryToggle()
  feedback('')
  window.scrollTo(0, 0)
}

async function showHistory() {
  const version = ++historyVersion
  if (!byId('live').hidden) activeView().scroll = window.scrollY
  snapshot = null
  savedView = null
  showView('history')
  const items = byId('snapshots')
  const empty = byId('history-empty')
  items.replaceChildren()
  empty.hidden = true
  try {
    const { snapshots } = await message({ type: 'list-snapshots' })
    if (version !== historyVersion || byId('history').hidden) return
    empty.hidden = snapshots.length > 0
    for (const item of snapshots) {
      const row = element('li', 'saved-item')
      const open = element('button', 'open-snapshot')
      open.type = 'button'
      const headingRow = element('span', 'saved-heading')
      headingRow.append(element('strong', '', snapshotName(item)))
      if (item.recall) headingRow.append(element('span', 'site-tag', pick('回溯', 'History')))
      open.append(headingRow)
      if (item.note || snapshotRequestLabel(item)) {
        open.append(element('span', 'hint', item.origin + (item.page || ' · ' + t('全部页面'))))
      }
      const summaryParts = [savedTime(item), recordCount(item.count)]
      const stats = breakdownText(item.breakdown)
      if (stats) summaryParts.push(stats)
      open.append(element('span', 'hint', summaryParts.join(' · ')))
      const expiry = expiryMeta(item.createdAt)
      open.append(element('span', 'hint expiry' + (expiry.urgent ? ' urgent' : ''), expiry.text))
      open.addEventListener('click', () => void openSnapshot(item.id))
      const del = element('button', 'square danger delete-saved')
      del.type = 'button'
      del.title = t('删除现场')
      del.setAttribute('aria-label', t('删除现场'))
      del.append(icon('trash-2'))
      del.addEventListener('click', () => {
        confirmAction(t('删除已保存现场？'), pick('将从本机永久删除「' + snapshotName(item) + '」。',
          'Permanently delete “' + snapshotName(item) + '” from this device?'),
          t('删除'), { type: 'delete-snapshot', id: item.id })
      })
      row.append(open, del)
      items.append(row)
    }
  } catch (error) {
    if (version === historyVersion && !byId('history').hidden) feedback(error.message, true)
  }
}

function renderSnapshotInfo() {
  byId('snapshot-title').textContent = snapshotName(snapshot)
  const tag = byId('snapshot-tag')
  tag.hidden = !snapshot.recall
  tag.textContent = pick('回溯', 'History')
  byId('snapshot-source').textContent = (snapshot.note || snapshotRequestLabel(snapshot))
    ? snapshot.origin + (snapshot.page || ' · ' + t('全部页面')) : ''
  const expiry = expiryMeta(snapshot.createdAt)
  byId('snapshot-time').textContent = pick('保存于 ', 'Saved ') + savedTime(snapshot) + ' · ' + expiry.text
  byId('snapshot-env').textContent = snapshot.environment
}

async function openSnapshot(id, direct = false) {
  try {
    const response = await message({ type: 'get-snapshot', id })
    if (!direct && byId('history').hidden) return
    if (!byId('live').hidden) activeView().scroll = window.scrollY
    snapshot = response.snapshot
    byId('report-rum-option').hidden = !snapshot.events.some(event => event.rum)
    byId('report-rum').checked = false
    savedView = newView(snapshot.page || '')
    renderSnapshotInfo()
    showView('snapshot')
    renderRecords()
    byId('back-to-history').focus()
  } catch (error) {
    feedback(error.message, true)
  }
}

byId('history-toggle').addEventListener('click', () => {
  if (!byId('live').hidden) return void showHistory()
  snapshot = null
  savedView = null
  showView('live')
  renderRecords()
  window.scrollTo(0, activeView().scroll)
})
byId('back-to-history').addEventListener('click', () => {
  void showHistory()
  byId('history-toggle').focus()
})

byId('edit-snapshot-note').addEventListener('click', () => {
  if (!snapshot) return
  const form = byId('note-edit-form')
  const input = byId('note-edit-input')
  form.hidden = !form.hidden
  if (!form.hidden) {
    input.value = snapshot.note || ''
    input.focus()
    input.select()
  }
})
byId('cancel-note-edit').addEventListener('click', () => {
  byId('note-edit-form').hidden = true
  byId('edit-snapshot-note').focus()
})
byId('note-edit-form').addEventListener('submit', async event => {
  event.preventDefault()
  if (!snapshot) return
  const editing = snapshot
  const saveBtn = byId('save-note-edit')
  saveBtn.disabled = true
  try {
    const { note } = await message({ type: 'update-snapshot-note', id: editing.id, note: byId('note-edit-input').value })
    if (snapshot !== editing) return
    editing.note = note
    renderSnapshotInfo()
    byId('note-edit-form').hidden = true
    feedback(t('已更新备注。'))
  } catch (error) {
    if (snapshot === editing) feedback(error.message, true)
  } finally {
    saveBtn.disabled = false
  }
})

function currentReportEvents() {
  const state = activeState()
  const view = activeView()
  const page = pageScope()
  const matches = state.events.filter(event => (!page || event.page === page) &&
    filters[view.type](event) && matchesQuery(event, view.query))
  return (snapshot ? snapshot.recall : recallActive) ? matches.sort(byRequestStart) : matches
}

function snapshotMarkdown() {
  const events = currentReportEvents()
  const title = snapshotName(snapshot)
  const page = pageScope()
  const meta = [
    pick('来源：', 'Source: ') + snapshot.origin + (page || ' · ' + t('全部页面')),
    pick('保存于：', 'Saved: ') + savedTime(snapshot),
    pick('环境：', 'Environment: ') + snapshot.environment,
    pick('记录数：', 'Records: ') + recordCount(events.length)
  ]
  return { events, md: buildMarkdownReport(title, meta, events, byId('report-rum').checked), slug: safeFileSlug(title) }
}

byId('copy-report').addEventListener('click', async () => {
  if (!snapshot) return
  const { events, md } = snapshotMarkdown()
  if (!events.length) return
  try {
    await navigator.clipboard.writeText(md)
    feedback(pick('已复制报告（' + recordCount(events.length) + '）。', 'Copied report (' + recordCount(events.length) + ').'))
  } catch {
    feedback(t('无法访问剪贴板，请改用导出 Markdown。'), true)
  }
})
byId('export-snapshot').addEventListener('click', () => {
  if (!snapshot) return
  const { events, md, slug } = snapshotMarkdown()
  if (!events.length) return
  downloadMarkdown(slug + '.md', md)
  feedback(t('已导出 Markdown 报告。'))
})
byId('export-live').addEventListener('click', () => {
  const events = currentReportEvents()
  if (!events.length) return
  const page = pageScope()
  const scope = current.origin + (page || ' · ' + t('全部页面'))
  const hasStacks = events.some(event => event.stack)
  confirmAction(t('导出 Markdown'), scope + '\n' + pick(
    '导出当前筛选的 ' + recordCount(events.length) + '记录' + (hasStacks ? '，包含已有的错误栈' : '') + '。分享前请检查敏感信息。',
    'Export ' + recordCount(events.length) + ' matching the current filters' + (hasStacks ? ', including available stacks' : '') + '. Check for sensitive data before sharing.'),
    pick('导出', 'Export'), { type: 'export-live', events, page, recall: recallActive })
})

function exportLiveReport(origin, page, events, includeRum) {
  const host = new URL(origin).host
  const title = host + (page || ' · ' + t('全部页面'))
  const meta = [
    pick('来源：', 'Source: ') + origin + (page || ' · ' + t('全部页面')),
    pick('导出于：', 'Exported: ') + new Date().toLocaleString(locale, { hourCycle: 'h23' }),
    pick('记录数：', 'Records: ') + recordCount(events.length)
  ]
  downloadMarkdown(safeFileSlug(host + (page || '')) + '.md', buildMarkdownReport(title, meta, events, includeRum))
  feedback(pick('已导出 ' + recordCount(events.length) + ' 为 Markdown。', 'Exported ' + recordCount(events.length) + ' as Markdown.'))
}

function confirmAction(title, detail, submit, payload) {
  const saving = payload.type === 'save-snapshot'
  const exporting = payload.type === 'export-live'
  const disabling = payload.type === 'disable-origin' ? payload.targetOrigin :
    payload.type === 'set-site' && !payload.enabled ? current.origin : null
  if (disabling && Object.keys(guanceTargets).some(key => key.startsWith(disabling + '/'))) {
    detail += pick('\n同时清除该站点的控制台跳转设置。', '\nThis also clears console link settings for this site.')
  }
  const note = byId('snapshot-note')
  const button = byId('confirm-action')
  byId('action-heading').textContent = title
  byId('action-scope').textContent = detail
  byId('action-error').textContent = ''
  byId('note-row').hidden = !saving
  const include = byId('include-responses')
  include.checked = false
  const rumCount = payload.events?.filter(event => event.rum).length ?? 0
  byId('include-rum').checked = false
  byId('rum-option').hidden = !rumCount
  byId('rum-count').textContent = pick('（' + rumCount + ' 条）', ' (' + rumCount + ')')
  const queryCount = payload.recall ? (payload.events?.filter(event => event.query).length ?? 0) : 0
  const reqBodyCount = payload.recall ? (payload.events?.filter(event => event.requestBody).length ?? 0) : 0
  byId('query-option').hidden = !queryCount
  byId('query-count').textContent = pick('（' + queryCount + ' 条）', ' (' + queryCount + ')')
  byId('request-body-option').hidden = !reqBodyCount
  byId('request-body-count').textContent = pick('（' + reqBodyCount + ' 条）', ' (' + reqBodyCount + ')')
  byId('include-query').checked = byId('include-request-body').checked = false
  const responses = payload.events?.filter(event => event.responseBody).length ?? 0
  byId('response-option').hidden = !responses
  byId('response-choice').textContent = exporting ? pick('附带响应正文', 'Include response bodies') : t('同时保存响应正文')
  byId('response-count').textContent = pick('（' + responses + ' 条）', ' (' + responses + ')')
  const trailCount = payload.events?.filter(event => event.trail?.length).length ?? 0
  byId('include-trail').checked = false
  byId('save-trail-option').hidden = !trailCount
  byId('trail-choice').textContent = exporting ? pick('附带操作轨迹', 'Include recent actions') : t('同时保存操作轨迹')
  byId('trail-count').textContent = pick('（' + trailCount + ' 条记录）', ' (' + recordCount(trailCount) + ')')
  note.value = ''
  note.placeholder = payload.notePlaceholder || t('例如，订单保存失败')
  note.autofocus = saving
  byId('cancel-action').autofocus = !saving
  button.textContent = submit
  button.className = saving || exporting ? 'primary' : 'danger'
  const { tabId, origin } = current
  byId('action-form').onsubmit = async event => {
    event.preventDefault()
    button.disabled = true
    try {
      if (payload.recall) {
        payload.includeQuery = byId('include-query').checked
        payload.includeRequestBody = byId('include-request-body').checked
      }
      if (exporting) {
        const includeTrail = byId('include-trail').checked
        const events = payload.events.map(({ responseBody, requestBody, query, trail, ...record }) => {
          if (payload.includeQuery) record.query = query
          if (payload.includeRequestBody) record.requestBody = requestBody
          if (include.checked) record.responseBody = responseBody
          if (includeTrail) record.trail = trail
          return record
        })
        exportLiveReport(origin, payload.page, events, byId('include-rum').checked)
        dialog.close()
        return
      }
      if (saving) {
        payload.note = note.value.trim()
        payload.includeResponses = include.checked
        payload.includeTrail = byId('include-trail').checked
        payload.includeRum = byId('include-rum').checked
      }
      if (payload.type === 'delete-snapshot') {
        await message(payload)
        dialog.close()
        await showHistory()
        byId('history-toggle').focus()
        feedback(t('已删除现场。'))
      } else if (payload.type === 'disable-origin') {
        await message(payload)
        dialog.close()
        await refresh()
        feedback(pick('已停用 ' + new URL(payload.targetOrigin).host + ' 的采集。',
          'Capture disabled for ' + new URL(payload.targetOrigin).host + '.'))
      } else {
        const result = await message({ tabId, origin, ...payload })
        dialog.close()
        await refresh()
        if (current.tabId === tabId && current.origin === origin) {
          if (saving) {
            feedback(
              pick('已保存 ' + payload.events.length + ' 条。', 'Saved ' + recordCount(payload.events.length) + '.'),
              false,
              result.id ? { label: t('立即查看'), onClick: () => void openSnapshot(result.id, true) } : null
            )
          } else if (payload.type === 'set-recall') feedback(t('已关闭本站请求回溯。'))
          else if (payload.type === 'clear-events' || payload.type === 'clear-recall') {
            if (payload.type === 'clear-recall') byId('recall-pressure').hidden = true
            feedback(pick('已清空 ' + result.count + ' 条记录。', 'Cleared ' + recordCount(result.count) + '.'))
          } else feedback(pick('已' + submit + '。', 'Capture disabled for this site.'))
        }
      }
    } catch (error) {
      byId('action-error').textContent = error.message
    } finally {
      button.disabled = false
    }
  }
  dialog.showModal()
}

function saveRecall(events) {
  if (!events.length) return
  const page = pageScope()
  const total = recordCount(events.length)
  const scope = current.origin + (page || ' · ' + t('全部页面'))
  const notePlaceholder = events.length === 1 ? events[0].method + ' ' + new URL(events[0].url).pathname : ''
  confirmAction(t('保存现场'), scope + '\n' + pick('将保存 ' + total + '请求。', 'Saving ' + total + '. ') +
    t('仅保存在本机，7 天后自动删除。'), pick('保存 ', 'Save ') + total, { type: 'save-snapshot', page, events, recall: true, notePlaceholder })
}

function confirmRecords(saving) {
  const page = pageScope()
  if (recallActive) {
    if (saving) return saveRecall(currentReportEvents())
    const count = (current.recallEvents ?? []).filter(event => !page || page === event.page).length
    if (!count) return
    const scope = current.origin + (page || ' · ' + t('全部页面'))
    const extra = recallView.anchor
      ? pick('（含 60 秒窗口之外的记录）', ' (including records outside the 60s window)')
      : ''
    confirmAction(t('清空请求回溯？'), scope + '\n' + pick(
      '清空本标签页所选页面范围内的全部 ' + count + ' 条请求' + extra + '，包括筛选隐藏的记录。现场记录和已保存现场不受影响。',
      'Clear all ' + recordCount(count) + ' in this page range' + extra + ', including hidden results. Records and saved snapshots are kept.'),
    pick('清空 ', 'Clear ') + recordCount(count), { type: 'clear-recall', page, openedAt: Date.now() })
    return
  }
  // A new panel-state replaces the event array. Pin this selection until the
  // dialog closes, even if a busy page pushes older events out of the buffer.
  const events = current.events.filter(event => !page || event.page === page)
  if (!events.length) return
  const hidden = events.length - events.filter(e => filters[liveView.type](e) && matchesQuery(e, liveView.query)).length
  const scope = page ? pick('页面 ', 'Page ') + page : pick('本标签页的本站全部页面', 'All pages on this site in this tab')
  const total = recordCount(events.length)
  const counts = [
    [t('失败'), e => failed(e) && !slow(e)], [t('失败且慢'), e => failed(e) && slow(e)],
    [t('异常'), filters.error], [t('慢请求'), e => slow(e) && !failed(e)], [pick('取消', 'Canceled'), cancelled]
  ].map(([label, test]) => {
    const count = events.filter(test).length
    return count ? label + ' ' + count : ''
  }).filter(Boolean)
  const detail = scope + '\n' + pick(
    '共 ' + total + '（' + counts.join('、') + '）' + (hidden ? '，含筛选隐藏的 ' + hidden + ' 条' : '') + '。',
    total + ' (' + counts.join(', ') + ').' + (hidden ? ' Hidden by filters: ' + hidden + '.' : '')) + '\n' +
    (saving ? t('仅保存在本机，7 天后自动删除。') : t('后续新增的记录和已保存现场不受影响。'))
  if (saving) {
    confirmAction(t('保存现场'), detail, pick('保存 ', 'Save ') + total, { type: 'save-snapshot', page, events })
  } else {
    confirmAction(t('清空记录？'), detail, pick('清空 ', 'Clear ') + total, {
      type: 'clear-events', page, eventIds: events.map(event => event.id), openedAt: Date.now()
    })
  }
}

dialog.addEventListener('close', () => {
  if (dialog.open) return
  byId('action-form').onsubmit = null
  byId('snapshot-note').value = ''
})
// On older Chromium, a click on the dialog padding also targets the dialog.
for (const modal of [dialog, consoleDialog]) {
  if ('closedBy' in modal) continue
  const outside = event => {
    const box = modal.getBoundingClientRect()
    return event.clientX < box.left || event.clientX > box.right ||
      event.clientY < box.top || event.clientY > box.bottom
  }
  let pressedOutside = false
  modal.addEventListener('pointerdown', event => { pressedOutside = outside(event) })
  modal.addEventListener('pointerup', event => {
    if (pressedOutside && outside(event)) modal.close()
  })
}
byId('cancel-action').addEventListener('click', () => dialog.close())
byId('save-snapshot').addEventListener('click', () => confirmRecords(true))
byId('clear-events').addEventListener('click', () => confirmRecords(false))
byId('disable-site').addEventListener('click', () => {
  confirmAction(t('停用本站采集？'), t('将停止采集本站及其跨域接口，并清空所有标签页中的本站临时记录。已保存的现场可继续查看。'),
    t('停用采集'), { type: 'set-site', enabled: false })
})
byId('delete-snapshot').addEventListener('click', () => {
  confirmAction(t('删除已保存现场？'), pick('将从本机永久删除「' + snapshotName(snapshot) + '」。',
    'Permanently delete “' + snapshotName(snapshot) + '” from this device?'),
    t('删除'), { type: 'delete-snapshot', id: snapshot.id })
})

// Keep filters and expanded details when changing language, including when a
// second browser window changes the preference while a snapshot is open.
function relabelCards(view, state) {
  for (const event of state.events) {
    const old = view.cards.get(event.id)
    if (!old) continue
    const card = eventCard(event, old.querySelector('.record').open, view === savedView)
    for (const detail of old.querySelectorAll('.event-body details')) {
      const next = card.querySelector('.' + detail.className)
      if (next) next.open = detail.open
    }
    old.replaceWith(card)
    view.cards.set(event.id, card)
  }
}

function changeLanguage(preference) {
  if (!setLanguage(preference)) return
  analysisPane?.relabel()
  renderDebugEvents(true)
  if (lastRum) renderRum(lastRum)
  feedback('')
  renderHistoryToggle()
  relabelCards(liveView, current)
  relabelCards(recallView, { events: current.recallEvents ?? [] })
  render(current)
  if (snapshot) {
    relabelCards(savedView, snapshot)
    renderSnapshotInfo()
    renderRecords()
  } else if (!byId('history').hidden) void showHistory()
}

async function loadLanguage() {
  const { language } = await chrome.storage.local.get({ language: 'auto' }).catch(() => ({}))
  changeLanguage(language)
}

languageSelect.addEventListener('change', async () => {
  try {
    await chrome.storage.local.set({ language: languageSelect.value })
  } catch {
    await loadLanguage()
    feedback(pick('无法保存语言设置，请重试。', 'Could not save the language. Try again.'), true)
  }
})
window.addEventListener('languagechange', () => {
  if (languageSelect.value !== 'auto') return
  if (dialog.open) dialog.addEventListener('close', loadLanguage, { once: true })
  else changeLanguage('auto')
})

try {
  guanceTargets = (await chrome.storage.local.get({ guanceTargets: {} }).catch(() => ({}))).guanceTargets ?? {}
  await loadLanguage()
} catch (error) {
  console.error('Could not initialize the side panel', error)
  feedback(pick('侧栏加载失败。', 'Could not load the side panel.'), true, {
    label: pick('重新加载', 'Reload'), onClick: () => location.reload()
  })
} finally {
  document.body.hidden = false
}
chrome.tabs.onActivated.addListener(() => { void refresh() })
function forgetDebug(tabId) {
  suspendedDebug.delete(tabId)
  if (debugging?.tabId === tabId) stopDebug()
}
chrome.tabs.onRemoved.addListener(forgetDebug)
chrome.tabs.onDetached.addListener(forgetDebug)
chrome.tabs.onReplaced.addListener((_added, removed) => forgetDebug(removed))
chrome.tabs.onUpdated.addListener((tabId, change) => {
  const saved = suspendedDebug.get(tabId)
  if (saved && (change.discarded || (change.url && new URL(change.url).origin !== saved.origin))) forgetDebug(tabId)
  if (tabId === current.tabId && (change.url || change.status)) scheduleRefresh()
  if (analysisActive && tabId === current.tabId) {
    if (change.discarded || (change.url && new URL(change.url).origin !== current.origin)) closeAnalysis()
    else if (change.url || change.status === 'loading') {
      if (!analysisPane?.documentId) closeAnalysis()
      else analysisPane.notify()
    }
  }
  if (tabId === current.tabId && change.status === 'complete') {
    const pane = analysisPane
    if (current.paused && pane) void pane.pausedDocumentId().then(id => verifyAnalysisDocument(pane, id))
    else void checkRum(true)
  }
})
chrome.runtime.onMessage.addListener(message => {
  if (message?.type === 'storage-warning') scheduleRefresh()
  if (message?.type === 'recall-full' && message.origin === current.origin && message.tabId === current.tabId) {
    byId('recall-pressure').hidden = false
  }
})
chrome.storage.onChanged.addListener((changes, area) => {
  if (analysisPane && area === 'session') {
    const trail = changes.actionTrails
    const last = data => data?.[current.tabId]?.steps?.at(-1)?.timestamp
    if (changes['tab:' + current.tabId] || (trail && last(trail.oldValue) !== last(trail.newValue)) ||
        Object.keys(changes).some(key => key.startsWith('recall:' + current.tabId + ':'))) analysisPane.notify()
  }
  if (area === 'local' && changes.sites) {
    for (const [tabId, session] of suspendedDebug) {
      if (!changes.sites.newValue?.[session.origin]) forgetDebug(tabId)
    }
  }
  if (area === 'session' && changes.controls) {
    for (const [tabId, session] of suspendedDebug) {
      if (changes.controls.newValue?.[tabId]?.[session.origin]?.paused) forgetDebug(tabId)
    }
  }
  if (area === 'local' && changes.guanceTargets) {
    guanceTargets = changes.guanceTargets.newValue ?? {}
    refreshConsoleRows()
    if (Object.keys(changes).length === 1) return
  }
  if (area === 'local' && changes.language) {
    if (dialog.open) dialog.addEventListener('close', loadLanguage, { once: true })
    else changeLanguage(changes.language.newValue)
    if (Object.keys(changes).length === 1) return
  }
  if (area === 'session' && Object.keys(changes).every(key =>
    key === 'actionTrails' || key === 'pendingRequests' ||
    (key.startsWith('recall:') && (!recallActive || !key.startsWith('recall:' + current.tabId + ':'))))) return
  if (area === 'session' || area === 'local') scheduleRefresh()
})
void refresh()
