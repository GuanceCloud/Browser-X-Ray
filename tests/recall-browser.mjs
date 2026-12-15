import assert from 'node:assert/strict'
import { once } from 'node:events'
import { readFile } from 'node:fs/promises'
import { createServer } from 'node:http'
import { resolve } from 'node:path'
import test from 'node:test'
import { setTimeout as delay } from 'node:timers/promises'
import { chromium } from 'playwright'

const page = `<!doctype html><meta charset="utf-8">
<button id="find">查询订单</button>
<button id="reset">重置</button>
<script>
  document.querySelector('#find').onclick = () => {
    window.lookup = fetch('/lookup?filter=PRIVATE_FILTER', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ status: '已支付', page: 1, token: 'PRIVATE_POST_BODY' })
    }).then(r => r.json())
  }
</script>`

test('Request recall in an isolated browser profile', async t => {
  const server = createServer((req, res) => {
    const path = req.url.split('?')[0]
    res.setHeader('Cache-Control', 'no-store')
    if (path === '/favicon.ico') return res.writeHead(204).end()
    if (path === '/orders') return res.writeHead(200, { 'Content-Type': 'text/html' }).end(page)
    res.setHeader('X-Trace-Id', path.slice(1))
    res.setHeader('Content-Type', 'application/json')
    if (path === '/lookup') return server.emit('lookup', res)
    if (path.startsWith('/long-id')) return res.end('{"id":1796810696443123456}')
    if (path === '/failed') res.statusCode = 500
    if (path === '/oversize') return res.end(JSON.stringify({ data: 'x'.repeat(65536) }))
    res.end(JSON.stringify({ result: path, password: 'PRIVATE_PASSWORD' }))
  })
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  t.after(() => {
    server.close()
    server.closeAllConnections()
  })
  const origin = 'http://127.0.0.1:' + server.address().port
  const extension = resolve(process.env.XRAY_EXTENSION || '.')
  const executablePath = process.env.CHROME_PATH
  const context = await chromium.launchPersistentContext('', {
    ...(executablePath ? { executablePath } : { channel: 'chromium' }),
    ignoreDefaultArgs: ['--disable-extensions'],
    args: [
      '--disable-features=DisableLoadExtensionCommandLineSwitch,DisableDisableExtensionsExceptCommandLineSwitch,DisableExtensionsExceptCommandLineSwitch',
      '--disable-extensions-except=' + extension, '--load-extension=' + extension
    ]
  })
  t.after(() => context.close())
  context.setDefaultTimeout(8000)
  const worker = context.serviceWorkers()[0] || await context.waitForEvent('serviceworker')
  const site = context.pages()[0] || await context.newPage()
  await site.goto(origin + '/orders')
  const errors = []
  async function openPanel() {
    const panel = await context.newPage()
    panel.on('pageerror', error => errors.push(error.message))
    await panel.goto('chrome-extension://' + new URL(worker.url()).host + '/panel.html')
    await site.bringToFront()
    return panel
  }
  let panel = await openPanel()
  const tabId = await panel.evaluate(async url => (await chrome.tabs.query({ url }))[0].id, site.url())
  async function send(type, fields = {}) {
    const result = await panel.evaluate(m => chrome.runtime.sendMessage(m), { type, origin, tabId, ...fields })
    assert.equal(result?.ok, true, result?.error)
    return result
  }
  const state = () => send('panel-state', { includeRecall: true })
  const fetchPath = (path, options) => site.evaluate(([path, options]) => fetch(path, options).then(r => r.text()), [path, options])
  async function record(traceId) {
    const deadline = Date.now() + 8000
    while (Date.now() < deadline) {
      const item = (await state()).recallEvents.find(e => e.traceId === traceId)
      if (item) return item
      await delay(50)
    }
    assert.fail('Missing recalled request ' + traceId)
  }

  await send('set-site', { enabled: true, trailEnabled: true })
  assert.equal((await state()).recallEnabled, false)
  await fetchPath('/before')
  await send('set-recall', { enabled: true })
  assert.equal((await state()).queryEnabled, false)
  await panel.close()

  // Hold the response until a second trusted click. Only the first click
  // belongs to the request, even though both clicks precede completion.
  const incoming = once(server, 'lookup', { signal: AbortSignal.timeout(8000) })
  await site.locator('#find').click()
  const [reply] = await incoming
  await site.locator('#reset').click()
  reply.end(JSON.stringify({ result: 'OrderFound', data: 'x'.repeat(16000), token: 'PRIVATE_TOKEN' }))
  assert.equal((await site.evaluate(() => window.lookup)).token, 'PRIVATE_TOKEN')
  await site.evaluate(() => new Promise((resolve, reject) => {
    const xhr = new XMLHttpRequest()
    xhr.open('POST', '/save')
    xhr.onload = () => resolve(xhr.status)
    xhr.onerror = reject
    xhr.send(new URLSearchParams({ fulfillment: 'store-pickup', token: 'PRIVATE_FORM_TOKEN' }))
  }))
  await fetchPath('/failed', { method: 'POST', body: 'Retry delivery' })
  panel = await openPanel()
  const lookup = await record('lookup')
  const saved = await record('save')
  const failed = await record('failed')

  await t.test('the closed panel keeps responses and only actions preceding each request', async () => {
    assert.equal(lookup.status, 200)
    assert.equal(lookup.url, origin + '/lookup')
    assert.equal(lookup.method, 'POST')
    assert.equal(JSON.parse(lookup.requestBody).status, '已支付')
    assert.equal(JSON.parse(lookup.responseBody).data.length, 16000)
    assert.ok(lookup.trail.some(s => s.label === '查询订单'))
    assert.ok(!lookup.trail.some(s => s.label === '重置'))
    assert.ok(lookup.trail.every(s => s.timestamp <= lookup.startedAt))
    assert.equal(saved.method, 'POST')
    assert.match(saved.requestBody, /store-pickup/)
    assert.equal(JSON.parse(saved.responseBody).result, '/save')
    assert.ok(saved.trail.some(s => s.label === '重置'))
    assert.equal(failed.requestBody, 'Retry delivery')
    const { events, recallEvents } = await state()
    assert.deepEqual(events.map(e => e.traceId), ['failed'])
    assert.equal(events[0].requestBody, undefined)
    assert.deepEqual(recallEvents.map(e => e.traceId).sort(), ['failed', 'lookup', 'save'])
    assert.doesNotMatch(JSON.stringify({ events, recallEvents }), /PRIVATE_/)
  })

  await t.test('search by response, inspect actions and save just the filtered request body', async () => {
    await panel.locator('#recall-tab').click()
    const keyword = panel.locator('#keyword-filter')
    await keyword.fill('orderfound')
    const card = panel.locator('#recall-events .event[data-id="' + lookup.id + '"]')
    await card.waitFor()
    assert.equal(await panel.locator('#recall-events .event:visible').count(), 1)
    assert.match(await card.locator('.match-hint').textContent(), /响应正文|Response body/)
    if (!await card.locator('.record').evaluate(d => d.open)) await card.locator('.event-meta').click()
    for (const selector of ['.request-body', '.response', '.trail']) {
      const details = card.locator(selector)
      if (!await details.evaluate(d => d.open)) await details.locator('summary').click()
    }
    assert.ok(await card.locator('.request-body .step-count').textContent())
    assert.ok(await card.locator('.response .step-count').textContent())
    await card.locator('.trail').getByText(/查询订单/).first().waitFor()
    assert.match(await card.locator('.request-body pre').textContent(), /已支付/)
    assert.match(await card.locator('.response pre').textContent(), /OrderFound/)
    await panel.locator('#save-snapshot').click()
    const include = panel.locator('#include-request-body')
    await include.waitFor()
    assert.match(await panel.locator('#request-body-count').textContent(), /1/)
    assert.equal(await include.isChecked(), false)
    await include.check()
    assert.equal(await panel.locator('#include-responses').isChecked(), false)
    await panel.locator('#confirm-action').click()
    await panel.locator('#action-dialog').waitFor({ state: 'hidden' })
    const { snapshots } = await send('list-snapshots')
    assert.equal(snapshots.length, 1)
    assert.equal(snapshots[0].requestLabel, 'POST /lookup')
    const { snapshot } = await send('get-snapshot', { id: snapshots[0].id })
    assert.deepEqual(snapshot.events.map(e => e.traceId), ['lookup'])
    assert.equal(snapshot.events[0].requestBody, lookup.requestBody)
    assert.equal(snapshot.events[0].responseBody, undefined)
    assert.equal(snapshot.events[0].trail, undefined)
    await keyword.fill('')
    // Switch without scrolling the tab button into view first.
    await panel.setViewportSize({ width: 320, height: 600 })
    const offset = await panel.evaluate(() => {
      window.scrollTo(0, 225)
      const offset = window.scrollY
      document.querySelector('#incidents-tab').click()
      return offset
    })
    assert.ok(offset > 0)
    await panel.locator('#recall-tab').click()
    await card.waitFor()
    assert.equal(await card.locator('.record').evaluate(d => d.open), true)
    assert.equal(await card.locator('.response').evaluate(d => d.open), true)
    assert.equal(await panel.evaluate(() => window.scrollY), offset)
  })

  await t.test('incident time range, action search and exports use the same request selection', async () => {
    await panel.locator('#incidents-tab').click()
    await panel.locator('#events .failure .recall-action').click()
    await panel.locator('#recall-window').waitFor()
    await panel.locator('#recall-events .event').first().waitFor()
    await fetchPath('/later')
    const later = await record('later')
    const after = panel.locator('#recall-events [data-id="' + later.id + '"]')
    assert.equal(await after.count(), 0)
    await panel.locator('#recall-window').click()
    await after.waitFor()
    await panel.locator('#incidents-tab').click()
    await panel.locator('#events .failure .recall-action').click()
    await panel.locator('#recall-events .event').first().waitFor()
    await panel.locator('#type-filter [value=cancelled] + span').click()
    await panel.locator('#clear-window-btn').click()
    await after.waitFor()
    assert.equal(await panel.locator('#type-filter :checked').inputValue(), 'all')
    assert.equal(await panel.locator('#recall-window').isVisible(), false)
    const keyword = panel.locator('#keyword-filter')
    await keyword.fill('查询订单')
    const card = panel.locator('#recall-events [data-id="' + lookup.id + '"]')
    await card.waitFor()
    await keyword.fill('已支付')
    assert.equal(await panel.locator('#recall-events .event').count(), 1)
    async function report(include) {
      await panel.locator('#export-live').click()
      for (const id of ['include-request-body', 'include-responses', 'include-trail']) {
        const option = panel.locator('#' + id)
        assert.equal(await option.isChecked(), false)
        if (include) await option.check()
      }
      const [download] = await Promise.all([
        panel.waitForEvent('download'), panel.locator('#confirm-action').click()
      ])
      return readFile(await download.path(), 'utf8')
    }
    const plain = await report(false)
    assert.match(plain, /POST .*lookup/)
    assert.doesNotMatch(plain, /OrderFound|已支付|查询订单|PRIVATE_/)
    const detailed = await report(true)
    assert.match(detailed, /OrderFound/)
    assert.match(detailed, /已支付/)
    assert.match(detailed, /查询订单/)
    assert.match(detailed, /请求成功|Request succeeded/)
    assert.doesNotMatch(detailed, /PRIVATE_|请求失败|Request failed/)
    await keyword.fill('')
  })

  await t.test('PATCH and DELETE capture string bodies without consuming the page request', async () => {
    await fetchPath('/patch', {
      method: 'PATCH', headers: { 'Content-Type': 'application/merge-patch+json' },
      body: JSON.stringify({ quantity: 2, token: 'PRIVATE_PATCH' })
    })
    const patch = await record('patch')
    assert.equal(JSON.parse(patch.requestBody).quantity, 2)
    assert.equal(JSON.parse(patch.responseBody).result, '/patch')
    await site.evaluate(() => new Promise((resolve, reject) => {
      const xhr = new XMLHttpRequest()
      xhr.open('DELETE', '/delete')
      xhr.setRequestHeader('Content-Type', 'application/x-www-form-urlencoded')
      xhr.onload = () => resolve(xhr.status)
      xhr.onerror = reject
      xhr.send('sku=123&token=PRIVATE_DELETE')
    }))
    const removed = await record('delete')
    assert.match(removed.requestBody, /sku = 123/)
    assert.equal(JSON.parse(removed.responseBody).result, '/delete')
    assert.doesNotMatch(JSON.stringify([patch, removed]), /PRIVATE_/)
  })

  await t.test('long numeric IDs stay exact in raw JSON and are never guessed from a parsed XHR', async () => {
    const json = '{"id":1796810696443123456}'
    await fetchPath('/long-id', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: json })
    const item = await record('long-id')
    assert.match(item.requestBody, /1796810696443123456/)
    assert.match(item.responseBody, /1796810696443123456/)
    await site.evaluate(() => new Promise((resolve, reject) => {
      const xhr = new XMLHttpRequest()
      xhr.open('GET', '/long-id-parsed')
      xhr.responseType = 'json'
      xhr.onload = () => resolve(xhr.status)
      xhr.onerror = reject
      xhr.send()
    }))
    const parsed = await record('long-id-parsed')
    assert.equal(parsed.responseBody, undefined)
    assert.match(parsed.responseReason, /精度/)
  })

  await t.test('sensitive routes and oversized request bodies are skipped', async () => {
    await fetchPath('/login', { method: 'POST', body: 'PRIVATE_LOGIN' })
    await fetchPath('/large', { method: 'POST', body: 'PRIVATE_LARGE' + 'x'.repeat(16384) })
    await fetchPath('/profile', {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ user: 'PRIVATE_USER', password: 'PRIVATE_CREDENTIAL' })
    })
    await send('set-recall-query', { enabled: true })
    await fetchPath('/verify?pin=PRIVATE_PIN&smsCode=PRIVATE_SMS&status=pending', {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ user: 'PRIVATE_USER', verificationCode: 'PRIVATE_CODE' })
    })
    assert.equal((await record('verify')).query, 'status = pending')
    for (const id of ['login', 'large', 'profile', 'verify']) {
      const item = await record(id)
      assert.equal(item.requestBody, undefined)
      assert.equal(item.status, 200)
    }
  })

  await t.test('query values require opt-in and sensitive values never reach storage', async () => {
    await send('set-recall-query', { enabled: true })
    await fetchPath('/query?sort=recent&token=PRIVATE_QUERY&password=PRIVATE_PASSWORD')
    const item = await record('query')
    assert.match(item.query, /recent/)
    assert.equal(item.url, origin + '/query')
    await fetchPath('/oversize')
    const large = await record('oversize')
    assert.ok(large.responseReason)
    assert.equal(large.responseBody, undefined)
    const stored = await panel.evaluate(() => chrome.storage.session.get(null))
    assert.doesNotMatch(JSON.stringify(stored), /PRIVATE_/)
  })

  await t.test('only selected requests and explicitly included fields enter a snapshot', async () => {
    const query = await record('query')
    const selection = { page: null, recall: true, events: [lookup, query] }
    const plain = await send('save-snapshot', selection)
    const { snapshot } = await send('get-snapshot', { id: plain.id })
    assert.deepEqual(snapshot.events.map(e => e.traceId), ['lookup', 'query'])
    for (const item of snapshot.events) {
      assert.equal(item.requestBody, undefined)
      assert.equal(item.responseBody, undefined)
      assert.equal(item.trail, undefined)
      assert.equal(item.query, undefined)
    }
    const detailed = await send('save-snapshot', {
      ...selection, includeTrail: true, includeResponses: true, includeQuery: true, includeRequestBody: true
    })
    const { snapshot: copy } = await send('get-snapshot', { id: detailed.id })
    assert.equal(copy.events[0].requestBody, lookup.requestBody)
    assert.equal(copy.events[0].responseBody, lookup.responseBody)
    assert.deepEqual(copy.events[0].trail, lookup.trail)
    assert.equal(copy.events[1].query, query.query)
    assert.doesNotMatch(JSON.stringify(copy), /PRIVATE_/)
  })

  await t.test('pause, clear, opt-out and site removal respect the separate history', async () => {
    await send('set-paused', { paused: true })
    await fetchPath('/paused')
    await send('set-paused', { paused: false })
    await fetchPath('/resumed')
    await record('resumed')
    assert.ok(!(await state()).recallEvents.some(e => e.traceId === 'paused'))
    await send('clear-recall', { page: null, openedAt: Date.now() })
    assert.deepEqual((await state()).recallEvents, [])
    assert.deepEqual((await state()).events.map(e => e.traceId), ['failed'])
    await fetchPath('/after-clear')
    await record('after-clear')
    await send('set-recall', { enabled: false })
    await fetchPath('/off')
    await send('set-recall', { enabled: true })
    await fetchPath('/new')
    await record('new')
    assert.deepEqual((await state()).recallEvents.map(e => e.traceId), ['new'])
    await send('set-site', { enabled: false })
    await send('set-site', { enabled: true })
    assert.equal((await state()).recallEnabled, false)
    await send('set-recall', { enabled: true })
    assert.deepEqual((await state()).recallEvents, [])
  })

  const ids = { appId: 'test-app', sessionId: 'session-orders', viewId: 'view-list', actionId: 'action-query' }
  await t.test('Web RUM uses the initiating context for Fetch, XHR and page errors, even with the panel closed', async () => {
    assert.equal(lookup.rum, undefined)
    await panel.close()
    await site.evaluate(() => {
      window.ctx = {
        application: { id: 'test-app' }, session: { id: 'session-orders' },
        view: { id: 'view-list', url: 'https://site.invalid/?key=PRIVATE_RUM', name: 'PRIVATE_NAME' },
        userAction: { id: 'action-query' }, user: { id: 'PRIVATE_USER' }
      }
      window.DATAFLUX_RUM = {
        getInternalContext: () => window.ctx, sdkVersion: '3.3.24', isRecording: () => true,
        getInitConfiguration() { throw new Error('Do not read site secrets') }
      }
      const xhr = new XMLHttpRequest()
      xhr.open('GET', '/rum-xhr')
      xhr.send()
      fetch('/failed')
      window.ctx.view.id = 'view-detail'
      delete window.ctx.userAction
      setTimeout(() => { throw new Error('rum-error') }, 0)
      Promise.reject(new Error('rum-rejection'))
    })
    panel = await openPanel()
    await panel.selectOption('#language', 'en')
    await panel.locator('html[lang=en] #rum-diagnostics[data-status=linked]').waitFor()
    const failed = await record('failed')
    assert.deepEqual(failed.rum, ids)
    assert.deepEqual((await record('rum-xhr')).rum, ids)
    await panel.waitForFunction(() => document.querySelectorAll('#events .exception .rum').length === 2)
    const data = await state()
    assert.deepEqual(data.events.find(e => e.traceId === 'failed').rum, ids)
    for (const type of ['error', 'unhandledrejection']) {
      const error = data.events.find(e => e.errorType === type)
      assert.deepEqual(error.rum, { appId: ids.appId, sessionId: ids.sessionId, viewId: 'view-detail' })
    }
    assert.doesNotMatch(JSON.stringify(data), /PRIVATE_/)
  })

  await t.test('Web RUM diagnostics and per-event copies stay separate from summaries and optional exports', async () => {
    await panel.evaluate(() => Object.defineProperty(navigator.clipboard, 'writeText', {
      value: async text => { window.copied = text }
    }))
    const copied = () => panel.evaluate(() => window.copied)
    await panel.locator('#rum-diagnostics > summary').click()
    await panel.locator('#copy-rum-diagnostics').click()
    assert.match(await copied(), /3\.3\.24[\s\S]*Recording[\s\S]*view-detail/)
    await panel.locator('#rum-diagnostics > summary').click()
    const row = panel.locator('#events .event:has(.failure)')
    await row.locator('.rum summary').click()
    await row.locator('.copy-rum').click()
    for (const id of Object.values(ids)) assert.ok((await copied()).includes(id))
    await row.locator('.copy-incident').click()
    assert.doesNotMatch(await copied(), /session-orders|action-query/)
    await panel.locator('#recall-tab').click()
    await panel.fill('#keyword-filter', ids.actionId)
    await panel.locator('#recall-events .rum').first().waitFor({ state: 'attached' })
    assert.equal(await panel.locator('#recall-events .rum').count(), 2)
    for (const include of [true, false]) {
      await panel.click('#export-live')
      assert.equal(await panel.isChecked('#include-rum'), false)
      if (include) await panel.check('#include-rum')
      const [download] = await Promise.all([panel.waitForEvent('download'), panel.click('#confirm-action')])
      const md = await readFile(await download.path(), 'utf8')
      assert.equal(md.includes(ids.sessionId), include)
      assert.equal(md.includes(ids.actionId), include)
      assert.doesNotMatch(md, /PRIVATE_/)
    }
    await panel.click('#save-snapshot')
    assert.equal(await panel.isChecked('#include-rum'), false)
    await panel.check('#include-rum')
    await panel.fill('#snapshot-note', 'RUM snapshot')
    await panel.click('#confirm-action')
    await panel.locator('#action-dialog').waitFor({ state: 'hidden' })
    await panel.click('#history-toggle')
    await panel.locator('.open-snapshot').filter({ hasText: 'RUM snapshot' }).click()
    await panel.locator('#report-rum').waitFor()
    assert.equal(await panel.locator('#recall-events .rum').count(), 2)
    await panel.click('#copy-report')
    assert.doesNotMatch(await copied(), /session-orders/)
    await panel.check('#report-rum')
    await panel.click('#copy-report')
    assert.match(await copied(), /Web RUM Action ID: `action-query`/)
    await panel.click('#history-toggle')
    const plain = await send('save-snapshot', { page: null, events: (await state()).events })
    const { snapshot } = await send('get-snapshot', { id: plain.id })
    assert.ok(snapshot.events.every(e => !e.rum))
  })

  await t.test('concurrent requests can share a RUM view without guessing the action or response', async () => {
    await site.evaluate(() => {
      window.ctx.userAction = { id: 'same-click' }
      fetch('/same-click')
      fetch('/same-click')
      for (const action of ['first', 'second']) {
        window.ctx.userAction = { id: action }
        fetch('/shared')
      }
      fetch('/different-views')
      window.ctx.view.id = 'view-next'
      fetch('/different-views')
    })
    const view = { appId: ids.appId, sessionId: ids.sessionId, viewId: 'view-detail' }
    const expected = {
      'same-click': { ...view, actionId: 'same-click' },
      shared: view,
      'different-views': undefined
    }
    await panel.waitForFunction(async ({ tabId, traces }) => {
      const data = await chrome.runtime.sendMessage({ type: 'panel-state', tabId, includeRecall: true })
      return traces.every(trace => data.recallEvents.filter(e => e.traceId === trace).length === 2)
    }, { tabId, traces: Object.keys(expected) })
    for (const item of (await state()).recallEvents.filter(e => Object.hasOwn(expected, e.traceId))) {
      assert.deepEqual(item.rum, expected[item.traceId])
      assert.equal(item.responseBody, undefined)
    }
  })

  await t.test('missing, malformed and throwing SDKs cannot break requests or leak context', async () => {
    await site.evaluate(() => { window.ctx.view.id = 'private?token=PRIVATE_ID' })
    await fetchPath('/invalid-id')
    assert.equal((await record('invalid-id')).rum, undefined)
    await site.evaluate(() => { window.DATAFLUX_RUM.getInternalContext = () => { throw new Error('PRIVATE_ERROR') } })
    await fetchPath('/unavailable')
    assert.equal((await record('unavailable')).rum, undefined)
    await panel.click('#rum-diagnostics > summary')
    await panel.locator('#rum-diagnostics[data-status=detected]').waitFor()
    assert.equal(await panel.locator('#rum-result code').count(), 0)
    await site.evaluate(() => { delete window.DATAFLUX_RUM })
    await panel.click('#check-rum')
    await panel.locator('#settings-rum-slot [data-status=absent]').waitFor({ state: 'attached' })
    assert.doesNotMatch(JSON.stringify(await state()), /PRIVATE_/)
  })

  await t.test('late SDK initialization updates the panel and pause stops context reads', async () => {
    await site.evaluate(() => {
      window.ctx.view.id = 'view-late'
      window.rumReads = 0
      window.DATAFLUX_RUM = {
        getInternalContext() { window.rumReads++; return window.ctx },
        get version() { throw new Error('version unavailable') },
        isRecording: () => false
      }
    })
    await fetchPath('/failed')
    await panel.locator('#rum-slot [data-status=linked]').waitFor()
    assert.match(await panel.locator('#rum-result').textContent(), /view-late/)
    assert.match(await panel.locator('#rum-result').textContent(), /Not recording/)
    await panel.click('#pause-capture')
    await panel.locator('#rum-diagnostics').waitFor({ state: 'hidden' })
    const reads = await site.evaluate(() => window.rumReads)
    await fetchPath('/paused-rum')
    assert.equal(await site.evaluate(() => window.rumReads), reads)
    await panel.click('#pause-capture')
    await panel.locator('#rum-slot [data-status=linked]').waitFor()
  })
  assert.deepEqual(errors, [])
})
