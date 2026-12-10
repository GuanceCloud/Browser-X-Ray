import { SLOW_REQUEST_MS } from './network.js'
import { redactText } from './responses.js'
import { applyLanguage, locale, pick, t } from './i18n.js'

const byId = id => document.getElementById(id)
const settingsToggle = byId('settings-toggle')
const settings = byId('site-settings')
const pages = byId('page-filter')
const types = byId('type-filter')
const list = byId('events')
const dialog = byId('action-dialog')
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
const followPage = '@current'
const filters = {
  all: () => true,
  failure: failed,
  error: event => event.kind === 'error',
  slow,
  cancelled
}

function newView(page) {
  return { page, type: 'all', cards: new Map(), scroll: 0 }
}

let current = { events: [] }
let snapshot = null
let liveView = newView(followPage)
let savedView
let busy = false
let readVersion = 0
let historyVersion = 0
let refreshTimer
let feedbackTimer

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

function feedback(message, problem = false) {
  const node = byId('feedback')
  clearTimeout(feedbackTimer)
  node.classList.toggle('problem', problem)
  node.textContent = message
  if (message) feedbackTimer = setTimeout(() => { node.textContent = '' }, problem || message.length > 20 ? 6000 : 2600)
}

function showSettings(open) {
  settings.hidden = !open
  settingsToggle.setAttribute('aria-expanded', String(open))
}

settingsToggle.addEventListener('click', () => showSettings(settings.hidden))
document.addEventListener('keydown', event => {
  if (event.key === 'Escape' && !settings.hidden && !dialog.open) {
    showSettings(false)
    settingsToggle.focus()
  }
})

async function message(payload) {
  const response = await chrome.runtime.sendMessage(payload)
  if (!response?.ok) throw new Error(t(response?.error || '无法读取扩展数据。'))
  return response
}

function copyButton(value, label, withSteps = false) {
  const summary = typeof value === 'function'
  const copy = element('button', withSteps ? 'copy-trail' : summary ? 'copy-incident' : 'copy square')
  copy.type = 'button'
  copy.title = pick('复制' + label, 'Copy ' + label.trim())
  copy.append(icon('copy'))
  if (summary) {
    copy.append(withSteps ? t('连同步骤复制') : t('复制现场'))
    copy.title = withSteps ? t('复制现场摘要及操作轨迹') : t('仅复制摘要，不含操作轨迹、响应正文和错误栈')
  } else copy.setAttribute('aria-label', copy.title)
  copy.addEventListener('click', async () => {
    const text = summary ? value() : value.textContent
    try {
      await navigator.clipboard.writeText(text)
      if (!copy.isConnected) return
      copy.firstElementChild.replaceWith(icon('check'))
      setTimeout(() => copy.firstElementChild.replaceWith(icon('copy')), 1600)
      feedback(pick('已复制' + label, 'Copied ' + label.trim() + '.'))
    } catch {
      if (!copy.isConnected) return
      if (summary) {
        const field = element('textarea', 'manual-copy')
        field.readOnly = true
        field.setAttribute('aria-label', t('现场摘要'))
        field.value = text
        copy.closest('.event-body').append(field)
        field.addEventListener('blur', () => field.remove(), { once: true })
        field.focus()
        field.select()
      } else window.getSelection().selectAllChildren(value)
      feedback(pick('已选中' + label + '，请手动复制。', 'Selection ready. Copy it manually.'))
    }
  })
  return copy
}

function traceDetails(event) {
  const box = element('div', 'trace')
  const label = element('strong', 'trace-line', 'Trace ID')
  const value = element('code', '', event.traceId)
  if (event.traceSource) {
    const source = event.traceSource.replace(/^(请求头|响应头|异常对象)/, t)
    label.title = value.title = pick('来源：', 'Source: ') + source
    label.append(element('span', 'trace-source', source))
  }
  box.append(label, value, copyButton(value, ' Trace ID'))
  return box
}

function disclosure(name, label) {
  const details = element('details', name)
  const summary = element('summary')
  summary.append(icon('chevron-right'), label)
  details.append(summary)
  return details
}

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
  const details = disclosure('response', t('响应正文'))
  if (!event.responseBody) {
    const reason = t(event.responseReason || (snapshot ? '保存现场时未附带响应正文。' : '当前请求没有可读取的响应正文。'))
    details.append(element('p', 'hint', reason))
    return details
  }
  const preview = element('div', 'body-preview')
  // Captured data may contain literal text identical to a redaction marker.
  const body = element('pre', '', event.responseBody)
  if (event.responseBody.startsWith('{\n') || event.responseBody.startsWith('[\n')) {
    details.addEventListener('toggle', () => highlightJSON(body), { once: true })
  }
  preview.append(body, copyButton(body, t('响应正文')))
  details.append(preview)
  return details
}

