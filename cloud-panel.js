import { pick } from './i18n.js'
import { consoleLink } from './rum.js'
import { eventRequest, nextAttempt, sites } from './cloud-sites.js'

const label = (status, time) => ({
  checking: pick('正在核验…', 'Checking…'),
  found: pick('云端已查到', 'Event found'),
  not_found_yet: pick('暂未查到，可能有延迟或可见性限制。', 'Not found yet. Data may be delayed or restricted.'),
  invalid_token: pick('授权已失效，请重新连接。', 'Access expired. Please reconnect.'),
  access_denied: pick('无法访问，请核对空间、应用和查询权限。', 'Check the workspace, application and query permissions.'),
  rate_limited: pick('核验过于频繁，请稍后再试。', 'Too many checks. Try again later.'),
  event_time_out_of_range: pick('时间超出范围，请检查设备时钟。', 'Time out of range. Check your device clock.'),
  query_incomplete: pick('查询未完成，无法确认。', 'Incomplete query. The result is unknown.'),
  cancelled: pick('已取消连接。', 'Connection canceled.'),
  changed: pick('页面或应用已切换，请重新检测。', 'Page or application changed. Check again.'),
  busy: pick('请先完成已打开的授权。', 'Finish the open authorization first.'),
  offline: pick('无法连接，请检查网络后重试。', 'Check your connection and try again.'),
  disconnected: pick('本机已断开，云端授权最迟在到期时失效。', 'Disconnected locally. Remote access may last until expiry.'),
  disconnect_unknown: pick('未能确认本机已断开，核验已暂停。请重试。', 'Could not confirm disconnection. Checks are paused. Please retry.'),
  unsupported_event_type: pick('本站未开放此类事件核验。', 'This event type is unavailable on this site.'),
  waiting: pick(time + ' 重试', 'Retry at ' + time)
})[status] || pick('本站暂不可核验，仍可使用原有跳转。', 'Cloud checks are unavailable. Existing links still work.')

function node(tag, text, className = '') {
  const element = document.createElement(tag)
  element.textContent = text
  element.className = className
  return element
}

function button(text, action, disabled = false) {
  const control = node('button', text, 'outline')
  control.type = 'button'
  control.disabled = disabled
  control.addEventListener('click', action)
  return control
}

// A port lives only for one foreground operation. Closing the panel or leaving
// this document disconnects it even if an async response hasn't arrived.
function call(state, action, event) {
  return new Promise(resolve => {
    const port = chrome.runtime.connect({ name: 'xray-cloud' })
    // Local disconnects don't fire this end's onDisconnect. Settle the wait
    // explicitly and ignore any reply queued by a previous operation.
    const cancel = () => done({ error: 'changed' })
    state.cancel = cancel
    function done(result) {
      if (state.cancel !== cancel) return
      state.cancel = null
      port.disconnect()
      resolve(result)
    }
    port.onDisconnect.addListener(() => {
      void chrome.runtime.lastError
      done({ error: 'offline' })
    })
    port.onMessage.addListener(done)
    const { tabId, origin, owner, documentId, site, appId } = state.ctx
    port.postMessage({ action, ctx: { tabId, origin, owner, documentId, site, appId }, id: state.info?.id, event })
  }).catch(() => ({ error: 'offline' }))
}

