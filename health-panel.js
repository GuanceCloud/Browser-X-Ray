import { locale, pick } from './i18n.js'
import { rumViewKey } from './rum.js'
import { healthSnapshot, intakeState } from './rum-health.js'

// No new page observer, timer or cloud request. A sample stays put until a
// manual refresh, eviction or context change. Cloud results update in place.
export function createHealth(host, ui) {
  const { element: el, icon, debugTypes, clock, cloud } = ui
  const content = el('div')
  const bar = el('div', 'health-bar')
  const stamp = el('span')
  const refresh = el('button')
  const refreshText = document.createTextNode('')
  refresh.append(icon('refresh-cw'), refreshText)
  refresh.type = 'button'
  refresh.id = 'health-refresh'
  refresh.onclick = async () => {
    refresh.disabled = true
    try {
      await ui.checkRum()
      if (host.contains(refresh)) render('reset')
    } catch {
      if (host.contains(refresh)) ui.unavailable()
    } finally {
      refresh.disabled = false
    }
  }
  stamp.setAttribute('role', 'status')
  bar.append(stamp, refresh)
  host.replaceChildren(bar, content)
  let snapshot, scope, at, dirty, local
  const evicted = new Set()

  function updateStamp() {
    const label = dirty ? pick('有新事件', 'New events') :
      pick('检查于 ', 'Checked at ') + clock(at)
    if (stamp.textContent !== label) stamp.textContent = label
    stamp.classList.toggle('new', !!dirty)
  }

  function notify(removed) {
    // Ordinary batches only flip the hint once. Drop evicted samples promptly
    // so neither their detached cards nor their check buttons are retained.
    if (!snapshot?.active || (dirty && (!removed.length || !snapshot.samples.size))) return
    let expired = false
    for (const event of removed) {
      if (snapshot.samples.get(event.type)?.event === event) {
        snapshot.samples.delete(event.type)
        evicted.add(event.type)
        expired = true
      }
    }
    const changed = !dirty
    dirty = true
    if (expired) {
      snapshot.lost = ui.debug().lost
      render()
    } else if (changed) updateStamp()
  }

  function render(source) {
    const page = ui.page()
    const debug = ui.debug()
    const key = [page?.documentId, page?.status, rumViewKey(page?.ids), page?.console, debug?.ready && debug.owner].join('|')
    // The legacy probe also refreshes after batches. Ignore unchanged inputs,
    // especially while a check button or a troubleshooting tip has focus.
    const fields = [locale, page?.http, page?.multipleIntakes, page?.version, page?.missing].join('|')
    if (source === 'probe' && scope === key && fields === local) return
    local = fields
    if (source === 'reset' || scope !== key) {
      evicted.clear()
      scope = key
      snapshot = healthSnapshot(page, debug)
      dirty = false
      at = Date.now()
    }
    updateStamp()
    const action = pick('重新检查', 'Recheck')
    if (refreshText.data !== action) {
      refreshText.data = action
      refresh.title = pick('更新本地检查和样本，不发起云端查询', 'Refresh local checks and samples without a cloud query')
    }
    const open = content.querySelector('details')?.open
    const focused = document.activeElement?.closest('.health-sample')?.dataset.type
    const fragment = document.createDocumentFragment()
    const tips = new Set()
    const suggest = (zh, en) => tips.add(pick(zh, en))
    const connection = cloud.connection()
    const { active, samples, filters } = snapshot
    const row = (name, value, tone = '', key = '') => {
      const line = el('div', 'health-line')
      if (key) line.dataset.check = key
      const status = el('span', 'health-value ' + tone, value)
      if (tone) status.prepend(icon(tone === 'good' ? 'check' : 'alert'))
      line.append(el('span', 'health-key', name), status)
      fragment.append(line)
    }
    const hint = text => fragment.append(el('p', 'hint', text))

    if (!page) {
      hint(pick('正在读取页面状态…', 'Reading page status…'))
      content.replaceChildren(fragment)
      return
    }
    const { ids, status, http } = page
    if (status === 'linked') {
      row('SDK', pick('已就绪', 'Ready') + (page.version ? ' · ' + page.version : ''), 'good', 'sdk')
    } else if (status === 'detected') {
      row('SDK', pick('上下文不完整', 'Incomplete context'), 'warn', 'sdk')
      const missing = page.missing.map(key => ({ appId: 'App ID', sessionId: 'Session ID', viewId: 'View ID' })[key]).join(', ')
      suggest('缺少 ' + missing + '。请确认 SDK 已完成初始化，并核对会话采样和页面跟踪设置。',
        'Missing ' + missing + '. Check SDK initialization, session sampling and view tracking.')
    } else if (status === 'absent') {
      row('SDK', pick('未检测到', 'Not detected'), 'warn', 'sdk')
      suggest('顶层页面未发现兼容的 Web RUM SDK。请检查 SDK 是否加载、是否调用 init，以及脚本是否被拦截。',
        'No compatible Web RUM SDK in the top page. Check script loading, blockers and the init call.')
    } else if (status === 'pending') {
      row('SDK', pick('接口未就绪', 'API not ready'), 'warn', 'sdk')
      suggest('等待 SDK 加载完成后重新检查。若仍未就绪，请确认 SDK 版本支持 getInternalContext。',
        'Wait for the SDK to load and recheck. Confirm that it supports getInternalContext.')
    } else {
      row('SDK', pick('暂时无法读取', 'Unavailable'), 'warn', 'sdk')
      suggest('等页面加载完毕后重试，并确认扩展有权访问本站。', 'Wait for the page to load and check extension access to this site.')
    }
    if (ids) {
      const matched = connection?.connected
      row('App ID', ids.appId + (matched ? pick(' · 与授权一致', ' · Matches grant') : ''), matched ? 'good' : '', 'app')
    }
    if (ids || status === 'detected') {
      const rate = snapshot.sampleRate == null ? '' : pick(' · 配置采样率 ', ' · Configured ') + snapshot.sampleRate + '%'
      const session = samples.size ? pick('已采集', 'Tracked') + rate :
        ids ? pick('已关联，采样待确认', 'Linked, sampling unknown') : pick('采样待确认', 'Sampling unknown')
      row('Session', session, samples.size ? 'good' : '', 'session')
      const intake = intakeState(http)
      const code = http ? 'HTTP ' + http : http === 0 ? pick('状态码不可见', 'Status hidden') : pick('未观察到', 'Not observed')
      row(pick('最近批次', 'Last upload'), code, intake === 'ok' ? 'good' : intake === 'failed' ? 'bad' : '', 'intake')
      if (intake === 'failed') {
        if (http === 401 || http === 403) suggest('上报被拒绝。核对上报站点、应用的 Client Token 和代理授权。',
          'Upload rejected. Verify the intake site, application Client Token and proxy authorization.')
        else if (http === 429) suggest('上报被限流。请降低发送频率并检查上报配额。', 'Intake throttled. Reduce the send rate and check the quota.')
        else suggest('上报返回 ' + code + '。检查 Network 中的上报地址、代理和服务响应。',
          'Upload returned ' + code + '. Inspect the intake endpoint, proxy and response in Network.')
      } else if (intake === 'unseen') {
        suggest('操作页面后等下一批上报，再重新检查。代理改写 /v1/write/rum 路径也可能导致无法识别。',
          'Interact with the page, wait for an upload and recheck. Proxies may rewrite /v1/write/rum.')
      } else if (intake !== 'ok') {
        suggest('请在 Network 核对上报结果。跨域状态码不可见时，无法判断上报是否成功。',
          'Inspect the upload in Network. A hidden cross-origin status leaves the outcome unknown.')
      }
    }
    if (page.multipleIntakes) suggest('检测到多个上报地址，最近批次可能来自其他应用。请确认本站只使用预期的上报站点。',
      'Multiple intake origins. The last upload may belong to another app. Verify the intended intake site.')
    if (snapshot.otherApp) suggest('已排除其他应用或站点的事件。请核对 SDK 的 applicationId、上报地址和授权应用。',
      'Events from another app or site were excluded. Check applicationId, the intake and the authorized app.')
    if (connection?.workspaceDiffers) suggest('授权空间与跳转设置不同。核验使用授权空间，请核对目标并按需切换。',
      'The grant and saved links use different workspaces. Checks use the grant. Switch if needed.')

    if (active) {
      renderFilters(fragment, filters, suggest)
      if (ids) renderSamples(fragment, samples, connection, suggest)
      if (snapshot.otherView && !samples.size) suggest('已排除其他会话或 View 的事件。请在当前页重新操作，再点「重新检查」。',
        'Other sessions and views were excluded. Interact with the current view and recheck.')
      if (snapshot.incomplete && ids) suggest('部分事件缺少关联 ID，无法归入当前 View。请核对 SDK 版本和上下文。',
        'Some events lack context IDs. Verify the SDK version and context.')
      if (snapshot.lost) suggest('调试列表已有记录被移除。重新触发目标事件后尽快检查。',
        'Some events were evicted. Reproduce the event and recheck soon.')
    } else if (ids || status === 'detected') {
      hint(pick('开始调试后操作页面，再重新检查，查看采集样本和过滤原因。',
        'Start debugging, interact with the page and recheck for samples and filter reasons.'))
    }
    if (tips.size) {
      const details = el('details', 'rum-tips health-tips')
      details.open = open ?? (!ids || http >= 400)
      const summary = el('summary', '', pick('排查建议', 'Troubleshooting') + ' · ' + tips.size)
      summary.prepend(icon('chevron-right'))
      const list = el('ul', 'hint')
      for (const tip of tips) list.append(el('li', '', tip))
      details.append(summary, list)
      fragment.append(details)
    }
    content.replaceChildren(fragment)
    if (focused) content.querySelector('[data-type="' + focused + '"] :is(button,a)')?.focus({ preventScroll: true })
  }

  function renderFilters(root, filters, suggest) {
    if (!filters.size) return
    const group = el('div', 'health-filters')
    group.append(el('strong', '', pick('本次调试中的过滤记录', 'Filtered during debugging')))
    for (const [reason, counts] of filters) {
      const title = {
        session: pick('会话未采集', 'Session not tracked'),
        beforeSend: pick('beforeSend 过滤', 'Filtered by beforeSend'),
        rateLimit: pick('SDK 限流', 'SDK rate limit')
      }[reason]
      const types = [...counts].map(([type, n]) => debugTypes[type] + ' × ' + n)
      group.append(el('p', '', title + ' · ' + types.join(', ')))
      if (reason === 'beforeSend') suggest('检查 beforeSend 中返回 false 的条件，确认是否有意过滤此类事件。',
        'Review where beforeSend returns false and confirm the filter is intentional.')
      if (reason === 'rateLimit') suggest('SDK 报告限流。检查重复触发或异常循环，降低频率后再试。',
        'The SDK rate-limited events. Check duplicate handlers or loops, then retry at a lower rate.')
      if (reason === 'session') suggest('SDK 未采集部分事件。核对 sessionSampleRate 和仅出错时采集的策略，不能据此断定整个会话未采样。',
        'Check sessionSampleRate and error-only capture. A dropped event does not establish the sampling outcome for the entire session.')
    }
    group.append(el('p', 'hint', pick('过滤记录没有关联 ID，无法归到具体 View。', 'These records have no IDs to link them to a view.')))
    root.append(group)
  }

  function renderSamples(root, samples, connection, suggest) {
    const connected = connection?.connected
    const group = el('div', 'health-samples')
    const heading = el('div', 'health-heading')
    heading.append(el('strong', '', pick('当前 View', 'Current view')),
      el('span', '', pick('每类最近一条', 'Latest per type')))
    group.append(heading)
    const errors = new Set()
    let checking = false
    if (!connected && connection?.notice) errors.add(connection.notice)
    for (const [type, name] of Object.entries(debugTypes)) {
      const sample = samples.get(type)
      const event = sample?.event
      const check = connected && sample?.precise && cloud.checkFor(event)
      const result = check?.result
      const line = el('div', 'health-sample')
      line.dataset.type = type
      line.append(el('strong', '', name), el('time', '', event ? clock(event.date) : '—'))
      let title = event ? pick('已采集', 'Collected') :
        evicted.has(type) ? pick('已移出', 'Evicted') : pick('未观察到', 'Not observed')
      let tone = ''
      if (sample && !sample.precise) {
        title = pick('无法定位', 'No exact ID')
        errors.add('inexact')
      } else if (check?.href) {
        title = pick('已入库', 'Found')
        tone = 'good'
      } else if (event && connected && !check) {
        title = pick('不支持核验', 'Unsupported')
        errors.add('unsupported_event_type')
      } else if (result) {
        const code = result.status
        if (code !== 'checking') {
          errors.add(code)
          tone = 'warn'
        }
        title = {
          checking: pick('核验中', 'Checking'),
          not_found_yet: pick('暂未查到', 'Not found yet'),
          access_denied: pick('访问被拒绝', 'Access denied'),
          query_incomplete: pick('查询不完整', 'Incomplete'),
          rate_limited: pick('核验限流', 'Rate limited'),
          offline: pick('连接失败', 'Offline'),
          event_time_out_of_range: pick('超出时间范围', 'Out of range')
        }[code] || pick('无法确认', 'Unknown')
      }
      const value = el(check?.href ? 'a' : 'span', 'health-value ' + tone, title)
      if (result?.checkedAtMs) value.title = pick('核验于 ', 'Checked at ') + clock(result.checkedAtMs)
      if (check?.href) {
        value.href = check.href
        value.target = '_blank'
        value.rel = 'noopener noreferrer'
        value.setAttribute('aria-label', pick('查看原始事件', 'View event') + ' · ' + name)
        value.append(icon('external-link'))
      }
      line.append(value)
      if (check?.toggle) {
        checking ||= check.checking
        const action = check.checking ? pick('停止', 'Stop') : result ? pick('重试', 'Retry') : pick('核验', 'Check')
        const control = el('button', 'outline', action)
        control.type = 'button'
        control.setAttribute('aria-label', action + ' · ' + name)
        control.disabled = check.disabled
        control.onclick = check.toggle
        line.append(control)
        if (check.checking && result?.next) {
          line.append(el('small', '', pick('下次重试 ', 'Next retry ') + clock(result.next)))
        }
      }
      group.append(line)
    }
    let text = pick('已采集仅表示 SDK 接收了事件。请在控制台确认入库。',
      'Collected means the SDK accepted the event. Confirm ingestion in the console.')
    if (connection?.checking && !checking) {
      text = pick('另有一条 ' + debugTypes[connection.checking] + ' 正在核验，可在对应事件中停止。',
        'Another ' + debugTypes[connection.checking] + ' is being checked. Stop it on the event card.')
    } else if (connected) {
      text = pick('逐条核验。已入库仅指该样本在授权空间可查。', 'Check one at a time. Found applies only to that sample in the authorized workspace.')
    } else if (connection) {
      text = connection.action ? pick('正在更新授权状态…', 'Updating connection…') :
        pick('连接控制台后可逐条核验入库。', 'Connect to console to check individual samples.')
    } else if (cloud.enabled) {
      text = pick('识别到唯一已登记的上报站点后，才能连接核验。', 'Connect after a single registered intake is detected.')
    }
    group.append(el('p', 'hint', text))
    root.append(group)
    if (!samples.size) suggest('开始调试后触发点击或接口请求，再重新检查。未观察到事件也可能是尚未触发或未开启对应采集。',
      'Trigger a click or API request after starting debug, then recheck. Missing events may not have occurred or been enabled.')
    else {
      if (!samples.has('view')) suggest('View 可能在调试前就已生成。切换应用内页面，手动跟踪时请核对 startView。',
        'The view may predate debugging. Navigate within the app or check startView for manual tracking.')
      if (!samples.has('action')) suggest('未看到 Action 时，请点击业务按钮并稍候，检查 trackUserInteractions 或自定义操作埋点。',
        'For Action, click a button and wait briefly. Check trackUserInteractions or custom actions.')
      if (!samples.has('resource')) suggest('未看到 Resource 时，请触发 Fetch 或 XHR，并核对资源过滤规则。',
        'For Resource, trigger a Fetch or XHR request and review resource filters.')
    }
    for (const code of errors) {
      if (code === 'not_found_yet') suggest('数据入库可能有延迟。稍后重试仍查不到时，请核对授权空间、应用和数据访问范围。',
        'Ingestion can take time. If the event is still missing after a retry, verify the workspace, app and data access scope.')
      else if (code === 'access_denied') suggest('访问被拒绝。确认授权空间和应用是否正确，并检查账号的 RUM 查询权限。',
        'Access denied. Verify the workspace, application and RUM query permissions.')
      else if (code === 'rate_limited') suggest('云端核验被限流。等待冷却后再试，限流不代表上报失败。',
        'Wait for the check cooldown. This limit does not indicate an upload failure.')
      else if (code === 'query_incomplete') suggest('查询未完成，请稍后重试。当前无法判断该事件是否入库。',
        'The query was incomplete. Retry later to confirm ingestion.')
      else if (code === 'event_time_out_of_range') suggest('核对设备时钟，并选择最近发生的事件。', 'Check the device clock and select a recent event.')
      else if (code === 'invalid_token') suggest('授权已失效，请重新连接并确认工作空间。', 'Access expired. Reconnect and confirm the workspace.')
      else if (code === 'inexact') suggest('无法定位单条样本。请展开事件，核对事件 ID、发生时间和上报站点。',
        'Cannot identify the exact sample. Check its event ID, time and intake site on the event card.')
      else if (code === 'unsupported_event_type') suggest('当前授权不支持此类事件，请在控制台中手动查询。', 'This grant does not cover this event type. Check it in the console.')
      else if (code === 'offline') suggest('无法连接核验服务，请检查网络后重试。', 'Cannot reach the check service. Check connectivity and retry.')
      else if (code === 'changed') suggest('页面或应用已变化，请重新检查后再核验。', 'Page or application changed. Refresh the samples before checking.')
      else if (code === 'unavailable' || code === 'unsupported_capability') suggest('请核对应用 ID、站点登记和云端核验配置。', 'Verify the App ID, site registration and cloud check configuration.')
    }
  }

  // An optional diagnostic view must not interrupt the SDK reader or the
  // cloud state machine, even if the UI cannot be updated.
  function guarded(fn) {
    return value => {
      try { fn(value) } catch { ui.unavailable() }
    }
  }
  return { render: guarded(render), notify: guarded(notify) }
}
