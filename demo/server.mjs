import { randomBytes } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { createServer } from 'node:http'

const port = Number(process.env.PORT || 4173)
const traceId = '47af583f9e2f4a1bba1fbc8051537c69'
// Optional developer fixture. Keep the SDK out of the extension, and direct
// demo traffic exclusively to the loopback server, even on a connected laptop.
const sdk = process.env.XRAY_RUM_SDK && readFileSync(process.env.XRAY_RUM_SDK)
const rumDemo = sdk ? `<section class="rum">
  <strong>Web RUM 联调</strong> · 仅本机接收
  <p>在侧栏选择「RUM 调试」并开始调试，再操作下方的订单示例。这里只验证本地事件，不写入观测云。</p>
  <button id="action">自定义操作</button>
  <button id="filtered">触发 beforeSend 过滤</button>
  <button id="long">模拟长任务</button>
</section>
<script src="/dataflux-rum.js"></script>
<script>
  const rum = window.DATAFLUX_RUM
  rum.init({
    applicationId: 'xray-local', datakitOrigin: location.origin, service: 'orders-web',
    env: 'demo', version: '1.0', sessionSampleRate: 100, sessionReplaySampleRate: 0,
    sessionReplayOnErrorSampleRate: 0, trackUserInteractions: true, compressIntakeRequests: false,
    allowedTracingUrls: [location.origin + '/orders/'], tracingSampleRate: 100,
    beforeSend(event) {
      if (event.action?.target?.name === 'debug-filtered') return false
    }
  })
  rum.setGlobalContext({ module: 'orders' })
  document.querySelector('#action').onclick = () => rum.addAction('确认订单', { step: 'checkout', amount: 168 })
  document.querySelector('#filtered').onclick = () => rum.addAction('debug-filtered')
  document.querySelector('#long').onclick = () => {
    const start = performance.now()
    while (performance.now() - start < 125) {}
  }
</script>` : ''
const html = `<!doctype html>
<html lang="zh-CN"><meta charset="utf-8"><meta name="viewport" content="width=device-width">
<title>Browser X-Ray 本地测试</title>
<style>
  body { max-width: 36rem; padding: 2rem 1rem; margin: auto; font: 16px/1.6 system-ui, sans-serif; }
  button { font: inherit; padding: .4rem .8rem; margin: .25rem; cursor: pointer; }
  details { margin: 1rem 0; }
  summary { cursor: pointer; }
  label { display: block; margin: .5rem 0; }
  select, input { font: inherit; padding: .3rem; }
  .rum { padding: 1rem; background: #f1f3ff; border: 1px solid #d0d6ff; border-radius: 12px; color: #283579; }
</style>
<main><h1>Browser X-Ray 本地测试</h1>
${rumDemo}
${sdk ? '' : '<p>在扩展侧栏启用本站采集，关闭侧栏，然后点击下面的按钮。重新打开侧栏查看记录。</p>'}
<details>
  <summary>筛选</summary>
  <label>时间范围 <select id="range"><option>今天</option><option>最近 7 天</option></select></label>
  <label>搜索条件 <input type="search" id="search" autocomplete="off"></label>
  <p>开启操作轨迹后，试着选择时间、输入任意测试文字，再点击保存订单。此处的内容不会提交。</p>
</details>
<p>先开启「请求回溯」和操作轨迹，再点击查询，查看同一次操作发出的两个成功请求。</p>
<p><button id="lookup" data-guance-action-name="查询订单">查询订单</button> <output id="lookup-result"></output></p>
<button id="save" data-guance-action-name="保存订单">保存订单（HTTP 500）</button>
<button id="validate">校验订单（XHR 422）</button>
<button id="error">触发独立 JS 异常</button>
<button id="slow">发起慢请求（3.2 秒）</button>
<button id="abort">取消请求</button>
<p>切换路径后再次触发异常，检查侧栏中的页面分组。</p>
<button id="route">切换页面路径</button> <output id="path"></output></main>
<script>
  document.querySelector('#lookup').onclick = async () => {
    const orders = fetch('/orders/search?limit=20', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ status: '已支付', page: 1, token: 'demo-not-for-export' })
    }).then(response => response.json())
    const summary = new Promise((resolve, reject) => {
      const xhr = new XMLHttpRequest()
      xhr.open('GET', '/orders/summary')
      xhr.responseType = 'json'
      xhr.onload = () => resolve(xhr.response)
      xhr.onerror = () => reject(new Error('订单汇总失败'))
      xhr.send()
    })
    const [list, totals] = await Promise.all([orders, summary])
    document.querySelector('#lookup-result').textContent = '查到 ' + list.orders.length + ' 笔订单，合计 ¥' + totals.amount
  }
  document.querySelector('#save').addEventListener('click', async function saveOrder() {
    const response = await fetch('/orders/save', { method: 'POST' })
    if (!response.ok) {
      const error = new Error((await response.json()).message)
      error.traceId = response.headers.get('x-trace-id')
      throw error
    }
  })
  document.querySelector('#validate').onclick = () => {
    const xhr = new XMLHttpRequest()
    xhr.open('GET', '/orders/validate')
    xhr.send()
  }
  document.querySelector('#error').addEventListener('click', function renderOrder() {
    throw new Error('订单渲染失败')
  })
  document.querySelector('#slow').onclick = () => fetch('/orders/list')
  document.querySelector('#abort').onclick = () => {
    const controller = new AbortController()
    fetch('/orders/list', { signal: controller.signal }).catch(error => {
      if (error.name !== 'AbortError') throw error
    })
    setTimeout(() => controller.abort(), 150)
  }
  const path = document.querySelector('#path')
  path.textContent = location.pathname
  window.onpopstate = () => { path.textContent = location.pathname }
  document.querySelector('#route').onclick = () => {
    history.pushState({}, '', location.pathname === '/' ? '/orders' : '/')
    path.textContent = location.pathname
  }
</script></html>`