export function cloudPanel(box, clock, onChange) {
  let state
  if (sites.length) chrome.runtime.onMessage.addListener(message => {
    if (message?.type === 'xray-grant-ended') grantEnded(state, message.id)
  })

  function grantEnded(s, id) {
    if (s !== state || !s?.info || s.info.id !== id) return
    if (!s.action) return install(s, null, 'invalid_token')
    // A new authorization owns the port now. Only retire the old grant.
    if (s.action === 'connect') {
      clearTimeout(s.expiry)
      s.info = null
      render(s)
    }
  }

  function canCheck(s, job) {
    return s.debug.events.includes(job.event) && eventRequest(job.event, s.ctx)
  }

  function stopRequest(s) {
    clearTimeout(s.retry)
    s.cancel?.()
    if (s.request && s.results.get(s.request.key)?.status === 'checking') s.results.delete(s.request.key)
    s.request = null
  }

  function resetChecks(s) {
    stopRequest(s)
    clearTimeout(s.cooldown)
    s.results.clear()
    s.blockedUntil = 0
  }

  function clear() {
    if (!state) return
    resetChecks(state)
    clearTimeout(state.expiry)
    const previous = state
    state = undefined
    renderRows(previous)
    box.replaceChildren()
    box.hidden = true
  }

  function render(s) {
    if (s !== state) return
    const { ctx, action } = s
    const info = action === 'disconnect' ? null : s.info
    const uncertain = s.notice === 'disconnect_unknown'
    const heading = node('div', '', 'cloud-heading')
    const title = info && !uncertain ? pick('已连接控制台', 'Console connected') : pick('云端核验', 'Cloud checks')
    heading.append(node('strong', title))
    if (uncertain) {
      heading.append(button(pick('重试断开', 'Retry disconnect'), () => change(s, 'disconnect')))
    } else if (info) {
      heading.append(button(pick('切换', 'Switch'), () => change(s, 'connect'), !!action))
      heading.append(button(pick('断开', 'Disconnect'), () => change(s, 'disconnect'), !!action))
    } else {
      const text = action === 'disconnect' ? pick('正在断开…', 'Disconnecting…') :
        action === 'connect' ? pick('等待授权…', 'Waiting…') : pick('连接控制台', 'Connect to console')
      heading.append(button(text, () => change(s, 'connect'), !!action))
    }
    box.replaceChildren(heading)
    box.classList.toggle('connected', !!info && !uncertain)
    if (info) {
      const where = node('p', info.workspaceName + ' · ' + info.appName, 'cloud-target')
      where.title = info.workspace
      box.append(where, node('p', new URL(ctx.site).host + ' · ' +
        pick(clock(info.expiresAtMs) + ' 到期', 'Until ' + clock(info.expiresAtMs))))
      if (s.saved && info.workspace !== s.saved) {
        box.append(node('p', pick('授权空间与跳转设置不同，原设置已保留。', 'Link settings use a different workspace and are unchanged.'), 'cloud-alert'))
      }
    } else {
      box.append(node('p', new URL(ctx.site).host + ' · ' + pick('只读 15 分钟，逐条确认是否可查。',
        'Read-only for 15 minutes. Check one event at a time.')))
    }
    if (s.notice) box.append(node('p', label(s.notice), 'cloud-alert'))
    box.hidden = false
    renderRows(s)
  }

  function renderRows(s) {
    for (const event of s.debug.events) {
      const row = event.card?.querySelector('.cloud-event')
      if (row) renderRow(row, event)
    }
    onChange?.()
  }

  function install(s, info, notice) {
    resetChecks(s)
    clearTimeout(s.expiry)
    if (info && info.expiresAtMs <= Date.now()) {
      info = null
      notice ||= 'invalid_token'
    }
    s.action = ''
    s.info = info
    s.notice = notice
    if (info) {
      s.expiry = setTimeout(() => grantEnded(s, info.id), Math.max(0, info.expiresAtMs - Date.now()))
    }
    render(s)
  }

  async function change(s, action) {
    if (s !== state || s.action) return
    resetChecks(s)
    s.action = action
    s.notice = ''
    render(s)
    const result = await call(s, action)
    if (s !== state) return
    if (action !== 'disconnect') return install(s, result.info ?? s.info, result.error)
    if (result.localCleared === true) return install(s, null, result.revoked ? '' : 'disconnected')
    // A lost reply does not establish whether the local grant was removed.
    const current = await call(s, 'status')
    if (s !== state || s.action !== action) return
    if (!current.error && !current.info) return install(s, null, 'disconnected')
    if (current.info && current.info.id !== s.info?.id) return install(s, current.info, 'changed')
    install(s, s.info, 'disconnect_unknown')
  }

  function update(debug, page, saved, relabel = false) {
    if (!sites.length) return
    const site = page?.console
    const ids = page?.ids
    if (!debug?.ready || !ids || page.documentId !== debug.documentId ||
        !sites.some(entry => entry.console === site)) return clear()
    if (state && state.debug === debug && state.ctx.appId === ids.appId && state.ctx.site === site) {
      const changed = state.ctx.viewId !== ids.viewId || state.ctx.sessionId !== ids.sessionId || saved !== state.saved
      Object.assign(state.ctx, { viewId: ids.viewId, sessionId: ids.sessionId })
      state.saved = saved
      const stale = state.request && !canCheck(state, state.request)
      if (stale) stopRequest(state)
      if (changed || relabel || stale) render(state)
      return
    }
    clear()
    const { tabId, origin, owner, documentId } = debug
    const { appId, sessionId, viewId } = ids
    const ctx = { tabId, origin, owner, documentId, site, appId, sessionId, viewId }
    state = { debug, ctx, saved, results: new Map() }
    void change(state, 'status')
  }

  // The health view and the event card share a single foreground job, result
  // cache, cooldown and grant. Reading either view never starts a check.
  function connection() {
    const s = state
    if (!s) return
    const connected = !!s.info && !s.action && s.notice !== 'disconnect_unknown' && s.info.expiresAtMs > Date.now()
    return {
      connected, action: s.action, notice: s.notice,
      checking: s.request?.event.type,
      workspaceDiffers: connected && !!s.saved && s.saved !== s.info.workspace
    }
  }

  function checkFor(event) {
    const s = state
    const info = s?.info
    if (!info || s.action === 'disconnect' || s.notice === 'disconnect_unknown' || info.expiresAtMs <= Date.now()) return
    const request = eventRequest(event, s.ctx)
    if (!request || !info.eventTypes.includes(request.eventType)) return
    const key = JSON.stringify(request)
    const result = s.results.get(key)
    const active = s.request?.key === key ? s.request : null
    if (result?.status === 'found') {
      return { result, href: consoleLink(s.ctx.site, info.workspace, event.ids, event.date, event.type) }
    }
    return {
      result, checking: !!active,
      disabled: !active && (!!s.request || !!s.action || s.blockedUntil > Date.now()),
      toggle() {
        if (s !== state || s.info !== info || s.action || s.notice === 'disconnect_unknown' ||
            info.expiresAtMs <= Date.now()) return
        if (active) {
          if (s.request !== active) return
          stopRequest(s)
          return renderRows(s)
        }
        if (s.request || s.blockedUntil > Date.now() || !s.debug.events.includes(event) ||
            s.results.get(key) !== result) return
        const job = s.request = { key, request, event, start: Date.now() }
        void run(s, job)
      }
    }
  }

  function renderRow(row, event) {
    row.hidden = true
    row.replaceChildren()
    const check = checkFor(event)
    if (!check) return
    row.hidden = false
    const { result, checking } = check
    if (result) {
      const text = node('span', label(result.status), result.status === 'found' ? 'cloud-found' : '')
      if (result.checkedAtMs) text.title = clock(result.checkedAtMs)
      row.append(text)
      if (checking && result.next) {
        row.append(node('span', label('waiting', clock(result.next))))
      }
      if (result.status === 'found') {
        text.append(' · ' + state.info.workspaceName)
        const link = node('a', pick('查看原始事件', 'View event'))
        link.target = '_blank'
        link.rel = 'noopener noreferrer'
        link.href = check.href
        row.append(link)
        return
      }
    }
    const text = checking ? pick('停止核验', 'Stop check') :
      result ? pick('重新核验', 'Check again') : pick('核验入库', 'Check event')
    row.append(button(text, check.toggle, check.disabled))
  }

  async function run(s, job) {
    const { key, request, start } = job
    if (s !== state || s.request !== job) return
    if (!canCheck(s, job)) {
      stopRequest(s)
      return renderRows(s)
    }
    s.results.set(key, { status: 'checking' })
    renderRows(s)
    const response = await call(s, 'check', request)
    if (s !== state || s.request !== job) return
    if (response.error === 'invalid_token') return install(s, null, 'invalid_token')
    const status = response.error || response.status
    const now = Date.now()
    let next
    if (status === 'rate_limited') {
      s.blockedUntil = now + response.retryAfter * 1000
      s.cooldown = setTimeout(() => { if (s === state) renderRows(s) }, s.blockedUntil - now + 5)
    }
    if (status === 'not_found_yet' || status === 'rate_limited') {
      // Timers may fire a fraction early. Don't schedule a used slot twice.
      next = nextAttempt(start, Math.max(now, job.scheduledAt ?? start), response.retryAfter)
    }
    if (next && next < s.info.expiresAtMs) {
      job.scheduledAt = next
      s.retry = setTimeout(() => run(s, job), next - now)
    } else s.request = null
    s.results.set(key, { status, checkedAtMs: response.checkedAtMs, next })
    if (s.results.size > 100) s.results.delete(s.results.keys().next().value)
    renderRows(s)
  }

  function addRow(body, event) {
    if (!sites.length) return
    const row = node('div', '', 'cloud-event')
    row.setAttribute('role', 'status')
    body.append(row)
    renderRow(row, event)
  }

  return { enabled: sites.length > 0, update, clear, addRow, connection, checkFor }
}
