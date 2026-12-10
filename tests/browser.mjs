import assert from 'node:assert/strict'
import { once } from 'node:events'
import { createServer } from 'node:http'
import { resolve } from 'node:path'
import test from 'node:test'
import { setTimeout as delay } from 'node:timers/promises'
import { chromium } from 'playwright'

const fixture = `<!doctype html><meta charset="utf-8">
<label>搜索条件<input id="search"></label>
<button id="echo">保存查询</button>
<button role="combobox" aria-label="选择工作空间">甲方保密工作空间</button>
<div role="option" aria-label="张三工作空间">张三工作空间</div>
<button id="save">保存</button>
<script>
  document.querySelector('#search').oninput = e => {
    document.querySelector('#echo').textContent = '保存 ' + e.target.value + ' 查询'
  }
  document.querySelector('#save').onclick = function saveOrder() {
    throw new Error('Save failed token=SYNTH_TOKEN password=SYNTH_PASS')
  }
  window.cachedFetch = window.fetch.bind(window)
  window.fetch = (url, init) => {
    if (url !== '/abort') return cachedFetch(url, init)
    const controller = new AbortController()
    const request = cachedFetch(url, { signal: controller.signal })
    request.abort = () => controller.abort()
    return request
  }
</script>`

function serve(req, res) {
  res.setHeader('Cache-Control', 'no-store')
  if (req.url === '/favicon.ico') return res.writeHead(204).end()
  if (req.url === '/orders') return res.writeHead(200, { 'Content-Type': 'text/html' }).end(fixture)
  const trace = req.headers['x-task'] || req.url.slice(1)
  res.setHeader('X-Trace-Id', trace)
  if (trace === 'pending') {
    res.writeHead(200, { 'Content-Type': 'text/event-stream' })
    return res.write(': ready\n\n') // Keep the body open until the test cancels it.
  }
  if (trace === 'xml') {
    res.writeHead(500, { 'Content-Type': 'application/xml' })
    return res.end('<error><token>SYNTH_XML</token><password>SYNTH_PASS</password></error>')
  }
  res.writeHead(500, { 'Content-Type': 'application/json' })
  const body = JSON.stringify({ message: trace + ' [已隐藏]', token: 'SYNTH_TOKEN' })
  // The uninstrumented request finishes first, while the second is still in flight.
  setTimeout(() => res.end(body), trace === 'B' ? 350 : 25)
}

