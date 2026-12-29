import assert from 'node:assert/strict'
import test from 'node:test'
import { setImmediate } from 'node:timers/promises'
import { sites } from '../cloud-sites.js'

// Just the DOM operations used by the cloud box, including event visibility.
class Element {
  children = []
  classList = { toggle() {} }
  replaceChildren(...nodes) { this.children = nodes }
  append(...nodes) { this.children.push(...nodes) }
  addEventListener(name, action) { this[name] = action }
  setAttribute() {}
}

const info = {
  id: 'first', appName: 'Shop', workspaceName: 'A', workspace: 'wksp_a',
  expiresAtMs: Date.now() + 60000, eventTypes: ['view']
}

async function mounted(t, ...replies) {
  t.mock.timers.enable({ apis: ['Date', 'setTimeout'], now: info.expiresAtMs - 60000 })
  const site = 'https://console.example.test'
  sites.push({ console: site, intakes: ['https://intake.example.test'] })
  t.after(() => {
    sites.length = 0
    delete globalThis.chrome
    delete globalThis.document
    delete globalThis.NodeFilter
  })
  globalThis.NodeFilter = { SHOW_TEXT: 4 }
  globalThis.document = {
    createElement: () => new Element(), createTreeWalker: () => ({ nextNode: () => false }),
    querySelectorAll: () => []
  }
  const actions = []
  let notify
  replies.unshift({ info })
  globalThis.chrome = { runtime: {
    onMessage: { addListener(fn) { notify = fn } },
    connect() {
      let message, close
      return {
        onMessage: { addListener(fn) { message = fn } },
        onDisconnect: { addListener(fn) { close = fn } },
        disconnect() { this.closed = true },
        postMessage({ action, id }) {
          actions.push([action, id])
          const reply = replies.shift()
          if (typeof reply === 'function') reply(message, this)
          else queueMicrotask(() => reply ? message(reply) : close())
        }
      }
    }
  } }
  const { cloudPanel } = await import('../cloud-panel.js')
  const box = new Element()
  const panel = cloudPanel(box, () => '12:00')
  t.after(panel.clear)
  const ids = { appId: 'shop', sessionId: 'session', viewId: 'view' }
  const debug = { ready: true, documentId: 'doc', events: [] }
  function add(ids) {
    const row = new Element()
    debug.events.unshift({ type: 'view', ids, date: Date.now(), card: { querySelector: () => row } })
    return row
  }
  const row = add(ids)
  const update = () => panel.update(debug, { ids: debug.events[0].ids, console: site, documentId: 'doc' })
  update()
  await setImmediate()
  const button = () => box.children[0].children.at(-1)
  assert.equal(button().textContent, '断开')
  assert.equal(row.hidden, false)
  return { actions, button, row, box, debug, ids, add, update, notify, site, panel,
    notice: () => box.children.find(n => n.className === 'cloud-alert')?.textContent }
}

async function connected(t, ...replies) {
  const p = await mounted(t, ...replies)
  await p.button().click()
  return p
}

test('lost disconnect reply and unavailable status pause checks until a confirmed retry', async t => {
  const p = await connected(t, null, null, { localCleared: true, revoked: true })
  assert.match(p.notice(), /未能确认.*暂停/)
  assert.equal(p.button().textContent, '重试断开')
  assert.equal(p.row.hidden, true)
  await p.button().click()
  assert.equal(p.button().textContent, '连接控制台')
  assert.equal(p.notice(), undefined)
  assert.deepEqual(p.actions, [['status', undefined], ['disconnect', 'first'], ['status', 'first'], ['disconnect', 'first']])
})

test('failed local deletion leaves a retry and does not offer event checks', async t => {
  const p = await connected(t, { error: 'offline' }, { info })
  assert.equal(p.button().textContent, '重试断开')
  assert.match(p.notice(), /未能确认/)
  assert.equal(p.row.hidden, true)
})

test('lost reply only confirms local disconnection after a successful empty status', async t => {
  const p = await connected(t, null, {})
  assert.equal(p.button().textContent, '连接控制台')
  assert.match(p.notice(), /本机已断开.*到期/)
})

