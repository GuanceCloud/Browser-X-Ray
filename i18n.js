// Keep the original labels as the Chinese source. Only localize extension
// strings, never page text, stack traces, notes or an inspected response.
const english = {
  'Browser X-Ray · 现场记录': 'Browser X-Ray · Records',
  '界面语言': 'Language',
  '跟随浏览器': 'Browser default',
  '已保存': 'Saved',
  '返回实时': 'Back to live',
  '站点设置': 'Site settings',
  '读取中': 'Loading',
  '正在读取标签页…': 'Reading tab…',
  '同时记录操作轨迹': 'Include recent actions',
  '仅记录页面路径和控件名称，不记录输入内容。保留最近 60 秒内的 20 步。': 'Keep up to 20 steps from the last 60 seconds. Records page paths and control names, never what you type.',
  '启用本站采集': 'Enable for this site',
  '本站采集': 'Capture on this site',
  '自动采集本站的失败和慢请求，包含跨域接口。': 'Capture failed and slow requests, including cross-origin API calls.',
  '记录本站操作轨迹': 'Record actions on this site',
  '记录出错前 60 秒内的页面路径和控件名称，最多 20 步。不记录输入内容，关闭后停止记录新操作。': 'Keep up to 20 steps in the 60 seconds before a failure. Only page paths and control names are recorded. Turn off to stop recording new actions.',
  '失败响应仅在本次会话中预览。保存现场时可选择附带正文。': 'Response previews last for this session. You can include them when saving a snapshot.',
  '停用本站采集': 'Disable for this site',
  '已保存现场': 'Saved snapshots',
  '现场只保存在本机，7 天后自动删除。': 'Snapshots are stored on this device and expire after 7 days.',
  '暂无已保存现场。': 'No saved snapshots yet.',
  '返回列表': 'Back to list',
  '删除现场': 'Delete snapshot',
  '页面': 'Page',
  '记录类型': 'Record type',
  '全部': 'All',
  '请求失败': 'Request failed',
  '失败': 'Failed',
  'JS 异常': 'JavaScript error',
  '异常': 'Errors',
  '耗时至少 3 秒': 'At least 3 seconds',
  '慢请求': 'Slow',
  '请求取消': 'Canceled requests',
  '取消': 'Cancel',
  '现场记录': 'Records',
  '清空记录': 'Clear records',
  '保存现场': 'Save snapshot',
  '正在读取记录…': 'Loading records…',
  '查看全部记录': 'Show all records',
  '备注（选填）': 'Note (optional)',
  '例如，订单保存失败': 'For example, order failed to save',
  '同时保存操作轨迹': 'Include recent actions',
  '包含出错前的页面路径和控件名称': 'Includes page paths and control names before the error',
  '同时保存响应正文': 'Include response bodies',
  '脱敏后仍可能包含业务信息': 'Redacted responses may still contain sensitive data.',

  '采集中': 'Capturing',
  '已暂停': 'Paused',
  '未采集': 'Off',
  '继续采集': 'Resume capture',
  '暂停采集': 'Pause capture',
  '当前页面不可用': 'Page unavailable',
  '全部页面': 'All pages',
  '跟随当前页': 'Follow current page',
  '请打开 HTTP 或 HTTPS 网页。': 'Open an HTTP or HTTPS page to start.',
  '启用后自动记录本站的失败请求、慢请求和页面异常，包括跨域接口请求。': 'Enable capture to see failed requests, slow requests and JavaScript errors, including failures in cross-origin API calls.',
  '采集已暂停。继续采集后可记录新事件。': 'Capture is paused. Resume to record new events.',
  '请重现刚才的操作。如果异常发生在页面加载时，请刷新一次。': 'Repeat the action that caused the problem. For errors during page load, refresh the page once.',
  '已开始采集。捕获页面加载阶段的异常时，请刷新一次。': 'Capture started. Refresh once to capture errors during page load.',
  '已开启本站操作轨迹。': 'Recording actions on this site.',
  '已停止记录新操作。': 'Stopped recording new actions.',
  '已暂停当前标签页的采集。': 'Capture paused in this tab.',
  '已继续采集。': 'Capture resumed.',
  '已切换到「全部」，显示关联记录。': 'Switched to All to show the related record.',
  '已删除现场。': 'Snapshot deleted.',
  '关闭提示': 'Dismiss',
  '全局设置': 'Global settings',
  '慢请求阈值': 'Slow request threshold',
  '1 秒': '1s',
  '3 秒': '3s',
  '5 秒': '5s',
  '10 秒': '10s',
  '已启用站点': 'Enabled sites',
  '暂无已启用的站点。': 'No enabled sites.',
  '复制当前筛选结果的报告': 'Copy report for filtered records',
  '将当前筛选结果导出为 Markdown': 'Export filtered records as Markdown',
  '导出 Markdown': 'Export Markdown',
  '编辑备注': 'Edit note',
  '保存': 'Save',
  '搜索路径、状态码、Trace ID 或报错…': 'Search path, status, Trace ID, or error…',
  '搜索记录': 'Search records',
  '清除搜索': 'Clear search',
  '刷新当前页': 'Reload page',
  '含轨迹': 'Actions on',
  '无轨迹': 'Actions off',
  '轨迹': 'Actions',
  '点击关闭操作轨迹': 'Click to turn off action recording',
  '点击开启操作轨迹': 'Click to turn on action recording',
  '停用站点采集？': 'Disable capture for this site?',
  '已更新备注。': 'Note updated.',
  '无法访问剪贴板，请改用导出 Markdown。': 'Clipboard unavailable. Export as Markdown instead.',
  '已导出 Markdown 报告。': 'Markdown report exported.',
  '立即查看': 'View now',
  '无效的慢请求阈值。': 'Invalid slow request threshold.',
  '无效的站点地址。': 'Invalid site origin.',
  '清空记录？': 'Clear records?',
  '停用本站采集？': 'Disable capture for this site?',
  '将停止采集本站及其跨域接口，并清空所有标签页中的本站临时记录。已保存的现场可继续查看。': 'Stop capturing this site and its cross-origin API calls. Temporary records for this site will be cleared in every tab. Saved snapshots will stay available.',
  '停用采集': 'Disable capture',
  '删除已保存现场？': 'Delete saved snapshot?',
  '删除': 'Delete',
  '失败且慢': 'Failed and slow',
  '仅保存在本机，7 天后自动删除。': 'Saved on this device. Expires after 7 days.',
  '后续新增的记录和已保存现场不受影响。': 'New records and saved snapshots will be kept.',

  '复制现场': 'Copy summary',
  '连同步骤复制': 'Copy with steps',
  '复制现场摘要及操作轨迹': 'Copy the summary and recent actions',
  '仅复制摘要，不含操作轨迹、响应正文和错误栈': 'Copy the summary without actions, response bodies or stack traces',
  '现场摘要': 'summary',
  '现场摘要和操作轨迹': 'summary and recent actions',
  '响应正文': 'Response body',
  '操作轨迹': 'Recent actions',
  '错误栈': 'Stack trace',
  '前端异常': 'JavaScript error',
  '未处理的 Promise 拒绝': 'Unhandled promise rejection',
  '未捕获异常': 'Unhandled rejection',
  '页面异常': 'Page error',
  '浏览器未提供错误栈': 'No stack trace was provided by the browser.',
  '未捕获到 Trace ID': 'No Trace ID captured',
  '网络': 'Network',
  '网络失败': 'Network failure',
  '网络错误': 'Network error',
  '请求已取消，无响应正文': 'Request canceled. No response body',
  '网络错误，无响应正文': 'Network error. No response body',
  '未知': 'Unknown',

  // These strings can also come from an older snapshot or a worker message.
  '临时存储空间不足，已移除响应正文': 'Response body removed to free session storage.',
  '临时记录写入失败，部分错误可能未记录。': 'Could not save temporary records. Some errors may be missing.',
  '本次会话存储空间不足，已清理部分旧响应正文或记录。': 'Session storage ran low. Some older response bodies or records were removed.',
  '响应正文超过 8 KiB': 'Response body exceeds 8 KiB.',
  '未获取到页面可读的响应正文': 'No response body was available to the page.',
  '响应正文为空': 'The response body is empty.',
  '仅预览文本和 JSON 响应': 'Only text and JSON responses can be previewed.',
  '响应内容无法安全解析': 'The response could not be parsed safely.',
  '无法读取响应正文': 'Could not read the response body.',
  '同一接口存在并发请求，无法唯一匹配响应': 'Multiple requests to this endpoint overlap. The response could not be matched reliably.',
  '保存现场时未包含响应正文': 'The response body was not included in this snapshot.',
  '保存现场时未附带响应正文。': 'The response body was not included in this snapshot.',
  '当前请求没有可读取的响应正文。': 'No readable response body is available for this request.',
  '请在浏览器的扩展设置中允许 Browser X-Ray 访问此网站。': 'Allow Browser X-Ray to access this site in your browser’s extension settings.',
  '页面已切换，请在当前页面重试。': 'The page changed. Try again on the current page.',
  '请先启用当前站点的采集。': 'Enable capture for this site first.',
  '请选择页面范围。': 'Choose a page range.',
  '保存范围已失效，请重新选择记录。': 'Select the records to save again.',
  '清空范围已失效，请重新选择记录。': 'Select the records to clear again.',
  '无效的采集操作。': 'Invalid capture action.',
  '本地现场读写失败，请重试。': 'Could not access local snapshots. Try again.',
  '所选页面暂无可保存的记录。': 'No records to save for the selected page.',
  '该现场已过期或已删除。': 'This snapshot expired or was deleted.',
  '无法读取扩展数据。': 'Could not read extension data.',
  '请求头': 'Request header',
  '响应头': 'Response header',
  '异常对象': 'Error object',
  '按钮': 'Button',
  '选项': 'Option',
  '下拉框': 'Dropdown',
  '链接': 'Link',
  '输入框': 'Input',
  '选项卡': 'Tab'
}

