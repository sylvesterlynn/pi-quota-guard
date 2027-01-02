# 从本地插件到 Pi Packages

这份说明写给维护者。源码可直接本地运行；GitHub 仓库为 https://github.com/sylvesterlynn/pi-quota-guard ，npm 包页面为 https://www.npmjs.com/package/pi-quota-guard 。npm 当前已发布版本为 `0.3.2`，本次发布 `0.4.0`。使用说明见 README.zh-CN.md。以下命令使用 Windows PowerShell。

## 1. 了解发布路径

扩展入口为 index.js，语言表为 i18n.js，额度判断和统计分别为 quota.js、stats.js，请把四个文件放在一起。package.json 中的 `pi.extensions` 声明入口，`keywords` 含 `pi-package`，已在 npm 公开发布（当前 latest 为 0.3.2），具备被 [Pi Packages](https://pi.dev/packages) 发现的条件。目录索引与 npm 发布分开进行，没有承诺的上架时限。

当前 npm 包名为 `pi-quota-guard`，本版版本为 `0.4.0`，许可证为 MIT，署名为 Pi Quota Guard contributors。若要调整许可，请同步编辑 LICENSE 和 package.json。package.json 已填写仓库地址、问题反馈和 npm 主页；公开分发应沿用现有仓库与包名。公开发布会关联维护者的 npm 账号。

## 2. 本地验收

假设 ZIP 保存在 Downloads，解压到独立目录。若已解压，直接进入包含 package.json 的文件夹即可。

```powershell
Expand-Archive -LiteralPath "$HOME\Downloads\pi-quota-guard-v0.4.0.zip" -DestinationPath "$HOME\pi-tools"
Set-Location "$HOME\pi-tools\pi-quota-guard-v0.4.0"
node --version
npm --version
pi --version
npm run verify
pi list
```

无需先 npm install。verify 运行 59 项离线测试，检查 npm 包只含 9 个指定文件。命令报错时先排查再继续。若已加载旧版，用 `pi config` 暂时关闭，或在原会话中先执行 `/qguard off`，退出后用 `pi remove` 加上 `pi list` 中显示的旧安装来源。保留原始文件，避免两个版本同时注册 /qguard。

在一个可写、可信任、无敏感资料的测试目录启动扩展。使用绝对路径便于把测试记录留在源码目录之外。

```powershell
$ext = "$HOME\pi-tools\pi-quota-guard-v0.4.0\index.js"
$demo = Join-Path $env:TEMP ("qguard-" + [guid]::NewGuid().ToString())
New-Item -ItemType Directory -Path $demo | Out-Null
Push-Location $demo
pi -e "$ext"
Pop-Location
```

进入 Pi 后完成以下操作。

1. 通过 /model 核对提供商为 openai-codex，使用 ChatGPT OAuth 登录。输入 /qguard lang zh 和 /qguard on，确认授权提示。与 [官方用量](https://chatgpt.com/settings/usage) 比较账户适用的各窗口，确认百分比方向、重置时刻和账户一致。检查 /qguard stats 和 /qguard limits。不要人为耗尽配额。
2. 输入 /qguard pause，再执行 /qguard lang en 和 /qguard。核对 Paused 和余额。用 /qguard resume 先取消再确认，确认后不会预填或发送任何文本。
3. 可选的真实模型测试会消耗用量。先用 /qguard-version 检查版本及旧插件冲突。请模型在临时项目中实际写入一个文件并读回，核对路径和内容。再次暂停并 /reload，核对暂停状态和语言。完成后 /qguard off。
4. 出现登录错误、查询失败或与官方明显不一致时，先停止发布，记录操作系统、Pi 版本、提供商名和简短错误。不要分享 auth.json、访问令牌、账户标识或完整请求日志。

本地验证环境为 Windows、Node 24.13.0、npm 11.19.0、Pi 1.12.0。运行 59 项离线测试，使用模拟 OAuth、额度和模型流，覆盖 5 小时额度剩余 20%、19%、10%、5%、0%、手动暂停与恢复、旧工具冲突诊断等场景，并通过 npm 打包清单检查。未使用真实 ChatGPT 账号进行联调。

## 3. npm 账号与发布准备

`pi-quota-guard@0.3.2` 已通过 npm 手动发布，本次发布 `0.4.0`。维护者在 [npm](https://www.npmjs.com/signup) 注册或登录，验证邮箱，按 [npm 官方说明](https://docs.npmjs.com/configuring-two-factor-authentication/) 开启双因素认证。自己在终端完成浏览器验证，无需将密码、验证码或令牌发给别人。

```powershell
Set-Location "$HOME\pi-tools\pi-quota-guard-v0.4.0"
$registry = "https://registry.npmjs.org/"
npm login --registry=$registry
npm whoami --registry=$registry
npm view pi-quota-guard name version --registry=$registry
```

若最后一条返回 E404，表示公开查询暂未找到该名称，请先核对网络、registry 和包归属，不要直接改名或重复发布。若返回已有版本，请确认包的归属。名称冲突时可用个人作用域，以下两条只在需要改名时执行。

```powershell
$owner = (npm whoami --registry=$registry).Trim()
npm pkg set "name=@$owner/pi-quota-guard"
```

改名后把两个 README 中所有 `npm:pi-quota-guard` 改为带实际作用域的名字，例如 `npm:@myname/pi-quota-guard`。package.json 已包含 GitHub 仓库地址、问题反馈和主页。仓库保留源码、说明、测试和许可证；不要上传测试项目、.pi、.npmrc 或账号信息。

## 4. 预演和正式发布

先核对输出。dry-run 不会给包名占位，也不会完成公开发布。

```powershell
npm pkg get name version license keywords pi
npm run verify
npm publish --dry-run --access public --registry=$registry
```

预期公开包只含 package.json、index.js、i18n.js、quota.js、stats.js、README.md、README.zh-CN.md、CHANGELOG.md 和 LICENSE。维护者指南与测试文件保留在源码仓库。不要直接向 npm 上传整个源码压缩包。

**下一条命令会把代码公开。** 请在确认账号、许可证和版本之后，由你本人执行并完成验证。已发布的同名同版本不能重复使用。

```powershell
npm publish --access public --registry=$registry
```

## 5. 验证收录

```powershell
$name = (Get-Content -Raw -Encoding UTF8 .\package.json | ConvertFrom-Json).name
npm view "$name@latest" version keywords pi --registry=$registry
pi -e "npm:$name"
```

如果 npm 能查到正确版本，且新开的 Pi 中能调用 /qguard，说明 npm 分发路径已通。到 [Pi Packages](https://pi.dev/packages) 搜索完整包名。若目录暂时查不到，先检查 npm 的 latest 标签、pi-package 关键词、入口和公开状态，等待索引更新。不要为催促收录反复发布同一份代码。

## 6. 后续修订

修复问题后编辑 CHANGELOG.md，运行 `npm version patch --no-git-tag-version` 升补丁版本，用 `npm run verify` 和发布预演检查后再发布。以后若由 GitHub Actions 自动发布，可进一步使用 npm Trusted Publishing。

## 官方资料

- [Pi 扩展和包的组织、收录及安装](https://docs.earendil.com/pi/latest/packages)
- [npm 公开包首次发布](https://docs.npmjs.com/creating-and-publishing-unscoped-public-packages/)
- [npm 个人作用域包](https://docs.npmjs.com/creating-and-publishing-scoped-public-packages/)
- [npm publish 和 dry-run](https://docs.npmjs.com/cli/v11/commands/npm-publish/)