test('failed remote revocation with confirmed local removal is reported separately', async t => {
  const p = await connected(t, { localCleared: true, revoked: false })
  assert.equal(p.actions.length, 2)
  assert.match(p.notice(), /本机已断开.*到期/)
})

test('a replacement grant is preserved when a disconnect races with another window', async t => {
  const p = await connected(t, { error: 'changed' }, { info: { ...info, id: 'new' } })
  assert.equal(p.actions.length, 3)
  assert.equal(p.button().textContent, '断开')
  assert.equal(p.row.hidden, false)
})

test('a view change cancels retries for events whose site depended on that view', async t => {
  const p = await mounted(t, { status: 'not_found_yet' }, { status: 'found' })
  p.row.children.at(-1).click()
  await setImmediate()
  assert.equal(p.row.children.at(-1).textContent, '停止核验')
  const next = p.add({ ...p.ids, viewId: 'next' })
  p.update()
  assert.equal(p.row.hidden, true)
  assert.equal(next.children.at(-1).disabled, false)
  t.mock.timers.tick(45001)
  await setImmediate()
  assert.equal(p.actions.length, 2)
  next.children.at(-1).click()
  await setImmediate()
  assert.equal(next.children[0].className, 'cloud-found')
})

test('a session change releases a pending check and ignores a late result', async t => {
  let reply, request
  const p = await mounted(t, (send, port) => { reply = send; request = port })
  p.row.children.at(-1).click()
  const next = p.add({ ...p.ids, sessionId: 'other' })
  p.update()
  assert.equal(request.closed, true)
  assert.equal(next.children.at(-1).disabled, false)
  reply({ status: 'found' })
  await setImmediate()
  p.debug.events.shift()
  p.update()
  assert.equal(p.row.children.length, 1)
  assert.equal(p.row.children[0].textContent, '核验入库')
})

test('known-site events stay checkable across SPA views and stop when evicted', async t => {
  const p = await mounted(t, { status: 'not_found_yet' }, { status: 'not_found_yet' })
  p.ids.site = p.site
  p.row.children.at(-1).click()
  await setImmediate()
  const next = p.add({ ...p.ids, viewId: 'next' })
  p.update()
  assert.equal(p.row.children.at(-1).textContent, '停止核验')
  t.mock.timers.tick(15000)
  await setImmediate()
  assert.equal(p.actions.length, 3)
  p.debug.events.pop()
  p.update()
  assert.equal(next.children.at(-1).disabled, false)
  t.mock.timers.tick(30001)
  await setImmediate()
  assert.equal(p.actions.length, 3)
})

test('stopping a stale check retains the rate limit for the next event', async t => {
  const p = await mounted(t, { status: 'rate_limited', retryAfter: 10 })
  p.row.children.at(-1).click()
  await setImmediate()
  const next = p.add({ ...p.ids, viewId: 'next' })
  p.update()
  assert.equal(next.children.at(-1).disabled, true)
  t.mock.timers.tick(10010)
  assert.equal(next.children.at(-1).disabled, false)
  t.mock.timers.tick(5000)
  await setImmediate()
  assert.equal(p.actions.length, 2)
})

test('a scheduled retry rechecks eligibility even before the next panel update', async t => {
  const p = await mounted(t, { status: 'not_found_yet' })
  p.row.children.at(-1).click()
  await setImmediate()
  p.debug.events.splice(0)
  const next = p.add({ ...p.ids, site: p.site, viewId: 'next' })
  t.mock.timers.tick(15000)
  await setImmediate()
  assert.equal(p.actions.length, 2)
  assert.equal(next.children.at(-1).disabled, false)
})

test('switching workspaces survives expiry of the previous grant', async t => {
  let reply, request
  const p = await mounted(t, (send, port) => { reply = send; request = port })
  const switching = p.box.children[0].children[1].click()
  t.mock.timers.tick(60001)
  assert.equal(p.row.hidden, true)
  assert.equal(p.button().textContent, '等待授权…')
  assert.notEqual(request.closed, true)
  reply({ info: { ...info, id: 'second', workspaceName: 'B', expiresAtMs: Date.now() + 60000 } })
  await switching
  p.notify({ type: 'xray-grant-ended', id: info.id })
  assert.equal(p.box.children[1].textContent, 'B · Shop')
  assert.equal(p.row.hidden, false)
})

