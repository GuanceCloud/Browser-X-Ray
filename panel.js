import { SLOW_REQUEST_MS, isSlowRequest as slow } from './network.js'
import { redactText } from './responses.js'
import { SNAPSHOT_RETENTION_MS } from './snapshots.js'
import { applyLanguage, locale, pick, t } from './i18n.js'

const byId = id => document.getElementById(id)
const settingsToggle = byId('settings-toggle')
const settings = byId('site-settings')
const pages = byId('page-filter')
const keywordInput = byId('keyword-filter')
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
function formatClockMs(ts) {
  const ms = Math.abs(Math.floor(ts)) % 1000
  return clock.format(ts) + '.' + String(ms).padStart(3, '0')
}
function formatDelta(stepTs, eventTs) {
  const diff = eventTs - stepTs
  if (!Number.isFinite(diff) || diff <= 0) return '0ms'
  if (diff < 1000) return '-' + Math.round(diff) + 'ms'
  return '-' + (diff / 1000).toFixed(1) + 's'
}
const followPage = '@current'
let slowThresholdMs = SLOW_REQUEST_MS
const filters = {
  all: () => true,
  failure: failed,
  error: event => event.kind === 'error',
  slow,
  cancelled
}

function newView(page) {
  return { page, type: 'all', query: '', cards: new Map(), scroll: 0 }
}

let current = { events: [], enabledSites: [], slowThresholdMs: SLOW_REQUEST_MS }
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
  if (open) window.scrollTo(0, 0)
  settingsToggle.setAttribute('aria-expanded', String(open))
}

