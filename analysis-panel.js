import { pick } from './i18n.js'
import { analyze, requestStatus } from './analysis.js'
import { listRecall } from './recall.js'
import { pageVitals } from './vitals.js'
import { linksFor, report } from './analysis-report.js'

const stylesheet = document.createElement('link')
stylesheet.rel = 'stylesheet'
stylesheet.href = './analysis.css'
document.head.append(stylesheet)

const pageSize = 35
const linkNames = { action: 'Action ID', trace: 'Trace ID' }

export function createAnalysis(host, ui) {
  const { element: el, icon, current, message, formatClockMs, formatDuration } = ui
  let model, revision = 0, dirty = false, filter = 'all', group, preview
  const { origin, tabId } = current()
  let documentId = ui.debug()?.documentId ?? ui.documentId()
  const update = el('button', 'analysis-update')
  update.type = 'button'
  update.id = 'analysis-refresh'
  update.onclick = () => load()
  const header = el('div', 'analysis-bar')
  const main = el('div')
  const status = el('p', 'hint')
  status.setAttribute('role', 'status')
  host.replaceChildren(header, status, main)

  function button(label, action, className = '') {
    const control = el('button', className, label)
    control.type = 'button'
    control.onclick = action
    return control
  }

  function labelRefresh() {
    update.replaceChildren(icon('refresh-cw'), dirty ? pick('有更新', 'Refresh •') : pick('更新', 'Refresh'))
    update.classList.toggle('new', dirty)
    update.title = pick('重新读取当前页指标和本站记录', 'Read current metrics and site records again')
  }

  // Paused tabs skip both timing and SDK reads. Only ask Chrome for the
  // top-frame identity while the user is inspecting an existing snapshot.
  async function pausedDocumentId() {
    const [frame] = await chrome.scripting.executeScript({
      target: { tabId }, world: 'ISOLATED', func: () => {}
    }).catch(() => [])
    return frame?.documentId
  }

  async function load(rule) {
    const version = ++revision
    dirty = false
    preview?.close()
    labelRefresh()
    update.disabled = true
    main.inert = true
    status.textContent = pick('正在分析…', 'Analyzing…')
    try {
      if (rule !== undefined) await message({ type: 'set-analysis-rule', origin, tabId, rule })
      if (version !== revision) return
      const state = await message({ type: 'panel-state', tabId, origin, analysis: true })
      if (version !== revision || !state.enabled || state.origin !== origin) return
      const debug = ui.debug()
      // Read the existing per-tab buffer here, outside the worker's serialized
      // capture queue. Never relay several MiB of bodies through a message.
      const [vitals, recallEvents, pausedId] = await Promise.all([
        pageVitals({ ...state, tabId }, documentId),
        state.recallEnabled ? listRecall(tabId, origin) : [],
        state.paused && !documentId ? pausedDocumentId() : undefined
      ])
      if (version !== revision) return
      documentId ??= vitals.documentId ?? pausedId
      const events = debug?.ready && debug === ui.debug() && !state.paused ? debug.events : []
      model = { ...analyze({ ...state, recallEvents }, events, vitals), time: Date.now(), recall: state.recallEnabled }
      group = undefined
      if (filter === 'business' && !model.rule) filter = 'all'
      render()
    } catch (error) {
      if (version !== revision) return
      status.textContent = error.message || pick('分析失败，请重试。', 'Analysis failed. Try again.')
      if (!header.contains(update)) header.append(update)
      const select = main.querySelector('#analysis-rule')
      if (select) select.value = model.rule
    } finally {
      if (version === revision) {
        update.disabled = main.inert = false
        if (rule !== undefined) main.querySelector('#analysis-rule')?.focus({ preventScroll: true })
      }
    }
  }

  function metrics() {
    const data = model.vitals
    const section = el('div', 'analysis-metrics')
    const reasons = {
      unsupported: pick('浏览器不支持', 'Unsupported'),
      paused: pick('采集已暂停', 'Paused'),
      unavailable: pick('无法读取此文档', 'Page unavailable'),
      hidden: pick('后台或页面已隐藏', 'Hidden page'),
      paint: pick('暂无绘制样本', 'No paint yet'),
      interaction: pick('交互样本不足', 'No input sample')
    }
    const cells = el('div', 'metric-cells')
    const metric = (name, label, value, reason, good, poor) => {
      const cell = el('div', 'metric')
      cell.dataset.metric = name
      const text = value == null ? '—' : name === 'cls' ? value.toFixed(3) : formatDuration(value)
      const quality = value == null ? '' : value <= good ? 'good' : value <= poor ? 'fair' : 'poor'
      const detail = !quality ? reasons[data.unavailable || reason || 'unsupported'] :
        quality === 'good' ? pick('良好', 'Good') : quality === 'fair' ? pick('需改善', 'Improve') : pick('较差', 'Poor')
      cell.append(el('span', '', label), el('strong', '', text), el('span', quality, detail))
      cells.append(cell)
    }
    metric('lcp', 'LCP', data.lcp, data.lcpReason, 2500, 4000)
    metric('inp', 'INP', data.inp, data.inpReason, 200, 500)
    metric('cls', 'CLS', data.cls, null, 0.1, 0.25)
    const notes = el('details', 'metric-notes')
    const summary = el('summary')
    const count = data.taskCount ?? '—'
    summary.append(icon('chevron-right'), pick('当前文档估算', 'Document estimates'),
      el('span', '', pick('浏览器长任务 ', 'Browser long tasks ') + count))
    notes.append(summary, el('p', 'hint', pick(
      'LCP 衡量主要内容加载，INP 衡量交互响应，CLS 衡量布局偏移。按需读取顶层文档的浏览器缓冲，先交互再更新。缓冲可能不完整，不代表整站表现。',
      'LCP measures loading, INP responsiveness, CLS layout stability. Interact, then refresh. Top-frame buffers may be partial, not site-wide metrics.')))
    if (data.taskCount == null || data.taskCount > 100) notes.append(el('p', 'hint', data.taskCount == null ?
      reasons[data.unavailable || 'unsupported'] : pick('仅列出最近 100 条浏览器长任务。', 'Showing the last 100 browser tasks.')))
    section.append(cells, notes)
    return section
  }

  function rules() {
    const box = el('div', 'analysis-rule')
    const bar = el('div', 'analysis-bar')
    const label = el('label', '', pick('业务异常识别', 'Business errors'))
    bar.append(label)
    box.append(bar)
    if (!model.recall) {
      bar.append(button(pick('去开启回溯', 'Set up history'), ui.showRecall, 'analysis-text'))
      box.append(el('p', 'hint', pick('需先开启本站请求回溯，才可检查 HTTP 200 的响应。', 'Enable request history to inspect HTTP 200 responses.')))
      return box
    }
    const select = el('select')
    select.id = label.htmlFor = 'analysis-rule'
    for (const [value, text] of [['', pick('关闭', 'Off')], ['success', 'success = false'], ['code0', 'code ≠ 0'], ['code200', 'code ≠ 200']]) {
      select.add(new Option(text, value))
    }
    select.value = model.rule
    select.onchange = () => load(select.value)
    bar.append(select)
    const { checked, skipped } = model
    const skippedHint = skipped ? pick('，跳过 ' + skipped + ' 条（无可用正文或字段）',
      ', ' + skipped + ' skipped (no usable body or field)') : ''
    box.append(el('p', 'hint', model.rule ?
      pick('本站 HTTP 200 · 已检查 ' + checked + ' 条', 'HTTP 200 on this site · ' + checked + ' checked') + skippedHint :
      pick('仅检查本站回溯已有的 HTTP 200 JSON，不改变原始状态。', 'Only checks saved HTTP 200 JSON for this site. Status stays unchanged.')))
    return box
  }

  function rowName(row) {
    if (row.step) return ui.stepText(row.step)
    if (row.kind === 'long_task') return pick('主线程阻塞', 'Main thread blocked')
    return [row.method, row.name].filter(Boolean).join(' ') || 'Web RUM'
  }

  function detail(row) {
    const body = el('div', 'analysis-detail')
    const source = { local: pick('本地', 'Local'), both: pick('本地 + RUM · 事件 ID 一致', 'Local + RUM · same event ID'),
      rum: 'Web RUM', browser: pick('浏览器', 'Browser') }[row.source]
    body.append(el('p', 'hint', [source, row.page, row.networkError].filter(Boolean).join(' · ')))
    if (row.overlap) body.append(el('p', 'hint', pick(
      '此 RUM 长任务与浏览器样本起点、耗时相差不超过 1 ms，合并展示。', 'Matches a browser sample within 1 ms of start and duration. Shown once.')))
    for (const link of row.links) {
      const key = link + 'Key'
      const name = linkNames[link]
      body.append(button(pick('只看相同 ', 'Show same ') + name, () => {
        group = { key, id: row[key], name }
        list()
      }, 'analysis-text'))
    }
    if (row.near) {
      body.append(el('p', 'hint', pick('相邻操作 · ', 'Nearby action · ') + rowName(row.near) +
        ' · ' + formatDuration(Math.round(row.at - row.near.at)) + pick(' 前，仅作时间参考。', ' earlier. Timing only.')))
    }
    if (row.stack) body.append(el('pre', '', row.stack))
    const ids = row.ids
    const fields = ids ? ui.rumFields(ids) : []
    if (row.traceId && !ids?.traceId) fields.push(['Trace ID', row.traceId])
    if (fields.length) body.append(ui.rumRows(fields))
    if (ids) body.append(ui.consoleRow(origin, ids, row.at, row.kind, row.end ?? row.at +
      (row.kind === 'request' ? row.ms || 0 : 0), row.unsampled ? undefined : row.traceId))
    return body
  }

  function item(row) {
    const title = { view: pick('页面', 'View'), action: pick('操作', 'Action'), request: pick('请求', 'Request'),
      error: pick('异常', 'Error'), long_task: pick('长任务', 'Long task') }
    const box = el('details', 'analysis-event')
    box.dataset.kind = row.kind
    box.classList.toggle('issue', row.issue)
    const summary = el('summary')
    const meta = el('span', 'analysis-meta')
    const tag = row.business ? pick('业务异常', 'Business') : title[row.kind]
    meta.append(el('time', '', formatClockMs(row.at)), el('strong', '', tag))
    const status = row.kind === 'request' && requestStatus(row, pick)
    if (status) meta.append(el('span', '', status))
    if (row.ms != null) meta.append(el('span', 'analysis-ms', formatDuration(row.ms)))
    meta.append(icon('chevron-right'))
    const name = el('span', 'analysis-name', rowName(row))
    name.title = name.textContent
    summary.append(meta, name)
    const relation = row.source === 'both' ? pick('事件 ID 一致', 'Same event ID') :
      row.links.length ? row.links.map(link => linkNames[link]).join(' · ') + pick(' 关联', ' match') :
      row.near ? pick('时间相邻', 'Nearby in time') : ''
    if (row.business || relation || row.source === 'rum') {
      const flags = el('span', 'analysis-flags')
      if (row.source === 'rum') flags.append(el('span', 'rum-source', row.overlap ? pick('RUM · 样本重合', 'RUM · overlap') : 'RUM'))
      if (row.business) flags.append(el('span', 'business-match', row.business))
      if (relation) flags.append(el('span', '', relation))
      summary.append(flags)
    }
    box.append(summary)
    box.ontoggle = () => {
      if (box.open && box.childElementCount === 1) box.append(detail(row))
    }
    return box
  }

  const timeline = el('div')
  function list() {
    const { rows } = model
    const bar = el('div', 'analysis-bar analysis-title')
    const tools = el('div', 'analysis-filters')
    const filters = [
      ['all', pick('全部', 'All'), () => true],
      ['issue', pick('异常', 'Issues'), row => row.issue],
      ['business', pick('业务异常', 'Business'), row => row.business],
      ['long', pick('长任务', 'Long tasks'), row => row.kind === 'long_task']
    ]
    let visible = rows
    for (const [value, title, match] of filters) {
      if (value === 'business' && !model.rule) continue
      const subset = rows.filter(match)
      const tab = button(title + ' ' + subset.length, () => {
        filter = value
        group = undefined
        list()
        timeline.querySelector('[aria-pressed=true]').focus({ preventScroll: true })
      })
      tab.dataset.filter = value
      tab.setAttribute('aria-pressed', String(!group && filter === value))
      if (filter === value) visible = subset
      tools.append(tab)
    }
    if (group) {
      visible = rows.filter(row => row[group.key] === group.id)
      const remove = button(group.name + pick(' 关联 ', ' matches ') + visible.length, () => { group = undefined; list() }, 'analysis-text')
      remove.append(icon('x'))
      tools.replaceChildren(remove)
    }
    const create = button(pick('生成报告', 'Create report'), () => showReport(visible), 'outline')
    create.id = 'analysis-report'
    create.prepend(icon('file'))
    bar.append(el('h2', '', pick('排障时间线', 'Timeline')), create)
    const results = el('div')
    results.id = 'analysis-list'
    timeline.replaceChildren(bar, tools, results)
    if (!visible.length) {
      results.append(el('p', 'hint', rows.length ? pick('当前筛选下暂无记录。', 'No matching records.') :
        pick('操作业务页面后点击「更新」。开启操作轨迹、回溯或 RUM 调试可查看更多记录。',
          'Interact with the page and refresh. Enable actions, history or RUM debug for more events.')))
      return
    }
    const more = button(pick('显示更多', 'Show more'), appendPage, 'analysis-text')
    let offset = 0
    function appendPage() {
      const next = visible.slice(offset, offset + pageSize)
      results.append(...next.map(item))
      offset += next.length
      more.hidden = offset >= visible.length
    }
    appendPage()
    timeline.append(more)
  }

  function showReport(visible) {
    const dialog = el('dialog')
    preview = dialog
    dialog.id = 'analysis-preview'
    dialog.setAttribute('aria-labelledby', 'analysis-heading')
    const heading = el('h2', '', pick('脱敏报告预览', 'Redacted preview'))
    heading.id = 'analysis-heading'
    const rows = visible.slice(0, 100)
    const hint = pick('按当前筛选生成。已隐藏路径、操作名称、正文和原始 ID，仅在本机生成。',
      'Built locally from the current filter. Paths, action names, bodies and raw IDs are omitted.')
    const truncated = visible.length > rows.length ? pick('仅含最新 100 条。', 'Latest 100 only. ') : ''
    const output = el('textarea')
    output.readOnly = true
    output.setAttribute('aria-label', 'Markdown')
    const check = el('input')
    check.type = 'checkbox'
    check.id = 'analysis-links'
    const option = el('label', 'trail-option')
    option.append(check, pick('附带控制台链接（包含空间、应用和关联 ID）', 'Include console links with workspace, app and event IDs'))
    option.hidden = !rows.some(row => linksFor(row, ui.target).length)
    const renderText = () => {
      output.value = report({ ...model, rows, pick, target: check.checked ? ui.target : undefined })
      output.scrollTop = 0
      copy.textContent = pick('复制', 'Copy')
    }
    check.onchange = renderText
    const bar = el('div', 'analysis-bar')
    const copy = button(pick('复制', 'Copy'), async () => {
      try {
        await navigator.clipboard.writeText(output.value)
        if (dialog.open) copy.textContent = pick('已复制', 'Copied')
      } catch {
        output.focus()
        output.select()
        copy.textContent = pick('请手动复制', 'Copy selection')
      }
    }, 'primary')
    const download = button(pick('下载', 'Download'), () => ui.downloadMarkdown('browser-x-ray-' + model.time + '.md', output.value), 'outline')
    renderText()
    bar.append(button(pick('关闭', 'Close'), () => dialog.close()), download, copy)
    dialog.append(heading, el('p', 'hint', truncated + hint), output, option, bar)
    dialog.onclose = () => {
      if (preview === dialog) preview = undefined
      dialog.remove()
    }
    host.append(dialog)
    dialog.showModal()
  }

  function render() {
    if (!model) return
    preview?.close()
    labelRefresh()
    header.replaceChildren(el('h2', '', pick('页面性能', 'Page performance')), el('time', '', formatClockMs(model.time).slice(0, 8)), update)
    status.textContent = ''
    main.replaceChildren(metrics(), rules(), timeline)
    list()
  }
  return {
    get documentId() { return documentId },
    load, pausedDocumentId, relabel: render,
    notify() {
      if (!dirty) {
        dirty = true
        labelRefresh()
      }
    },
    close() {
      revision++
      preview?.close()
      host.replaceChildren()
    }
  }
}
