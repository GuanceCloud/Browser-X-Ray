# 控制台授权与单条 RUM 事件核验

[使用手册](../README.md#在侧栏核验单条事件) · [进度与路线图](roadmap.md) · [English](cloud-connection.en.md)

**2026-12-29 更新。** 普通版 v0.10.3 支持本地安装检测、接入健康检查、排障分析、实时调试和控制台跳转。「连接控制台」和云端事件核验仅对登记测试包开放。已支持实时调试的 Browser SDK 无需增加配置。

## 从控制台打开调试指引

在已配置「浏览器调试」入口的 Web RUM 页面，打开指南时，普通版和登记版都可以在本地回应安装检查。识别成功后，指南从「设置跳转空间」开始。检查只返回是否可用，不传递账号、应用或空间信息，不开启采集，也不授予云端核验权限。

安装后切回指南即可复查。如果仍看到下载按钮，请确认已加载支持检测的新版插件、允许它访问控制台，并刷新页面。支持范围包括内置识别的控制台、登记版配置的控制台和本机开发环境。

## 在业务网站上使用

1. 启用本站采集，选择 **RUM 调试 → 开始调试**。在业务页执行一次操作。插件根据浏览器可见的上报来源识别站点。业务网站、上报地址和控制台可以位于不同域名。
2. 点 **连接控制台**，在控制台登录并选择工作空间。首屏最多显示 100 个空间，点 **加载更多** 才请求下一页。翻页失败时可重试，已选空间会保留。即使多个空间有同名 App ID，也需要你明确选择。核对站点、成员账号、Web 应用和 App ID，点 **允许 15 分钟**。拒绝不会创建连接。
3. 看到 **已连接控制台**、空间、应用和到期时间后，可以关闭所有控制台页面。保留业务页和侧栏。连接不会修改默认工作空间或手填的跳转设置。
4. 展开一条事件，点 **核验入库**。每次只核验一条，插件不会批量检查历史事件。命中后点 **查看原始事件** 可在授权空间打开该事件的查询。原有跳转按钮仍使用手填设置。
5. 点 **切换** 可重新授权，成功后清除旧结果。切换过程中旧授权到期，新授权仍可继续。取消切换后，只有仍有效的旧授权可以继续使用。点 **断开** 会停止核验并尝试清除本机连接，再请求服务端撤销。若提示 **本机已断开**，服务端授权最迟在到期时失效。若提示 **未能确认本机已断开**，核验已暂停，请点 **重试断开**。

## 怎样理解结果

| 界面 | 含义和下一步 |
| --- | --- |
| 没有连接入口 | 检查安装包、扩展回调登记、SDK 调试状态和可见的上报来源。尚未上报、来源未知或同时发现多个站点时不会猜测目标。手填控制台地址仅用于普通跳转 |
| 已采集、最近批次 HTTP 200 | 分别表示 SDK 接受了事件、批次请求成功。核验单条事件需要精确 ID。被过滤、没有精确 ID 或站点未开放的类型不显示核验按钮 |
| 云端已查到 | 当前成员在指定应用与时间范围可以查到该 ID。View 会重复更新，仅证明页面记录可查 |
| 暂未查到 | 可能与写入延迟、可见范围或时钟有关。自首次点击起第 0、15、45、90 秒各至多一次。可点「停止核验」或稍后手动再查 |
| 核验过于频繁 | 遵守服务端 `Retry-After`，跳过过早的重试时点。默认每个站点、账号和空间每分钟最多 12 次，同时最多 1 次 |
| 无法访问、授权失效 | 检查当前成员、空间、Web 应用和 RUM 查询权限。凭据失效会清理连接，需要重新授权。不会自动尝试其他空间 |
| 查询未完成或网络不可用 | 本次结果无法确认。检查网络和服务后手动重试。站点停用时仍可使用原有链接 |

关闭侧栏、停止调试、切换文档或离开调试面板会取消当前核验。若事件发生时尚未识别站点，只能在原会话的原视图核验。离开该视图或事件移出列表后会停止重试。已明确站点的事件可在同一应用内切换视图后继续核验。浏览器重启、扩展重载或授权到期后需重新连接。关闭控制台页面不会撤销授权。

## 站点管理员如何联调

本地排查可在普通网站直接使用。以下步骤仅供支持 RUM 事件核验接口的站点使用。授权回调只接受 `/browser-xray` 路径，与站点品牌无关。插件、控制台和后端必须登记完全相同的回调地址。

无需上架 Chrome 应用商店。步骤由站点管理员完成，使用者只需加载同一份登记版 ZIP 解压后的目录。

1. 为团队分发未打包的扩展时，沿用[登记示例](cloud-registration.example.json)中的 `clientId` 和 `redirectUri`。`xray_chrome` 是约定的客户端名。构建脚本仅在回调匹配时将[固定公钥](../scripts/unpacked-public-key.txt)写入登记版的 [manifest.key](https://developer.chrome.com/docs/extensions/reference/manifest/key)，因此解压目录不影响 ID。普通版不加公钥和云端权限。公钥只用于稳定 ID，每次连接仍需用户授权。
2. **后端 `browserXray` 选填，默认关闭。** 不使用云端核验时可省略整项。要启用核验，请在后端 Front 服务的顶层合并以下配置。

```yaml
browserXray:
  enabled: true
  clients:
    xray_chrome: https://napckkknfddifhfogahkgngpdjgaggkd.chromiumapp.org/browser-xray
```

`consoleOrigin` 和 `issuer` **均为选填**。本站地址与登记包一致时，两项都省略。若只有一项不匹配，只在 `browserXray` 下填这一项。不要留空键，空值会使云端核验停用。

- `consoleOrigin` 默认取本站默认品牌的控制台地址。覆盖时填写 HTTPS 来源，例如 `https://console.region.example`。
- `issuer` 默认使用 `frontApiServerUrlPrefixFormat` 的 API 来源拼接 `/api/v1/browser_xray`。仅当前缀为空时，后端才会查找 `AllSiteCfgSet` 中同品牌、同站点且控制台匹配的 `endpoint.console_api`。若前缀是 HTTP，后端不会自动切换到 HTTPS。此时可单独填写 `issuer: https://api.region.example/api/v1/browser_xray`，域名替换为登记包中的 HTTPS API 域名。

3. **前端 `browserXrayClients` 选填。** 默认无登记，控制台隐藏「浏览器调试」入口。要显示入口并支持授权，将以下字段合并到 `window.DEPLOYCONFIG`。客户端名和回调地址须与后端一致，无需设置构建变量。

```json
{
  "browserXrayClients": {
    "xray_chrome": "https://napckkknfddifhfogahkgngpdjgaggkd.chromiumapp.org/browser-xray"
  }
}
```

确认页路径为 `/browser-xray/authorize`。部署时关闭该页的回放、请求内容日志和嵌入，设置 `Referrer-Policy: no-referrer` 和 `Content-Security-Policy: frame-ancestors 'none'`。

4. 复制[登记示例](cloud-registration.example.json)为仓库根目录的 `registrations.json`。`siteId` 必须等于后端 `currentEnvRegionInfo`，`clientId`、`redirectUri` 和端点必须与上述两端完全一致。`api`、`console`、`intakes` 只填 HTTPS 来源。不要填写上报 Token、API Key、登录信息或客户数据。
5. 在插件根目录用 Node.js 24 打包。`dist/Browser-X-Ray-cloud.zip` 及校验文件独立生成。普通 `./scripts/package.sh` 仍生成 `Browser-X-Ray.zip`。只有登记包申请 `identity` 和 `offscreen`。确认实际安装目录和回调一致。

```sh
./scripts/package.sh --cloud registrations.json
```

6. 打开 `chrome://extensions`，启用开发者模式，选择「加载已解压的扩展程序」，选中登记版中直接包含 `manifest.json` 的目录。核对 ID 为 `napckkknfddifhfogahkgngpdjgaggkd`。新 ID 会使用独立存储，保留旧目录即可保留旧记录。避免在同一站点同时启用两份扩展。
7. 使用其他发行版时，按各自的 [`getRedirectURL('browser-xray')`](https://developer.chrome.com/docs/extensions/reference/api/identity#method-getRedirectURL) 登记完整回调，不要混用多个 ID。没有固定公钥时，移动目录可能改变 ID。回调不匹配会关闭云端入口。

## 数据边界与接口

所有操作使用 `POST /api/v1/browser_xray` 下的固定路径。三个授权操作共用同一短期连接，五类事件共用一个只读诊断接口。

| 路径 | 调用者和用途 |
| --- | --- |
| `/oauth/authorize` | 控制台在用户明确允许或拒绝时提交，复用已有成员登录。允许后签发 60 秒有效的一次性码 |
| `/oauth/token` | 扩展后台核对回调、`state` 和 `iss` 后以授权码及 PKCE S256 换取最长 15 分钟的 `rum:event:check`，无刷新令牌 |
| `/diagnose` | 后台只发送 `capability=rum.event.check`、`eventType`、`eventId` 和 `occurredAtMs`。站点、账号、空间、应用和可用类型由服务端授权确定 |
| `/oauth/revoke` | 扩展后台撤销这条连接。其他空间和已有控制台会话不受影响 |

核验按类型使用 `view_id`、`action_id`、`resource_id`、`error_id` 或 `long_task_id`。服务端接受过去 24 小时至未来 60 秒内的毫秒时间戳，仅查询该时刻前后各 60 秒。正常结果只返回 `found` 或 `not_found_yet` 和核验时间。

插件不读取控制台登录 Cookie。授权成功后，扩展才创建[后台文档](https://developer.chrome.com/docs/extensions/reference/api/offscreen)。短期凭据只保存在专用 Worker 的内存中，后台通过专用消息通道取用。侧栏只显示连接摘要，存储变更事件不携带凭据。扩展服务工作线程休眠后可重新连接此 Worker。最后一条连接断开时关闭后台文档，凭据到期后自动清理。核验不发送业务 URL、请求响应正文、操作轨迹、异常栈、自定义属性或截图。连接、撤销和查询不依赖打开的控制台标签页。云端核验没有错误详情、日志、回放或提交现场权限。

## 验收与上线前检查

本地隔离 Chrome 使用原生侧栏、真实 SDK 上报、控制台确认页、后端授权和查询预处理、独立 Redis。成员、应用、审计投递和最终查询存储使用测试替身。已覆盖关闭全部控制台页并让前端离线后五类事件精确命中、后台进程重启、拒绝、限时重试、断开、权限变化和授权失效。

上线前仍需在登记的测试站点验证真实成员、网关、查询存储、审计投递、限流与计费，复查 Chrome 与 Edge 分发回调。回滚时先停用新连接与核验，撤销或轮换本站 `epoch` 后关闭开关并移除登记。避免清除其他业务缓存。