settingsToggle.addEventListener('click', () => showSettings(settings.hidden))
document.addEventListener('keydown', event => {
  if (event.key === 'Escape' && !settings.hidden && !dialog.open) {
    showSettings(false)
    settingsToggle.focus()
  }
})
document.addEventListener('click', event => {
  if (settings.hidden || dialog.open) return
  if (!settings.contains(event.target) && !settingsToggle.contains(event.target)) {
    showSettings(false)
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
      if (summary) {
        const container = copy.closest('.event-body')
        container.querySelector('.manual-copy')?.remove()
        const field = element('textarea', 'manual-copy')
        field.readOnly = true
        field.setAttribute('aria-label', t('现场摘要'))
        field.value = text
        container.append(field)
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
  if (!event.responseBody) {
    const reason = t(event.responseReason || (snapshot ? '保存现场时未附带响应正文。' : '当前请求没有可读取的响应正文。'))
    return element('p', 'hint no-response', pick('无响应正文 · ', 'No response body · ') + reason)
  }
  const details = disclosure('response', t('响应正文'))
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

function matchesQuery(event, rawQuery) {
  const query = rawQuery.trim().toLowerCase()
  if (!query) return true
  const fields = [
    event.url, event.method, event.page, event.traceId,
    event.status != null ? String(event.status) : '',
    event.networkError, event.message, event.stack, event.responseBody
  ]
  return fields.some(value => typeof value === 'string' && value.toLowerCase().includes(query))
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

function buildMarkdownReport(title, metaLines, events) {
  const lines = ['# ' + reportText(title), '']
  for (const line of metaLines) if (line) lines.push('- ' + reportText(line))
  lines.push('')
  events.forEach((event, idx) => {
    const timeStr = new Date(event.timestamp).toLocaleString(locale, { hourCycle: 'h23' }) + ' (' + formatClockMs(event.timestamp) + ')'
    if (event.kind === 'request') {
      const url = new URL(event.url)
      const statusText = event.networkError || ('HTTP ' + (event.status ?? t('未知')))
      lines.push(`## ${idx + 1}. ${reportText(event.method + ' ' + url.pathname + ' · ' + statusText)}`)
      lines.push(`- ${pick('时间', 'Time')}: ${timeStr}`)
      lines.push(`- ${pick('页面', 'Page')}: ${reportText(event.page)}`)
      lines.push(`- ${pick('请求', 'Request')}: ${reportText(event.method + ' ' + url.origin + url.pathname)}`)
      if (Number.isFinite(event.durationMs)) lines.push(`- ${pick('耗时', 'Duration')}: ${event.durationMs} ms`)
    } else {
      const kindLabel = event.errorType === 'unhandledrejection' ? 'Promise' : 'JS'
      lines.push(`## ${idx + 1}. ${kindLabel} · ${reportText(redactText(event.message.split(/[\r\n]/, 1)[0]))}`)
      lines.push(`- ${pick('时间', 'Time')}: ${timeStr}`)
      lines.push(`- ${pick('页面', 'Page')}: ${reportText(event.page)}`)
    }
    if (event.traceId) lines.push(`- Trace ID: \`${event.traceId}\``)
    if (event.stack) {
      const stack = redactText(event.stack)
      const fence = codeFence(stack)
      lines.push('', `### ${t('错误栈')}`, fence, stack, fence)
    }
    if (event.trail?.length) {
      const end = event.kind === 'error' ? t('前端异常') : event.networkError ? t('网络错误') : t('请求失败') + ' · ' + event.status
      const rows = [...event.trail, { action: 'failure', timestamp: event.timestamp, label: end }]
      lines.push('', `### ${t('操作轨迹')}`)
      for (const step of rows) {
        const delta = step.action === 'failure' ? '' : ` (${formatDelta(step.timestamp, event.timestamp)})`
        lines.push(`- \`${formatClockMs(step.timestamp)}\`${delta} ${reportText(stepText(step))}`)
      }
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
      time.title = formatClockMs(step.timestamp)
      const marker = element('span', 'step-marker')
      marker.append(icon(stepTypes[step.action][2]))
      const labelNode = element('span', 'step-label', stepText(step))
      row.append(time, marker, labelNode)
      if (step.action !== 'failure') {
        const delta = element('span', 'step-delta', formatDelta(step.timestamp, event.timestamp))
        delta.title = formatClockMs(step.timestamp)
        row.append(delta)
      }
      steps.append(row)
    }
  }, { once: true })
  return details
}

function locateEvent(target) {
  const view = snapshot ? savedView : liveView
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
  time.title = date.toLocaleString(locale) + ' (' + formatClockMs(event.timestamp) + ')'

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
  const pathCounts = new Map()
  const retained = new Map()
  for (const event of state.events) {
    paths.add(event.page)
    pathCounts.set(event.page, (pathCounts.get(event.page) || 0) + 1)
    retained.set(event.id, event)
  }
  for (const [id, card] of view.cards) {
    if (!retained.has(id) || (!retained.get(id).responseBody && card.querySelector('.body-preview') && retained.get(id).kind === 'request')) {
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
  byId('clear-events').disabled = byId('save-snapshot').disabled = busy || scoped.length === 0
  byId('export-live').disabled = busy || visible.length === 0
  byId('copy-report').disabled = byId('export-snapshot').disabled = visible.length === 0
  byId('count').textContent = recordCount(visible.length)
  const empty = byId('empty-text')
  byId('empty').hidden = visible.length > 0
  const hasQuery = Boolean(view.query.trim())
  byId('clear-search-btn').hidden = !canRead || !hasQuery
  byId('show-all').hidden = !canRead || hasQuery || scoped.length > 0 || !state.events.length
  byId('reload-tab').hidden = !canRead || !!snapshot || hasQuery || state.paused || state.events.length > 0
  if (!state.origin) empty.textContent = t('请打开 HTTP 或 HTTPS 网页。')
  else if (!canRead) empty.textContent = t('启用后自动记录本站的失败请求、慢请求和页面异常，包括跨域接口请求。')
  else if (hasQuery && !searched.length) empty.textContent = pick(
    '没有匹配「' + view.query.trim() + '」的记录。',
    'No records match “' + view.query.trim() + '”.')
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
keywordInput.addEventListener('input', () => {
  const view = snapshot ? savedView : liveView
  view.query = keywordInput.value
  renderRecords()
})
function clearSearch() {
  const view = snapshot ? savedView : liveView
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
  if (state.slowThresholdMs) slowThresholdMs = state.slowThresholdMs
  if (reset) {
    showSettings(false)
    liveView = newView(followPage)
  }
  current = state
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
  const controls = byId('live').querySelectorAll('button, input, select')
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

function snapshotName(item) {
  return item.note || item.origin + (item.page || ' · ' + t('全部页面'))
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
  list.replaceChildren()
  byId('history').hidden = view !== 'history'
  byId('live').hidden = view !== 'live'
  byId('snapshot').hidden = view !== 'snapshot'
  byId('records').hidden = view === 'history'
  byId('note-edit-form').hidden = true
  showSettings(false)
  settingsToggle.hidden = view !== 'live'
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
  byId('snapshot-source').textContent = snapshot.note ? snapshot.origin + (snapshot.page || ' · ' + t('全部页面')) : ''
  const expiry = expiryMeta(snapshot.createdAt)
  byId('snapshot-time').textContent = pick('保存于 ', 'Saved ') + savedTime(snapshot) + ' · ' + expiry.text
  byId('snapshot-env').textContent = snapshot.environment
}

async function openSnapshot(id, direct = false) {
  try {
    const response = await message({ type: 'get-snapshot', id })
    if (!direct && byId('history').hidden) return
    if (!byId('live').hidden) liveView.scroll = window.scrollY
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
  const state = snapshot || current
  const view = snapshot ? savedView : liveView
  const page = pageScope()
  const scoped = state.events.filter(event => !page || event.page === page)
  const searched = view.query.trim() ? scoped.filter(event => matchesQuery(event, view.query)) : scoped
  return searched.filter(filters[view.type])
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
  return { events, md: buildMarkdownReport(title, meta, events), slug: safeFileSlug(title) }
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
  confirmAction(t('导出 Markdown'), scope + '\n' + pick(
    '导出当前筛选的 ' + recordCount(events.length) + '记录，包含已有的错误栈。分享前请检查敏感信息。',
    'Export ' + recordCount(events.length) + ' matching the current filters, including available stacks. Check for sensitive data before sharing.'),
    pick('导出', 'Export'), { type: 'export-live', events, page })
})

function exportLiveReport(origin, page, events) {
  const host = new URL(origin).host
  const title = host + (page || ' · ' + t('全部页面'))
  const meta = [
    pick('来源：', 'Source: ') + origin + (page || ' · ' + t('全部页面')),
    pick('导出于：', 'Exported: ') + new Date().toLocaleString(locale, { hourCycle: 'h23' }),
    pick('记录数：', 'Records: ') + recordCount(events.length)
  ]
  downloadMarkdown(safeFileSlug(host + (page || '')) + '.md', buildMarkdownReport(title, meta, events))
  feedback(pick('已导出 ' + recordCount(events.length) + ' 为 Markdown。', 'Exported ' + recordCount(events.length) + ' as Markdown.'))
}

function confirmAction(title, detail, submit, payload) {
  const saving = payload.type === 'save-snapshot'
  const exporting = payload.type === 'export-live'
  const note = byId('snapshot-note')
  const button = byId('confirm-action')
  byId('action-heading').textContent = title
  byId('action-scope').textContent = detail
  byId('action-error').textContent = ''
  byId('note-row').hidden = !saving
  const include = byId('include-responses')
  include.checked = false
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
  note.autofocus = saving
  byId('cancel-action').autofocus = !saving
  button.textContent = submit
  button.className = saving || exporting ? 'primary' : 'danger'
  const { tabId, origin } = current
  byId('action-form').onsubmit = async event => {
    event.preventDefault()
    button.disabled = true
    try {
      if (exporting) {
        const includeTrail = byId('include-trail').checked
        const events = payload.events.map(({ responseBody, trail, ...record }) => {
          if (include.checked) record.responseBody = responseBody
          if (includeTrail) record.trail = trail
          return record
        })
        exportLiveReport(origin, payload.page, events)
        dialog.close()
        return
      }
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
          } else if (payload.type === 'clear-events') feedback(pick('已清空 ' + result.count + ' 条记录。', 'Cleared ' + recordCount(result.count) + '.'))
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
if (!('closedBy' in dialog)) {
  const outside = event => {
    const box = dialog.getBoundingClientRect()
    return event.clientX < box.left || event.clientX > box.right ||
      event.clientY < box.top || event.clientY > box.bottom
  }
  let pressedOutside = false
  dialog.addEventListener('pointerdown', event => { pressedOutside = outside(event) })
  dialog.addEventListener('pointerup', event => {
    if (pressedOutside && outside(event)) dialog.close()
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
    const card = eventCard(event, old.querySelector('.record').open)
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
