import assert from 'node:assert/strict'
import { resolve } from 'node:path'
import test from 'node:test'
import { setTimeout as delay } from 'node:timers/promises'
import { chromium } from 'playwright'

test('only RUM guides on supported consoles detect the extension, with recording off', async t => {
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
  await context.route(/^https?:/, route => route.fulfill({ contentType: 'text/html', body: '<title>Console</title>' }))
  const worker = context.serviceWorkers()[0] || await context.waitForEvent('serviceworker')
  const scripts = () => worker.evaluate(async () => (await chrome.scripting.getRegisteredContentScripts()).map(s => s.id))
  for (let i = 0; i < 80 && !(await scripts()).length; i++) await delay(50)
  assert.deepEqual(await scripts(), ['xray-console-presence'])
  const page = context.pages()[0] || await context.newPage()
  const detected = (name = 'browser-xray:probe:v1') => page.evaluate(type =>
    !document.dispatchEvent(new Event(type, { cancelable: true })), name)
  for (const [url, expected] of [
    ['https://cn3-console.guance.com/zh/rum/list', true],
    ['https://testing-ft2x-saas.dataflux.cn/rum/setting?appId=web', true],
    ['https://customer.example/rum/viewer', false],
    ['https://console.guance.com/en/browser-xray/authorize', false],
    ['http://localhost:18763/login', false]
  ]) {
    await page.goto(url)
    assert.equal(await detected(), expected, url)
    assert.equal(await detected('guance:browser-xray:probe:v1'), expected, url)
  }
  await page.evaluate(() => history.pushState(null, '', '/rum/viewer/resource?appIds=web'))
  assert.equal(await detected(), true)
  await page.evaluate(() => history.pushState(null, '', '/rum/viewer-other'))
  assert.equal(await detected(), false)
  assert.deepEqual(await scripts(), ['xray-console-presence'])
  assert.deepEqual(await worker.evaluate(async () => (await chrome.storage.local.get('sites')).sites || {}), {})
})