function cancelled(event) {
  return event.networkError === 'net::ERR_ABORTED'
}

function failed(event) {
  return event.kind === 'request' && !cancelled(event) && (event.status >= 400 || !!event.networkError)
}

function slow(event) {
  return !cancelled(event) && event.durationMs >= SLOW_REQUEST_MS
}

function relatedEvents(event) {
  if (!event.traceId) return []
  const page = pageScope()
  return (snapshot || current).events.filter(other =>
    (!page || other.page === page) && other.kind !== event.kind && other.traceId === event.traceId)
}

function incidentText(event) {
  const related = relatedEvents(event)
  // Only add a counterpart when there is a single match. Never infer a
  // cause from timestamps or copy the card DOM (which can contain a body).
  const match = related.length === 1 ? related[0] : null
  const request = event.kind === 'request' ? event : match
  const error = event.kind === 'error' ? event : match
  const lines = [pick('页面：', 'Page: ') + (snapshot || current).origin + event.page,
    pick('时间：', 'Time: ') + new Date(event.timestamp).toLocaleString(locale, { hourCycle: 'h23' })]
  if (match && match.page !== event.page) lines.push(pick('关联页面：', 'Related page: ') + match.page)
  if (request) {
    const url = new URL(request.url)
    lines.push(pick('请求：', 'Request: ') + request.method + ' ' + url.origin + url.pathname,
      pick('状态：', 'Status: ') + (request.networkError || request.status || t('未知')))
    if (Number.isFinite(request.durationMs)) lines.push(pick('耗时：', 'Duration: ') + request.durationMs + ' ms')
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
  tab: ['切换至', 'Switched to', 'layers'], failure: ['', '', 'alert']
}

function stepText(step) {
  if (step.action === 'failure') return step.label
  const [zh, en] = stepTypes[step.action]
  if (step.action === 'page') return pick(zh, en) + ' ' + step.label
  const name = step.label.replace(/^(按钮|选项|下拉框|链接|输入框|选项卡)(?= #\d+$)/, t)
  return pick(zh + '「' + name + '」', en + ' “' + name + '”')
}

function trailDetails(event) {
  const details = disclosure('trail', t('操作轨迹'))
  details.firstElementChild.append(element('span', 'step-count', pick(event.trail.length + ' 步', '(' + event.trail.length + ')')))
  const end = event.kind === 'error' ? t('前端异常') : event.networkError ? t('网络错误') : t('请求失败') + ' · ' + event.status
  const rows = [...event.trail, { action: 'failure', timestamp: event.timestamp, label: end }]
  const steps = element('ol', 'steps')
  const copy = copyButton(() => {
    const lines = rows.map(step => clock.format(step.timestamp) + '  ' + stepText(step))
    return [incidentText(event), '', t('操作轨迹'), ...lines].join('\n')
  }, t('现场摘要和操作轨迹'), true)
  details.append(copy, steps)
  // Don't build up to 2,000 hidden timeline rows when opening a busy tab.
  details.addEventListener('toggle', () => {
    for (const step of rows) {
      const row = element('li', 'step ' + step.action)
      const time = element('time', '', clock.format(step.timestamp))
      time.dateTime = new Date(step.timestamp).toISOString()
      const marker = element('span', 'step-marker')
      marker.append(icon(stepTypes[step.action][2]))
      row.append(time, marker, element('span', '', stepText(step)))
      steps.append(row)
    }
  }, { once: true })
  return details
}

function locateEvent(target) {
  const view = snapshot ? savedView : liveView
  if (!filters[view.type](target)) {
    changeFilters(view.page, 'all')
    feedback(t('已切换到「全部」，显示关联记录。'))
  }
  const card = view.cards.get(target.id)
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

function eventCard(event, expanded) {
  const card = element('li', 'event')
  card.dataset.id = event.id
  const record = element('details', 'record')
  record.open = expanded
  const meta = element('summary', 'event-meta')
  const body = element('div', 'event-body')
  record.append(meta, body)
  card.append(record)
  const date = new Date(event.timestamp)
  const time = element('time', '', clock.format(date))
  time.dateTime = date.toISOString()
  time.title = date.toLocaleString(locale)

  if (event.kind === 'request') {
    const url = new URL(event.url)
    const slowOnly = slow(event) && !failed(event)
    const badge = element('span', 'event-type')
    if (slowOnly) {
      badge.classList.add('slow')
      badge.append(icon('clock-3'), t('慢请求'))
    } else if (cancelled(event)) {
      badge.classList.add('cancelled')
      record.classList.add('cancelled')
      badge.textContent = pick('取消', 'Canceled')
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
    meta.append(badge, element('span', 'method', event.method), endpoint)
    if (slowOnly) {
      const elapsed = element('span', 'elapsed', (event.durationMs / 1000).toFixed(1) + ' s')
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
      duration.append(event.durationMs + ' ms')
      sub.append(duration)
    }
    if (slowOnly) {
      sub.append(element('span', 'http-status', 'HTTP ' + event.status), time)
    } else meta.append(time)
    body.append(sub)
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
      details.append(element('pre', '', event.stack))
      body.append(details)
    } else {
      body.append(element('p', 'hint no-trace', t('浏览器未提供错误栈')))
    }
  }
  meta.append(icon('chevron-down'))
  if (event.traceId) body.append(traceDetails(event))
  if (event.trail?.length) body.append(trailDetails(event))
  if (failed(event) && !event.networkError) body.append(responseDetails(event))
  const actions = element('div', 'incident-actions')
  actions.append(element('span', 'related'), copyButton(() => incidentText(event), t('现场摘要')))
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
      const card = cards.get(event.id) ?? eventCard(event,
        event === firstFailure || event === firstError || event === firstCancelled)
      cards.set(event.id, card)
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

function pageScope() {
  const page = (snapshot ? savedView : liveView).page
  return page === followPage ? current.page : page || null
}

function renderRecords() {
  const state = snapshot || current
  const view = snapshot ? savedView : liveView
  const canRead = !!snapshot || state.enabled
  const paths = new Set(state.page ? [state.page] : [])
  const retained = new Map()
  for (const event of state.events) {
    paths.add(event.page)
    retained.set(event.id, event)
  }
  for (const [id, card] of view.cards) {
    if (!retained.has(id) || (!retained.get(id).responseBody && card.querySelector('.body-preview'))) {
      card.remove()
      view.cards.delete(id)
    }
  }
  if (view.page && view.page !== followPage) paths.add(view.page)
  const options = []
  if (!snapshot) options.push(new Option(t('跟随当前页') + ' · ' + (state.page || '—'), followPage))
  options.push(new Option(t('全部页面'), ''))
  for (const path of paths) options.push(new Option(path, path))
  // Do not rebuild the native picker while its options are unchanged.
  if (options.length !== pages.length || options.some((o, i) => o.text !== pages.options[i].text)) {
    pages.replaceChildren(...options)
  }
  pages.value = view.page
  pages.title = pages.selectedOptions[0].text
  const page = pageScope()
  const scoped = state.events.filter(event => !page || event.page === page)
  const visible = scoped.filter(filters[view.type])
  for (const input of types.querySelectorAll('input')) {
    input.checked = input.value === view.type
    const number = scoped.filter(filters[input.value]).length
    const count = input.nextElementSibling
    if (count.textContent !== String(number)) count.textContent = number
  }
  byId('records-heading').hidden = !canRead
  byId('filters').hidden = !canRead
  byId('record-actions').hidden = !!snapshot || !state.enabled
  byId('clear-events').disabled = byId('save-snapshot').disabled = busy || scoped.length === 0
  byId('count').textContent = recordCount(visible.length)
  const empty = byId('empty-text')
  byId('empty').hidden = visible.length > 0
  byId('show-all').hidden = !canRead || scoped.length > 0 || !state.events.length
  if (!state.origin) empty.textContent = t('请打开 HTTP 或 HTTPS 网页。')
  else if (!canRead) empty.textContent = t('启用后自动记录本站的失败请求、慢请求和页面异常，包括跨域接口请求。')
  else if (scoped.length) empty.textContent = pick(
    '该类型暂无记录。所选页面共 ' + scoped.length + ' 条。' + (snapshot ? '' : '保存和清空包含全部类型。'),
    'No matches in ' + recordCount(scoped.length) + '.' + (snapshot ? '' : ' Save and clear apply to all types.'))
  else if (state.events.length) empty.textContent = pick('该页面暂无记录，其他页面有 ' + state.events.length + ' 条。',
    'No records for this page. Other pages have ' + recordCount(state.events.length) + '.')
  else if (state.paused) empty.textContent = t('采集已暂停。继续采集后可记录新事件。')
  else empty.textContent = t('请重现刚才的操作。如果异常发生在页面加载时，请刷新一次。')
  renderEvents(visible, view)
}

function changeFilters(page, type) {
  const view = snapshot ? savedView : liveView
  view.page = page
  view.type = type
  renderRecords()
  feedback('')
}

pages.addEventListener('change', () => changeFilters(pages.value, types.querySelector(':checked').value))
types.addEventListener('change', event => changeFilters(pages.value, event.target.value))
byId('show-all').addEventListener('click', () => {
  changeFilters('', 'all')
  pages.focus()
})

function render(state) {
  const changed = state.origin !== current.origin || state.tabId !== current.tabId
  const moved = current.page !== state.page
  const reset = changed || state.enabled !== current.enabled
  if (reset) {
    showSettings(false)
    liveView = newView(followPage)
  }
  current = state
  byId('site').textContent = state.origin ? new URL(state.origin).host : t('当前页面不可用')
  byId('site').title = state.origin || ''
  const warning = byId('storage-warning')
  warning.hidden = !state.enabled || !(state.storageWarning || state.writeFailed)
  warning.textContent = state.writeFailed ? t('临时记录写入失败，部分错误可能未记录。')
    : t('本次会话存储空间不足，已清理部分旧响应正文或记录。')
  const badge = byId('capture-status')
  badge.textContent = state.paused ? t('已暂停') : state.enabled ? t('采集中') : t('未采集')
  badge.classList.toggle('active', state.enabled && !state.paused)
  byId('toggle-site').hidden = !state.origin || state.enabled
  byId('start-trail-option').hidden = byId('toggle-site').hidden
  if (reset) byId('start-trail').checked = false
  byId('enable-trail').checked = !!state.trailEnabled
  settingsToggle.hidden = !state.enabled || byId('live').hidden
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
    feedback('')
    list.replaceChildren()
  }
  renderRecords()
}

async function refresh() {
  const version = ++readVersion
  try {
    const [tab] = await chrome.tabs.query({ active: true, currentWindow: true })
    const state = tab?.id == null ? {} : await message({ type: 'panel-state', tabId: tab.id })
    if (version === readVersion) render({ tabId: tab?.id, events: [], ...state })
  } catch (error) {
    if (version !== readVersion) return
    render({ events: [] })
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
  const controls = byId('live').querySelectorAll('button, input')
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
byId('pause-capture').addEventListener('click', () => {
  const paused = !current.paused
  void updateSite({ type: 'set-paused', paused }, paused ? t('已暂停当前标签页的采集。') : t('已继续采集。'))
})

function snapshotName(item) {
  return item.note || item.origin + (item.page || ' · ' + t('全部页面'))
}

function savedTime(item) {
  return new Date(item.createdAt).toLocaleString(locale, { hourCycle: 'h23' })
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
  list.replaceChildren()
  byId('history').hidden = view !== 'history'
  byId('live').hidden = view !== 'live'
  byId('snapshot').hidden = view !== 'snapshot'
  byId('records').hidden = view === 'history'
  showSettings(false)
  settingsToggle.hidden = view !== 'live' || !current.enabled
  renderHistoryToggle()
  feedback('')
  window.scrollTo(0, 0)
}

async function showHistory() {
  const version = ++historyVersion
  if (!byId('live').hidden) liveView.scroll = window.scrollY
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
      open.append(element('strong', '', snapshotName(item)))
      if (item.note) open.append(element('span', 'hint', item.origin + (item.page || ' · ' + t('全部页面'))))
      open.append(element('span', 'hint', savedTime(item) + ' · ' + recordCount(item.count)))
      open.addEventListener('click', () => void openSnapshot(item.id))
      row.append(open)
      items.append(row)
    }
  } catch (error) {
    if (version === historyVersion && !byId('history').hidden) feedback(error.message, true)
  }
}

function renderSnapshotInfo() {
  byId('snapshot-title').textContent = snapshotName(snapshot)
  byId('snapshot-source').textContent = snapshot.note ? snapshot.origin + (snapshot.page || ' · ' + t('全部页面')) : ''
  byId('snapshot-time').textContent = pick('保存于 ', 'Saved ') + savedTime(snapshot)
  byId('snapshot-env').textContent = snapshot.environment
}

async function openSnapshot(id) {
  try {
    const response = await message({ type: 'get-snapshot', id })
    if (byId('history').hidden) return
    snapshot = response.snapshot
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
  window.scrollTo(0, liveView.scroll)
})
byId('back-to-history').addEventListener('click', () => {
  void showHistory()
  byId('history-toggle').focus()
})

function confirmAction(title, detail, submit, payload) {
  const saving = payload.type === 'save-snapshot'
  const note = byId('snapshot-note')
  const button = byId('confirm-action')
  byId('action-heading').textContent = title
  byId('action-scope').textContent = detail
  byId('action-error').textContent = ''
  byId('note-row').hidden = !saving
  const include = byId('include-responses')
  include.checked = false
  const responses = saving ? payload.events.filter(event => event.responseBody).length : 0
  byId('response-option').hidden = !responses
  byId('response-count').textContent = pick('（' + responses + ' 条）', ' (' + responses + ')')
  const trailCount = saving ? payload.events.filter(event => event.trail?.length).length : 0
  byId('include-trail').checked = false
  byId('save-trail-option').hidden = !trailCount
  byId('trail-count').textContent = pick('（' + trailCount + ' 条记录）', ' (' + recordCount(trailCount) + ')')
  note.value = ''
  note.autofocus = saving
  byId('cancel-action').autofocus = !saving
  button.textContent = submit
  button.className = saving ? 'primary' : 'danger'
  const { tabId, origin } = current
  byId('action-form').onsubmit = async event => {
    event.preventDefault()
    button.disabled = true
    try {
      if (saving) {
        payload.note = note.value.trim()
        payload.includeResponses = include.checked
        payload.includeTrail = byId('include-trail').checked
      }
      if (payload.type === 'delete-snapshot') {
        await message(payload)
        dialog.close()
        await showHistory()
        byId('history-toggle').focus()
        feedback(t('已删除现场。'))
      } else {
        const result = await message({ tabId, origin, ...payload })
        dialog.close()
        await refresh()
        if (current.tabId === tabId && current.origin === origin) {
          if (saving) feedback(pick('已保存 ' + payload.events.length + ' 条，可在「已保存」中查看。', 'Saved ' + recordCount(payload.events.length) + '. View them in Saved.'))
          else if (payload.type === 'clear-events') feedback(pick('已清空 ' + result.count + ' 条记录。', 'Cleared ' + recordCount(result.count) + '.'))
          else feedback(pick('已' + submit + '。', 'Capture disabled for this site.'))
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

function confirmRecords(saving) {
  const page = pageScope()
  // A new panel-state replaces the event array. Pin this selection until the
  // dialog closes, even if a busy page pushes older events out of the buffer.
  const events = current.events.filter(event => !page || event.page === page)
  if (!events.length) return
  const hidden = events.length - events.filter(filters[liveView.type]).length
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
    const card = eventCard(event, old.querySelector('.record').open)
    for (const detail of old.querySelectorAll('.event-body details')) {
      card.querySelector('.' + detail.className).open = detail.open
    }
    old.replaceWith(card)
    view.cards.set(event.id, card)
  }
}

function changeLanguage(preference) {
  if (!setLanguage(preference)) return
  feedback('')
  renderHistoryToggle()
  relabelCards(liveView, current)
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

await loadLanguage()
document.body.hidden = false
chrome.tabs.onActivated.addListener(() => { void refresh() })
chrome.tabs.onUpdated.addListener((tabId, change) => {
  if (tabId === current.tabId && (change.url || change.status)) scheduleRefresh()
})
chrome.runtime.onMessage.addListener(message => {
  if (message?.type === 'storage-warning') scheduleRefresh()
})
chrome.storage.onChanged.addListener((changes, area) => {
  if (area === 'local' && changes.language) {
    if (dialog.open) dialog.addEventListener('close', loadLanguage, { once: true })
    else changeLanguage(changes.language.newValue)
    if (Object.keys(changes).length === 1) return
  }
  if (area === 'session' && Object.keys(changes).every(key => key === 'actionTrails')) return
  if (area === 'session' || area === 'local') scheduleRefresh()
})
void refresh()