test('canceling a switch restores only a still-valid grant', async t => {
  let reply
  const p = await mounted(t, { error: 'cancelled' }, send => { reply = send })
  await p.box.children[0].children[1].click()
  assert.equal(p.row.hidden, false)
  const switching = p.box.children[0].children[1].click()
  p.notify({ type: 'xray-grant-ended', id: info.id })
  reply({ error: 'cancelled' })
  await switching
  assert.equal(p.row.hidden, true)
  assert.equal(p.button().textContent, '连接控制台')
})

test('late switch cancellation cannot restore an expired grant before its timer runs', async t => {
  let reply
  const p = await mounted(t, send => { reply = send })
  const switching = p.box.children[0].children[1].click()
  t.mock.timers.setTime(info.expiresAtMs + 1)
  reply({ error: 'cancelled' })
  await switching
  assert.equal(p.row.hidden, true)
  assert.equal(p.button().textContent, '连接控制台')
})

test('a health sample and its card use the same foreground check, link, retry and stop action', async t => {
  const p = await mounted(t, { status: 'not_found_yet' }, { status: 'found', checkedAtMs: Date.now() })
  const sample = p.debug.events[0]
  const inspect = () => p.panel.checkFor(sample)
  const original = inspect()
  assert.equal(inspect().result, undefined)
  assert.equal(p.actions.length, 1)
  original.toggle()
  await setImmediate()
  assert.equal(inspect().result.status, 'not_found_yet')
  assert.equal(p.row.children.at(-1).textContent, '停止核验')
  const stop = inspect().toggle
  p.row.children.at(-1).click()
  t.mock.timers.tick(15001)
  await setImmediate()
  assert.equal(p.actions.length, 2)
  p.row.children.at(-1).click()
  stop()
  await setImmediate()
  assert.equal(inspect().result.status, 'found')
  assert.equal(inspect().href, p.row.children[1].href)
  assert.equal(inspect().toggle, undefined)
  original.toggle()
  assert.equal(p.actions.length, 3)
})

test('sample controls cannot reuse an evicted event, a previous grant or an elapsed grant', async t => {
  const p = await mounted(t, { info: { ...info, id: 'replacement', workspace: 'wksp_b' } })
  const sample = p.debug.events[0]
  const stale = p.panel.checkFor(sample)
  p.debug.events.length = 0
  stale.toggle()
  assert.equal(p.actions.length, 1)
  p.debug.events.push(sample)
  await p.box.children[0].children[1].click()
  stale.toggle()
  assert.equal(p.actions.length, 2)
  p.panel.update(p.debug, { ids: p.ids, console: p.site, documentId: 'doc' }, 'wksp_a')
  const summary = p.panel.connection()
  assert.equal(summary.workspaceDiffers, true)
  assert.equal(summary.connected, true)
  assert.doesNotMatch(JSON.stringify(summary), /wksp_|replacement/)
  const expired = p.panel.checkFor(sample)
  t.mock.timers.setTime(info.expiresAtMs + 1)
  expired.toggle()
  assert.equal(p.panel.connection().connected, false)
  assert.equal(p.panel.checkFor(sample), undefined)
  assert.equal(p.actions.length, 2)
  p.panel.clear()
  assert.equal(p.panel.connection(), undefined)
})

test('health checks obey the card cooldown and expose no action after access expires', async t => {
  const p = await mounted(t, { status: 'rate_limited', retryAfter: 10 }, { error: 'invalid_token' })
  const sample = () => p.panel.checkFor(p.debug.events[0])
  sample().toggle()
  await setImmediate()
  assert.equal(sample().checking, true)
  assert.equal(sample().result.status, 'rate_limited')
  sample().toggle()
  assert.equal(sample().disabled, true)
  sample().toggle()
  assert.equal(p.actions.length, 2)
  t.mock.timers.tick(10010)
  assert.equal(sample().disabled, false)
  sample().toggle()
  await setImmediate()
  assert.equal(sample(), undefined)
  assert.equal(p.row.hidden, true)
  assert.equal(p.panel.connection().notice, 'invalid_token')
  assert.equal(p.actions.length, 3)
})