test('Browser X-Ray in an isolated browser profile', async t => {
  const server = createServer(serve)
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
  const panel = await context.newPage()
  const errors = []
  panel.on('pageerror', error => errors.push(error.message))
  await panel.goto('chrome-extension://' + new URL(worker.url()).host + '/panel.html')
  const tabId = await panel.evaluate(async url => {
    const [tab] = await chrome.tabs.query({ url })
    await chrome.tabs.update(tab.id, { active: true })
    return tab.id
  }, site.url())
  async function send(type, fields = {}) {
    const result = await panel.evaluate(m => chrome.runtime.sendMessage(m), { type, origin, tabId, ...fields })
    assert.equal(result?.ok, true, result?.error)
    return result
  }
  async function record(trace) {
    const deadline = Date.now() + 8000
    while (Date.now() < deadline) {
      const { events } = await send('panel-state')
      const event = events.find(e => trace ? e.traceId === trace : e.kind === 'error')
      if (event) return event
      await delay(50)
    }
    assert.fail('No record for ' + (trace || 'JavaScript error'))
  }
  await send('set-site', { enabled: true, trailEnabled: true })
  await panel.locator('#language').selectOption('en')
  await panel.locator('html[lang=en] #save-snapshot').waitFor()

  await t.test('Fetch and XHR retain the correct body and hide secrets', async () => {
    await site.evaluate(() => fetch('/fetch').then(r => r.text()))
    await site.evaluate(() => {
      const xhr = new XMLHttpRequest()
      xhr.open('GET', '/xhr')
      xhr.send()
    })
    for (const trace of ['fetch', 'xhr']) {
      const event = await record(trace)
      assert.equal(event.status, 500)
      assert.ok(event.responseBody, event.responseReason)
      assert.equal(JSON.parse(event.responseBody).message, trace + ' [已隐藏]')
      assert.doesNotMatch(event.responseBody, /SYNTH_TOKEN/)
    }
  })

  await t.test('English preview and copy preserve literal response text', async () => {
    const { id } = await record('fetch')
    const row = panel.locator('.event[data-id="' + id + '"]')
    await row.evaluate(el => el.querySelectorAll('details').forEach(n => { n.open = true }))
    const preview = row.locator('.body-preview')
    await panel.evaluate(() => Object.defineProperty(navigator.clipboard, 'writeText', {
      value: async text => { window.copied = text }
    }))
    await preview.locator('.copy').evaluate(button => button.click())
    const text = await preview.locator('pre').textContent()
    assert.equal(JSON.parse(text).message, 'fetch [已隐藏]')
    assert.equal(await panel.evaluate(() => window.copied), text)
  })

  await t.test('concurrent cached and wrapped Fetch never swap response bodies', async () => {
    await site.evaluate(() => Promise.all([
      cachedFetch('/same', { headers: { 'X-Task': 'A' } }),
      fetch('/same', { headers: { 'X-Task': 'B' } })
    ].map(request => request.then(r => r.text()))))
    for (const trace of ['A', 'B']) {
      const event = await record(trace)
      if (event.responseBody) assert.equal(JSON.parse(event.responseBody).message, trace + ' [已隐藏]')
      else assert.ok(event.responseReason)
    }
    // A buffered response for B must not leak into a later unwrapped call.
    await site.evaluate(() => cachedFetch('/same', { headers: { 'X-Task': 'C' } }).then(r => r.text()))
    assert.equal((await record('C')).responseBody, undefined)
    await site.evaluate(() => fetch('/same', { headers: { 'X-Task': 'D' } }).then(r => r.text()))
    assert.equal(JSON.parse((await record('D')).responseBody).message, 'D [已隐藏]')
  })

  await t.test('page-provided Fetch cancellation still works', async () => {
    const result = await site.evaluate(async () => {
      const request = fetch('/abort')
      request.abort?.()
      return request.then(r => r.status, e => e.name)
    })
    assert.equal(result, 'AbortError')
  })

  await t.test('XML preview cannot expose credentials', async () => {
    await site.evaluate(() => fetch('/xml').then(r => r.text()))
    assert.doesNotMatch(JSON.stringify(await record('xml')), /SYNTH_XML|SYNTH_PASS/)
  })

  await site.locator('#search').fill('PrivateAtlas')
  for (const target of ['#echo', '[role=combobox]', '[role=option]', '#save']) await site.locator(target).click()
  const error = await record()
  const { id } = await send('save-snapshot', { page: null, note: 'Snapshot A', events: [error] })
  await t.test('typed text and custom dropdown values stay out of action names', () => {
    assert.ok(error.trail.some(step => step.action === 'input'))
    assert.ok(error.trail.some(step => step.label === '保存'))
    assert.doesNotMatch(JSON.stringify(error.trail), /PrivateAtlas|甲方保密|张三/)
  })
  await t.test('JS errors are redacted before live and default snapshot storage', async () => {
    // Read the raw row. get-snapshot also redacts legacy records on the way out.
    const saved = await panel.evaluate(async id => {
      const read = request => new Promise((resolve, reject) => {
        request.onsuccess = () => resolve(request.result)
        request.onerror = () => reject(request.error)
      })
      const db = await read(indexedDB.open('browser-x-ray'))
      const snapshot = await read(db.transaction('snapshots').objectStore('snapshots').get(id))
      db.close()
      return snapshot.events[0]
    }, id)
    for (const event of [error, saved]) {
      assert.match(event.message, /Save failed/)
      assert.match(event.stack, /saveOrder/)
      assert.doesNotMatch(JSON.stringify(event), /SYNTH_TOKEN|SYNTH_PASS/)
    }
    assert.equal(saved.trail, undefined)
  })

  await t.test('a same-task SPA navigation cannot move a request to the next page', async () => {
    await site.evaluate(() => {
      const request = fetch('/spa')
      history.pushState({}, '', '/confirmation')
      return request.then(r => r.text())
    })
    assert.equal((await record('spa')).page, '/orders')
  })

  await t.test('switching languages while saved snapshots load renders each snapshot once', async () => {
    await send('save-snapshot', { page: null, note: 'Snapshot B', events: [error] })
    // Hold only the first reply so the race is deterministic even on a fast IndexedDB.
    await panel.evaluate(() => {
      const send = chrome.runtime.sendMessage.bind(chrome.runtime)
      chrome.runtime.sendMessage = message => {
        const reply = send(message)
        if (message.type !== 'list-snapshots') return reply
        chrome.runtime.sendMessage = send
        return new Promise(resolve => { window.releaseHistory = () => resolve(reply) })
      }
      document.querySelector('#history-toggle').click()
    })
    await panel.locator('#language').selectOption('zh')
    await panel.locator('html[lang=zh-CN] #history').waitFor()
    await send('list-snapshots')
    await panel.evaluate(() => window.releaseHistory())
    const names = panel.locator('.open-snapshot strong')
    await names.first().waitFor()
    assert.deepEqual((await names.allTextContents()).sort(), ['Snapshot A', 'Snapshot B'])
  })

  await t.test('turning off trails and capture clears persisted in-flight data immediately', async t => {
    await site.locator('#echo').click()
    await site.evaluate(async () => { window.pending = await fetch('/pending') })
    t.after(() => site.evaluate(() => window.pending.body.cancel()))
    const pending = async () => new Map(await panel.evaluate(async () =>
      (await chrome.storage.session.get({ pendingRequests: [] })).pendingRequests))

    // Hold the stream for at least five seconds and wait for the actual storage write.
    await delay(5000)
    const deadline = Date.now() + 8000
    let entry
    do {
      entry = [...await pending()].find(([, request]) => request?.trace?.traceId === 'pending')
      if (!entry) await delay(100)
    } while (!entry && Date.now() < deadline)
    assert.ok(entry, 'stream was not persisted in pendingRequests')
    const [id, request] = entry
    assert.ok(request.context.trail?.length)
    await send('set-trail', { enabled: false })
    const afterTrail = (await pending()).get(id)?.context
    await send('set-site', { enabled: false })
    const afterSite = (await pending()).get(id)?.context
    assert.equal(afterTrail?.page, request.context.page)
    assert.deepEqual({ trail: afterTrail.trail, afterSite }, { trail: undefined, afterSite: undefined })
  })
  assert.deepEqual(errors, [])
})
