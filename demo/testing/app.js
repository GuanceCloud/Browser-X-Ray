import { datafluxRum } from '@cloudcare/browser-rum'

datafluxRum.init({
  applicationId: TEST_APP_ID,
  site: TEST_SITE,
  clientToken: TEST_CLIENT_TOKEN,
  env: 'production',
  version: '1.0.0',
  service: 'browser',
  sessionSampleRate: 100,
  sessionReplaySampleRate: 70,
  compressIntakeRequests: true,
  trackUserInteractions: true,
  traceType: 'w3c_traceparent',
  allowedTracingOrigins: ['https://api.example.com', /https:\/\/.*\.my-api-domain\.com/]
})
datafluxRum.startSessionReplayRecording()

const $ = selector => document.querySelector(selector)
$('#application-id').textContent = TEST_APP_ID
const state = $('#sdk')
if (datafluxRum.getInternalContext()?.application?.id === TEST_APP_ID) {
  state.textContent = 'SDK 已启动'
  state.classList.add('ready')
}
const time = () => new Date().toLocaleTimeString('zh-CN', { hour12: false })
new PerformanceObserver(list => {
  for (const entry of list.getEntries()) {
    const url = new URL(entry.name)
    if (url.origin === TEST_SITE && /\/v1\/write\/rum\/?$/.test(url.pathname)) {
      const code = entry.responseStatus
      state.textContent = 'RUM ' + (code ? 'HTTP ' + code : '已发起上报') + ' · ' + time()
      state.classList.toggle('ready', !code || code < 400)
    }
  }
}).observe({ type: 'resource', buffered: true })

let orders = []
let filter = '全部'
const notice = (message, bad = false) => {
  $('#result').textContent = time() + '　' + message
  $('#result').classList.toggle('bad', bad)
}

async function request(path = '', method = 'GET') {
  const response = await fetch('/api/orders' + path, { method })
  const body = await response.json()
  if (!response.ok) throw Error('HTTP ' + response.status + ' · ' + body.message)
  return body
}

function render() {
  const visible = orders.filter(order => filter === '全部' || order.status === filter)
  $('#total').textContent = orders.length
  $('#orders').replaceChildren(...visible.map(order => {
    const row = $('#row').content.cloneNode(true)
    const { id, item, count, price, status } = order
    const button = row.querySelector('button')
    for (const [name, text] of Object.entries({ id: '#' + id, item, count: '× ' + count, price: '¥' + price * count, status })) {
      row.querySelector('.' + name).textContent = text
    }
    row.querySelector('.status').dataset.status = status
    if (status === '已完成') button.remove()
    else {
      button.textContent = status === '制作中' ? '出餐' : '确认取餐'
      button.onclick = () => run(async () => {
        const next = await request('/' + id + '/advance', 'POST')
        Object.assign(order, next)
        render()
        notice('订单 #' + id + ' 已更新为「' + next.status + '」')
      })
    }
    return row
  }))
  $('#empty').hidden = visible.length > 0
}

let busy = false
async function run(operation) {
  if (busy) return
  busy = true
  try { await operation() }
  catch (error) { notice(error.message, true) }
  finally { busy = false }
}

function refresh() {
  return run(async () => {
    orders = await request()
    render()
    notice('查询成功，共 ' + orders.length + ' 笔订单')
  })
}
function select(value) {
  filter = value
  for (const button of document.querySelectorAll('#filters button')) {
    button.setAttribute('aria-pressed', button.textContent === filter)
  }
  render()
}
for (const button of document.querySelectorAll('#filters button')) button.onclick = () => select(button.textContent)
$('#search').onclick = refresh
$('#create').onclick = () => run(async () => {
  const order = await request('', 'POST')
  orders = [order, ...orders].slice(0, 30)
  select('全部')
  notice('已创建订单 #' + order.id + ' · ' + order.item)
})
$('#coupon').onclick = () => run(async () => {
  const result = await request('/coupon', 'POST')
  notice('HTTP 200 · ' + result.message, !result.success)
})
$('#checkout').onclick = () => run(() => request('/checkout', 'POST'))
$('#error').onclick = function renderReceipt() {
  notice('模拟小票渲染异常，订单未变更', true)
  throw new TypeError('Testing 订单示例 · 小票模板缺少商品明细')
}
$('#report').onclick = () => {
  // Only this explicit demo action creates a bounded main-thread task.
  const begin = performance.now()
  while (performance.now() - begin < 120) { /* simulate report generation */ }
  notice('模拟报表已生成，主线程耗时 ' + Math.round(performance.now() - begin) + ' ms')
}
refresh()