const server = createServer((req, res) => {
  res.setHeader('Cache-Control', 'no-store')
  if (sdk && req.url === '/dataflux-rum.js') {
    res.writeHead(200, { 'Content-Type': 'application/javascript' })
    return res.end(sdk)
  }
  if (sdk && req.url.startsWith('/v1/')) {
    req.resume()
    res.writeHead(200, { 'Content-Type': 'application/json' })
    return res.end('{}')
  }
  if ((req.method === 'POST' && req.url === '/orders/search?limit=20') ||
      (req.method === 'GET' && req.url === '/orders/summary')) {
    const data = req.url === '/orders/summary'
      ? { message: '订单汇总', count: 2, amount: 168 }
      : { message: '查询成功', orders: [{ id: 'A1001', status: '已付款', amount: 99 }, { id: 'A1002', status: '已发货', amount: 69 }] }
    res.writeHead(200, { 'X-Trace-Id': randomBytes(16).toString('hex'), 'Content-Type': 'application/json; charset=UTF-8' })
    res.end(JSON.stringify({ ...data, token: 'demo-only' }))
  } else if (req.url === '/orders/save' && req.method === 'POST') {
    res.writeHead(500, { 'X-Trace-Id': traceId, 'Content-Type': 'application/json; charset=UTF-8' })
    res.end(JSON.stringify({ code: 'ORDER_SAVE_FAILED', message: '订单保存失败', token: 'demo-only' }))
  } else if (req.url === '/orders/validate') {
    res.writeHead(422, { 'Content-Type': 'text/plain; charset=UTF-8' })
    res.end('缺少必填字段：收货地址')
  } else if (req.url === '/orders/list') {
    setTimeout(() => {
      res.writeHead(200, { 'X-Trace-Id': traceId })
      res.end('[]')
    }, 3200)
  } else if (req.url === '/' || req.url === '/orders') {
    res.writeHead(200, { 'Content-Type': 'text/html; charset=UTF-8' })
    res.end(html)
  } else {
    res.writeHead(req.url === '/favicon.ico' ? 204 : 404)
    res.end()
  }
}).listen(port, '127.0.0.1', () => {
  console.log('Browser X-Ray 本地测试：http://127.0.0.1:' + server.address().port)
})
