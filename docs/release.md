# 通过 GitLab CI 发布 Browser X-Ray

1. 将 `manifest.json` 的版本改为三段数字，添加对应的 `docs/releases/vX.Y.Z.md`，更新中英文使用指南和路线图。
2. 运行 `npm ci` 和 `npm run verify:release`。按 [README](../README.md#从源码安装和打包) 的说明解压普通包，将 `XRAY_EXTENSION` 指向解压目录并运行 `npm test`。提供 `XRAY_RUM_SDK` 可同时验证真实 SDK。
3. 将通过测试的提交推到 GitLab 的 `master`，等待分支的 `verify` 作业通过。在同一提交的干净工作区运行 `npm run release`。默认远程名为 `gitlab`，如果从 GitLab 克隆，使用 `npm run release -- origin`。
4. 检查 GitLab 标签流水线、GitHub Actions 和 [GitHub Release](https://github.com/GuanceCloud/Browser-X-Ray/releases)。确认 ZIP 和校验文件能从两处下载。

## 发布过程

普通分支和 MR 只执行验证。受保护的 `release-vX.Y.Z` 标签触发串行发布。CI 检查版本和 GitLab `master` 的提交，验证 GitHub 推送权限，然后将同一份普通包和 SHA-256 文件上传至 `browser-x-ray/vX.Y.Z/` 和 `browser-x-ray/latest/`。公开地址为 [安装包](https://static.guance.com/browser-x-ray/latest/Browser-X-Ray.zip) 和 [校验文件](https://static.guance.com/browser-x-ray/latest/Browser-X-Ray.zip.sha256)。

GitLab 原子推送 GitHub 的 `main` 和带有 ZIP 摘要的 `vX.Y.Z` 标签。GitHub Actions 运行浏览器测试，从 OSS 版本目录下载文件，核对标签摘要和扩展版本后创建 Release。不会发布云端登记测试包。

网络故障时，在对应平台重试失败的作业。禁止强推或移动已发布的版本标签。发布后若需修改代码，请递增版本。

## 一次性配置

- GitLab 使用 `cloudcare-tools` Linux Shell Runner，需有 Bash、Git、OpenSSH、curl、zip、unzip 和 Node.js 22 以上版本。缺少合适的 Node.js 时会下载并校验固定版本。
- 保护 `master` 和 `release-*`，仅允许维护者发布。CI 变量限定在 `sdk-release` 环境，启用 Protected、Masked，关闭变量展开和调试跟踪。
- `OSS_REGION`、`OSS_BUCKET`、`OSS_ACCESS_KEY_ID` 和 `OSS_ACCESS_KEY_SECRET` 需支持写入上述前缀，由 `static.guance.com` 提供下载。
- `GITHUB_DEPLOY_KEY_B64` 为本仓库专用 SSH 私钥的单行 Base64。公钥只在 GitHub 的 `GuanceCloud/Browser-X-Ray` 启用写入。GitHub Actions 使用作业自带的令牌创建 Release。
