// Top-frame ISOLATED world. No page bridge, field values or keystrokes.
(() => {
  const key = Symbol.for('browser-x-ray.trail')
  if (window !== window.top || window[key]) return

  const controls = 'button, a[href], summary, input, select, textarea, [role="button"], [role="tab"], [role="link"], [role="menuitem"], [role="checkbox"], [role="radio"], [role="switch"], [role="combobox"], [role="option"], [onclick], [tabindex="0"][aria-label]'
  const declared = 'data-guance-action-name'
  const privateNode = '[data-gc-privacy="mask"], [data-gc-privacy="hidden"], .gc-privacy-mask, .gc-privacy-hidden'
  const choice = '[role="combobox"], [role="option"], [aria-haspopup="listbox"]'
  const skipText = privateNode + ', ' + choice + ', script, style, template, textarea, input, select, option, [hidden], [aria-hidden="true"], [contenteditable], [' + declared + ']'
  const sensitive = /password|passwd|passcode|pwd|secret|token|otp|one.time.code|captcha|verification.?code|verify.?code|auth.?code|sms.?code|\bpin\b|cvv|cvc|cc-|card.?number|密码|口令|验证码|动态码|密钥|令牌|银行卡|信用卡/i
  const command = /^(?:重新|批量|快速|立即|一键)?(?:查询|检索|搜索|筛选|重置|刷新|清空|应用|保存|提交|确认|确定|取消|关闭|添加|修改|编辑|新建|创建|新增|查看|删除|打开|展开|收起|切换|重试|复制|设置|导出|导入|下载|上传|登录|退出|校验|发起|触发|执行|启用|停用|选择|分享|支付|发给|发送|跳转|开始|结束|暂停|继续|运行|生成|返回|绑定|关联|配置|更新|移除|合并|拆分|重启|发布|部署|跳过|管理|邀请|连接|标记|清除|清理|恢复|完成|检查|上一步|下一步|上一页|下一页)|^(?:add|apply|cancel|checkout|clear|close|copy|create|delete|download|edit|export|filter|go|import|log in|next|open|pay|refresh|remove|reset|retry|run|save|search|select|send|show|sign in|submit|update|upload|view)\b/i
  // Match the entire object of a command. A familiar ending alone can hide
  // arbitrary text, e.g. a search term echoed in "Save … query".
  const controlName = /^(?:条件|关键词|关键字|索引|日志|概览|详情|订单|报表|看板|视图|列表|监控器|搜索框|筛选器|设置|菜单|全部|更多|首页|帮助|中心|分析|统计|管理|服务|标签|分组|配置|范围|名称|类型|状态|操作|查询|下载|筛选项?|排序|导出|收藏|图表|历史|通知|返回|模式|说明|地址|结果|数据|错误|异常|追踪|指标|链路|切换|选项|列表页|工作空间|检索|仪表盘|导航|详情页|日志查看器|语句|策略|任务|请求|路径|用户|成员|项目|规则|应用|文件|记录|资源|付款单?|面板|按钮|页面|修改|变更|版本|审核|模板|报错|告警|时间范围|日期范围|日志检索|告警策略|调用详情|页面路径|慢请求|独立 JS 异常)$/
  const englishControl = /^(?:account|action|button|change|checkout|data|detail|file|filter|group|image|item|link|list|log|menu|now|option|order|page|panel|report|result|setting|tab|task|view|product image|custom checkout|shadow button|host action)s?$/i
  const generic = new WeakMap()
  let sequence = 0

  // Read a bounded amount of control text. In particular a wrapping label must
  // not contribute a textarea's initial text or a select's option labels.
  function caption(node) {
    if (!node || node.isContentEditable || node.closest(privateNode) || node.matches('input, textarea, select, option')) return ''
    const walker = document.createTreeWalker(node, NodeFilter.SHOW_ELEMENT | NodeFilter.SHOW_TEXT, child => {
      if (child.nodeType === Node.TEXT_NODE) return NodeFilter.FILTER_ACCEPT
      if (child.matches(skipText)) return NodeFilter.FILTER_REJECT
      const style = getComputedStyle(child)
      return style.display === 'none' || style.visibility === 'hidden' ? NodeFilter.FILTER_REJECT : NodeFilter.FILTER_ACCEPT
    })
    let text = ''
    for (let i = 0; i < 48 && text.length <= 80 && walker.nextNode(); i++) {
      const child = walker.currentNode
      if (child.nodeType === Node.TEXT_NODE) text += child.data.slice(0, 81)
      else if (child.localName === 'br') text += ' '
    }
    return text
  }

  function safeName(raw, explicit = false) {
    if (!raw) return ''
    const name = raw.replace(/\s+/g, ' ').trim().replace(/（(?:(?:HTTP|XHR) \d{3}|\d+(?:\.\d+)? 秒)）$/, '')
    if (!name || sensitive.test(name)) return ''
    const verb = name.match(command)?.[0]
    // Dynamic names may contain an order number, email, URL or business data.
    if (name.length > 40 || /[\d@=<>?{}]|https?:|[a-z0-9_-]{24}|[\u200b-\u200f\u202a-\u202e]/i.test(name)) return verb || ''
    const object = verb ? name.slice(verb.length).trim() : name
    if (!object || controlName.test(name) || controlName.test(object) || englishControl.test(object)) return name
    if (verb) return verb
    if (explicit && /^[a-z]+(?:[._-][a-z]+)+$/i.test(name)) return name
    if (/^(?:OK|Back|Home|Email Address|Time range|Overview|More|Help)$/i.test(name)) return name
    return ''
  }

  function numberedName(node, fallback) {
    if (!generic.has(node)) generic.set(node, ++sequence)
    return fallback + ' #' + generic.get(node)
  }

  // Follow browser-sdk's getActionNameFromElement priority while keeping the
  // extension independent of the SDK, including for open shadow roots.
  function labelFor(node, path, field, fallback) {
    const attr = key => node.getAttribute(key)
    if ([node.id, attr('name'), attr('autocomplete'), attr('aria-label'), attr('placeholder'), attr('title')].some(s => s && sensitive.test(s))) return
    const ancestors = path.slice(path.indexOf(node))
    if (ancestors.some(el => el.matches(privateNode)) ||
        (field && ancestors.some(el => el.matches('[data-gc-privacy="mask-user-input"], .gc-privacy-mask-user-input')))) return
    const label = caption(node.labels?.[0])
    if (field && sensitive.test(label)) return
    const captionId = attr('aria-labelledby')?.trim().split(/\s+/).slice(0, 4) || []
    const labelled = captionId.map(id => caption(node.getRootNode().getElementById(id))).join(' ')
    if (field && sensitive.test(labelled)) return
    const sources = path.filter(el => !el.closest(privateNode))
    const explicit = sources.find(el => el.hasAttribute(declared))?.getAttribute(declared) ||
      sources.find(el => el.hasAttribute('data-action-name'))?.getAttribute('data-action-name')
    const custom = safeName(explicit, true)
    if (custom) return custom
    // Both the visible caption and the accessible name of a custom picker
    // can be the selected value, even if the underlying element is a button.
    if (ancestors.some(el => el.matches(choice))) return numberedName(node, fallback)
    const buttonText = node.matches('input:is([type=button i], [type=submit i], [type=reset i])')
      ? attr('value') : node.matches('button, [role=button], summary') ? caption(node) : ''
    const icon = node.querySelector('img[alt],svg[aria-label],svg title')
    const iconLabel = icon && !icon.closest(privateNode) &&
      (icon.getAttribute('alt') || icon.getAttribute('aria-label') || caption(icon))
    const names = [label, buttonText, attr('aria-label'), labelled, attr('alt'), iconLabel,
      attr('title'), attr('placeholder'), attr('name')]
    for (const child of sources) {
      if (child === node) break
      names.push(child.getAttribute('aria-label'), child.getAttribute('alt'), child.getAttribute('title'))
    }
    if (!field && !buttonText) names.push(caption(node))
    for (const name of names) {
      const safe = safeName(name)
      if (safe) return safe
    }
    return numberedName(node, fallback)
  }

  let controller
  let last
  function capture(event) {
    if (!event.isTrusted) return
    const path = event.composedPath().filter(el => el instanceof Element)
    const node = path.find(el => el.matches(controls)) || path.find(el => el.hasAttribute(declared))
    if (!node || node.isContentEditable || node.matches(':disabled, input:is([type=password i], [type=file i], [type=hidden i], [type=tel i], [type=email i])')) return
    const field = node.matches('input, textarea, select')
    const role = node.getAttribute('role')
    let action, fallback
    if (node.localName === 'select') {
      if (event.type !== 'input' && event.type !== 'change') return
      action = 'change'
      fallback = '下拉框'
    } else if (node.matches('input[type=checkbox i], input[type=radio i], [role="checkbox"], [role="radio"], [role="switch"], [role="option"]')) {
      if (event.type !== 'click') return
      action = 'change'
      fallback = '选项'
    } else if (field && !node.matches('input:is([type=button i], [type=submit i], [type=reset i], [type=image i])')) {
      if (event.type !== 'input') return
      action = 'input'
      fallback = '输入框'
    } else {
      if (event.type !== 'click') return
      action = role === 'tab' ? 'tab' : 'click'
      fallback = action === 'tab' ? '选项卡' : role === 'combobox' ? '下拉框' :
        node.matches('a, [role="link"]') ? '链接' : '按钮'
    }

    const timestamp = Date.now()
    if (last?.node.deref() === node && last.action === action && timestamp - last.seen < (action === 'input' ? 1500 : 400)) {
      last.seen = timestamp
      return
    }
    const label = labelFor(node, path, field, fallback)
    if (!label) return
    last = { node: new WeakRef(node), action, seen: timestamp }
    try {
      chrome.runtime.sendMessage({ type: 'trail-step', action, label, timestamp }).catch(() => {})
    } catch {
      // An extension reload can invalidate the old isolated world.
      window[key](false)
    }
  }

  window[key] = function setTrail(enabled) {
    if (!enabled) {
      controller?.abort()
      controller = last = undefined
    } else if (!controller) {
      controller = new AbortController()
      const options = { capture: true, passive: true, signal: controller.signal }
      for (const type of ['click', 'input', 'change']) window.addEventListener(type, capture, options)
    }
  }
})()
