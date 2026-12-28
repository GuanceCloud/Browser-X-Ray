import { guanceLink, validWorkspace } from './rum.js'

// Fixed labels and numbered aliases keep free-form page text, URLs and
// identifiers out of the Markdown. Repeated objects retain the same alias.
function aliases() {
  const names = new Map()
  return value => {
    if (!names.has(value)) names.set(value, names.size + 1)
    return '#' + names.get(value)
  }
}

export function linksFor(row, target) {
  if (!row.ids) return []
  const { site, workspace } = target(row.ids)
  if (!validWorkspace(workspace)) return []
  const { ids, kind, at, ms, end, traceId, unsampled } = row
  const primary = kind === 'request' ? 'resource' : kind
  const types = [primary]
  if (kind === 'error') types.push('error_center', 'sourcemap')
  if (!unsampled && traceId) types.push('trace', 'logs')
  types.push('replay')
  const links = []
  for (const type of types) {
    const when = type === 'replay' && kind === 'request' ? end ?? at + (ms || 0) : at
    const href = guanceLink(site, workspace, ids, when, type, traceId)
    if (href) links.push([type, href])
  }
  return links
}

export function report({ rows, vitals, time, pick, target }) {
  const api = aliases(), controls = aliases(), pages = aliases(), traces = aliases(), actions = aliases()
  const metric = value => value == null ? '—' : Math.round(value) + ' ms'
  const total = rows.length
  const issues = rows.filter(r => r.issue).length
  const business = rows.filter(r => r.business).length
  const labels = {
    click: pick('点击', 'Click'), change: pick('选择', 'Select'), input: pick('输入', 'Type'),
    tab: pick('切换', 'Switch'), action: pick('操作', 'Action'), view: pick('页面', 'View'),
    request: pick('请求', 'Request'), error: pick('异常', 'Error'), long_task: pick('长任务', 'Long task'),
    resource: 'Resource', error_center: pick('错误中心（同期）', 'Error Center (time range)'),
    sourcemap: 'Source Map', trace: 'APM', logs: pick('日志', 'Logs'), replay: pick('回放', 'Replay')
  }
  const lines = [
    '# Browser X-Ray · ' + pick('排障报告', 'Diagnostic report'), '',
    new Date(time).toISOString() + ' · ' +
      pick(total + ' 条记录，异常 ' + issues + ' 条，其中业务异常 ' + business + ' 条',
        total + ' records, ' + issues + ' issues, ' + business + ' business failures'), '',
    pick('当前文档估算', 'Current document estimates') + ' · LCP ' + metric(vitals.lcp) +
      ' · INP ' + metric(vitals.inp) + ' · CLS ' + (vitals.cls?.toFixed(3) ?? '—') +
      ' · ' + labels.long_task + ' ' + (vitals.taskCount ?? '—'), '',
    pick('时间线按 UTC 排列。编号仅在本报告内有效，时间相邻不表示因果关系。',
      'Timeline in UTC. Aliases are local to this report. Proximity does not prove causation.'), ''
  ]
  const links = new Map()
  for (const row of [...rows].reverse()) {
    const { kind, name, step, status, stack, business, ms, method, networkError } = row
    const parts = [new Date(row.at).toISOString(), labels[kind]]
    if (kind === 'request') {
      const verb = /^(GET|POST|PUT|PATCH|DELETE|HEAD|OPTIONS)$/.test(method) ? method : 'HTTP'
      parts.push(verb + ' ' + api(name))
      if (networkError || status === 0) parts.push(networkError === 'net::ERR_ABORTED'
        ? pick('取消', 'Canceled') : pick('网络错误', 'Network error'))
      else if (Number.isInteger(status)) parts.push('HTTP ' + status)
      if (business) parts.push(pick('业务异常', 'Business failure') + ' (' + business + ')')
    }
    if (kind === 'action') parts.push((labels[step?.action] || 'RUM') + ' ' + controls(step?.label ?? name))
    if (kind === 'view') parts.push(pages(step?.label ?? name))
    if (kind === 'error') {
      const type = /\b(TypeError|SyntaxError|RangeError|ReferenceError|URIError|EvalError|AggregateError|Error)\b/.exec(name)
      if (type) parts.push(type[1])
      // Keep only the line/column pairs, not function names or script paths.
      const frames = stack?.split('\n').slice(1, 6).map(s => /:(\d{1,7}:\d{1,6})\)?$/.exec(s)?.[1]).filter(Boolean)
      if (frames?.length) parts.push(frames.join(' ← '))
    }
    if (ms != null) parts.push(metric(ms))
    if (row.source === 'browser') parts.push(pick('浏览器', 'Browser'))
    if (row.source === 'rum' || row.source === 'both') parts.push('RUM')
    if (row.actionKey) parts.push('Action ' + actions(row.actionKey))
    if (row.traceKey) parts.push('Trace ' + traces(row.traceKey))
    if (row.near) parts.push(pick('时间相邻 ', 'Nearby ') + metric(row.at - row.near.at))
    if (target) {
      for (const [type, href] of linksFor(row, target)) {
        if (!links.has(href)) links.set(href, links.size + 1)
        parts.push('[' + labels[type] + '][' + links.get(href) + ']')
      }
    }
    lines.push('- ' + parts.join(' · '))
  }
  if (links.size) {
    lines.push('', pick('链接仅用于定位，数据和权限以观测云为准。',
      'Links open Guance searches and tools. Results depend on data and permissions.'), '')
    for (const [href, id] of links) lines.push('[' + id + ']: <' + href + '>')
  }
  return lines.join('\n') + '\n'
}
