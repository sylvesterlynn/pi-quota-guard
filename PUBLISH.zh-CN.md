# 从本地插件到 Pi Packages

这份说明写给维护者。源码可直接本地运行；GitHub 仓库为 https://github.com/sylvesterlynn/pi-quota-guard ，本次仅更新 GitHub；npm 发布需另行操作。使用说明见 README.zh-CN.md。以下命令使用 Windows PowerShell。

## 1. 了解发布路径

扩展入口为 index.js，语言表为 i18n.js，额度判断和统计分别为 quota.js、stats.js，请把四个文件放在一起。package.json 中的 `pi.extensions` 声明入口，`keywords` 含 `pi-package`，公开发布到 npm 后具备被 [Pi Packages](https://pi.dev/packages) 发现的条件。目录索引与 npm 发布分开进行，没有承诺的上架时限。直接发布到 npm 无需先创建 GitHub 仓库。

本版使用候选名 `pi-quota-guard`、版本 `0.3.0`，许可证暂拟 MIT，署名为 Pi Quota Guard contributors。发布前请确认愿意采用此许可、署名和包名。若要调整许可，请同步编辑 LICENSE 和 package.json。未预填学校、真实姓名和邮箱；仓库地址已填写。公开发布到 npm 会关联你的 npm 账号。

## 2. 本地验收

假设 ZIP 保存在 Downloads，解压到独立目录。若已解压，直接进入包含 package.json 的文件夹即可。

```powershell
Expand-Archive -LiteralPath "$HOME\Downloads\pi-quota-guard-v0.3.0.zip" -DestinationPath "$HOME\pi-tools"
Set-Location "$HOME\pi-tools\pi-quota-guard-v0.3.0"
node --version
npm --version
pi --version
npm run verify
pi list
```

无需先 npm install。verify 运行 37 项离线测试，检查 npm 包只含 9 个指定文件。命令报错时先排查再继续。若已加载旧版，用 `pi config` 暂时关闭，或在原会话中先执行 `/qguard off`，退出后用 `pi remove` 加上 `pi list` 中显示的旧安装来源。保留原始文件，避免两个版本同时注册 /qguard。

在一个可写、可信任、无敏感资料的测试目录启动扩展。使用绝对路径便于把测试记录留在源码目录之外。

```powershell
$ext = "$HOME\pi-tools\pi-quota-guard-v0.3.0\index.js"
$demo = Join-Path $env:TEMP ("qguard-" + [guid]::NewGuid().ToString())
New-Item -ItemType Directory -Path $demo | Out-Null
Push-Location $demo
pi -e "$ext"
Pop-Location
```

进入 Pi 后完成以下操作。

1. 通过 /model 核对提供商为 openai-codex，使用 ChatGPT OAuth 登录。输入 /qguard lang zh 和 /qguard on，确认授权提示。与 [官方用量](https://chatgpt.com/settings/usage) 比较账户适用的各窗口，确认百分比方向、重置时刻和账户一致。检查 /qguard stats 和 /qguard limits。不要人为耗尽配额。
2. 输入 /qguard pause，再执行 /qguard lang en 和 /qguard。核对 Paused 和余额。用 /qguard resume 先取消再确认，确认后只应出现草稿。无需发送测试草稿。
3. 可选的真实模型测试会消耗用量。请模型执行一个小任务并调用 qg_checkpoint，检查 /qguard 显示的交接路径。再次暂停并 /reload，核对暂停状态和语言。完成后 /qguard off。
4. 出现登录错误、查询失败或与官方明显不一致时，先停止发布，记录操作系统、Pi 版本、提供商名和简短错误。不要分享 auth.json、访问令牌、账户标识或完整请求日志。

本地验证记录为 Linux、Node 24.24.0、npm 11.21.3、Pi 1.12.0。除离线测试外，还从 npm 打出的压缩包加载扩展，用模拟 OAuth、额度和模型流验证了模拟隔夜失败后读数 100% 和 58% 时清除临时暂停、中英文切换、工具记录、余额从 60% 降至 8%、重载保持暂停、恢复至 50% 后手动解锁。模拟 Pro 仅有周额度、12 小时消耗 10 个百分点和低额度暂停均已验证。另在 Windows、Node 24.13.0、npm 11.19.0、Pi 1.12.0 下通过 37 项离线测试与 npm 打包清单检查，并将本地目录注册为 Pi 包。尚未使用实际 ChatGPT 账号联调。

## 3. 用自己的 npm 账号准备发布

在 [npm](https://www.npmjs.com/signup) 注册或登录，验证邮箱，按 [npm 官方说明](https://docs.npmjs.com/configuring-two-factor-authentication/) 开启双因素认证。自己在终端完成浏览器验证，无需将密码、验证码或令牌发给别人。

```powershell
Set-Location "$HOME\pi-tools\pi-quota-guard-v0.3.0"
$registry = "https://registry.npmjs.org/"
npm login --registry=$registry
npm whoami --registry=$registry
npm view pi-quota-guard name version --registry=$registry
```

若最后一条返回 E404，表示公开查询暂未找到该名称，并不代表已为你预留或保证允许注册。若返回已有版本，请确认包的归属。名称冲突时可用个人作用域，以下两条只在需要改名时执行。

```powershell
$owner = (npm whoami --registry=$registry).Trim()
npm pkg set "name=@$owner/pi-quota-guard"
```

改名后把两个 README 中所有 `npm:pi-quota-guard` 改为带实际作用域的名字，例如 `npm:@myname/pi-quota-guard`。package.json 已包含 GitHub 仓库地址。仓库保留源码、说明、测试和许可证；不要上传测试项目、.pi、.npmrc 或账号信息。

## 4. 预演和正式发布

先核对输出。dry-run 不会给包名占位，也不会完成公开发布。

```powershell
npm pkg get name version license keywords pi
npm run verify
npm publish --dry-run --access public --registry=$registry
```

预期公开包只含 package.json、index.js、i18n.js、quota.js、stats.js、README.md、README.zh-CN.md、CHANGELOG.md 和 LICENSE。维护者指南与测试文件保留在源码 ZIP。不要直接向 npm 上传整个源码 ZIP。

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