export let locale
export function t(text) {
  return locale === 'en' && Object.hasOwn(english, text) ? english[text] : text
}

export function pick(zh, en) {
  return locale === 'en' ? en : zh
}

// Bind the original template once, before rendering any captured data. Keep
// text nodes in place so icons, controls, counts and listeners survive a switch.
const labels = []
const walker = document.createTreeWalker(document.documentElement, NodeFilter.SHOW_TEXT)
while (walker.nextNode()) {
  const node = walker.currentNode
  const text = node.data.trim()
  if (!Object.hasOwn(english, text)) continue
  const en = node.parentElement.closest('#type-filter') && text === '取消' ? 'Canceled' : english[text]
  labels.push(() => { node.data = pick(text, en) })
}
for (const node of document.querySelectorAll('[aria-label], [title], [placeholder]')) {
  for (const key of ['aria-label', 'title', 'placeholder']) {
    const text = node.getAttribute(key)
    if (text) labels.push(() => node.setAttribute(key, t(text)))
  }
}

export function applyLanguage(preference) {
  const setting = ['en', 'zh'].includes(preference) ? preference : 'auto'
  document.getElementById('language').value = setting
  const browser = chrome.i18n.getUILanguage()
  const chinese = setting === 'auto' ? /^zh(?:[-_]|$)/i.test(browser) : setting === 'zh'
  const next = chinese ? 'zh-CN' : 'en'
  if (locale === next) return false
  locale = document.documentElement.lang = next
  for (const update of labels) update()
  return true
}
