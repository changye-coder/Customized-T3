<p align="center">
  <a href="https://github.com/changye-coder/J3-Code/releases">
    <img src="./assets/prod/t3-black-web-icon-192x192.png" width="80" height="80" alt="J3 Code logo" />
  </a>
</p>

<h1 align="center">J3 Code</h1>

<p align="center">
  基于开源项目 <a href="https://github.com/pingdotgg/t3code">pingdotgg/t3code</a> 的<strong>非官方自用/协作定制版</strong>（与 T3 Tools, Inc. 无关联或背书关系）。<br />
  J3 Code 独立品牌与工业图标 · 隐私遥测默认彻底关闭 · Antigravity 历史导入 / 额度回归 / Build-Plan · 托盘后台运行 &amp; Ctrl+Tab 切换 · Tailscale / 局域网免 HTTPS 互联 · 干净直连版 Android APK
</p>

<p align="center">
  <a href="https://github.com/changye-coder/J3-Code/releases/latest"><strong>下载最新版 (v0.1.15-j3-r1)</strong></a> ·
  <a href="https://github.com/changye-coder/J3-Code/releases/download/0.1.15-j3-r1/J3-Code-0.1.15-x64.exe">Windows 安装包</a> ·
  <a href="https://github.com/changye-coder/J3-Code/releases/download/0.1.15-j3-r1/J3-Code-Clean-0.1.15-arm64-v8a.apk">Android 干净版 APK</a> ·
  <a href="https://github.com/changye-coder/J3-Code/releases">全部 Releases</a> ·
  <a href="./docs/README.md">文档</a>
</p>

<p align="center">
  <a href="https://github.com/changye-coder/J3-Code/releases">
    <img src="./.github/readme/hero.webp" width="100%" alt="J3 Code desktop and mobile preview" />
  </a>
</p>

## 本定制版主要改动（基于上游 `v0.1.16-nightly` 同步与精选定制）

- **协作模式（Collaborate）、原生审批卡与工作树折叠回收（桌面端 + 移动端同步支持）**：
  - 在 **设置 → 协作** 中可预先配置默认的**主协调模型（大脑/经理）**、**默认干活模型（执行子代理）**、默认工作区隔离方式（共享 / 独立 worktree）与**确认策略**（每次确认 / 自适应 / 全自动）；
  - 桌面端输入框底部采用**紧凑单胶囊下拉菜单**整合 **Build / Plan / Collaborate** 模式切换与协作策略快捷配置，移动端同样提供模式与协作策略切换；
  - 统一**高亮审批/提问卡片**与输入栏上方悬浮圆角卡片视觉，内置跨提供方 `t3_ask_user` 确认工具，并在非完全访问模式下由 MCP 审批直连原生审批卡片；
  - Web / Mobile 分支选择器按记录归属默认折叠委派**子代理工作树**，删除主对话时按可回收条件与设置联动清理关联独占 worktree 与临时分支；Web 端分支选择器按「本地 / 远端」分组展示，支持在 **设置 → 提供方** 单独控制 Plan 模式显示（`自动 / 始终显示 / 隐藏`）。
- **J3 Code 独立品牌与三渠道工业图标体系**：Web / Desktop / Mobile 全端重塑为 **J3 Code** 品牌，配套 Prod（纯黑协议黄）/ Dev（深海蓝图网格）/ Nightly（量子紫标定点阵）三套工业风格图标与 Nightly 工业点阵侧边栏顶栏；工作树默认分支前缀改为 `j3`，桌面安装包元数据切换为 `J3 Code` / `J3-Code-*` 并兼容旧版 `T3 Code` 升级覆盖，同时完整保留 `~/.t3/userdata`、`appId` 与 `t3code://` 协议以保障数据与上游低冲突兼容。
- **隐私加固（默认彻底禁发）**：桌面端、服务端与移动端所有产品遥测、连接追踪、崩溃上报与设备分析标识均改为**默认关闭**（`T3CODE_TELEMETRY_ENABLED=false`），未显式开启时绝不向外部上报，也不在磁盘生成匿名追踪 ID。
- **Antigravity 增强与历史会话导入**：
  - **IDE / CLI 历史会话导入**：自动发现本地 Antigravity IDE / 2.0 App 与 CLI 历史会话（IDE/CLI 独立上限互不挤占、多实例状态严格隔离），通过 SQLite 只读备份与完整性校验克隆原生会话状态以直接续聊（不可用时自动降级为纯历史只读），默认按原工作区及 `trackedFolders` 自动匹配/创建项目，并支持欢迎页按 Agent 来源筛选与多入口导入；
  - 保留 **Build / Plan 界面模式切换**（并修复切换后发送仍沿用旧模式的问题）；
  - 已同步上游最新 Antigravity 改进与精选 PR：通过 `agy usage` **恢复额度/配额显示**、读取 `~/.gemini` 全局 MCP 与子代理首轮 MCP、Auto 模式免审批运行全部 T3 MCP 工具（`#47772`）、中途插话不误标读取失败（`#45586`）、JSON 配额报错保留重置时间（`#47723`）、Windows 范围读取保留 CRLF（`#47371`）、Antigravity 1.5.16+ Google 登录态留存 profile（`#41982`）与 Gemini theme schema 兼容（`#36488`）。
- **桌面效率与性能升级**：
  - **托盘后台运行**（`#32496`）：可在 **Settings → Labs → Keep running in tray** 开启，关闭窗口后最小化到系统托盘，保持后台 Agent 与远程连接不断开；
  - **`Ctrl+Tab` 最近会话切换器**（`#36480`）、输入框 `:` 展开本地 Skill 到提示词（`#45126`）、跨项目移动会话、Plan 文本引用、助手回复不再隐藏在折叠块中；
  - **实时 Token 速率与提示词缓存命中率**统计，叠加前端渲染重渲染优化（`#48244`）与未改文件轮次免重复 git 快照提速。
- **中国模型与自定义 API 一键预设**：在 **设置 → 提供方 → 添加提供方** 中直接提供 **DeepSeek、智谱 GLM、Kimi、MiniMax、阿里云百炼 Qwen、硅基流动 SiliconFlow、OpenRouter 与自定义兼容接口** 一键向导，同时支持 **Claude（Anthropic 兼容）** 与 **Codex（OpenAI 兼容）** 引擎；填入 API Key 后可实时**检测连接并拉取远端可用模型**，自由勾选要导入的模型与默认模型（不再默认塞入 Claude 内置模型）。
- **Windows / 中文与局域网互联增强**：
  - **Tailscale 免 HTTPS（`*.ts.net` MagicDNS HTTP）+ 私网局域网 IP（`10.x` / `172.16-31.x` / `192.168.x`）纯 HTTP 互联**（融合 `#48213` + `#29709`，加密通道优先且不降级）；
  - 大 GBK 文本与 CSV 首屏预览正确保留中文不乱码（`#48133`、`#48146`），修复 Windows 终端粘贴 CRLF 多空行问题（`#48112`），全量同步 GT v12 中文翻译目录。
- **干净直连版 Android APK**：独立包名 `com.t3tools.t3code.custom`（应用名 **J3 Code Clean**，可与官方版共存），原生层彻底剔除 `expo-observe`，移除 Axiom / Expo OTA / Relay 端点，使用自定义私有正式密钥签名，支持 Tailscale / 局域网扫码直连电脑端。

## 下载与安装（本仓库定制版）

> 请勿使用上游官方 `t3.codes` 下载页或 `winget` / `brew` / 应用商店安装——那些均为官方原版，不包含本仓库的隐私加固与 Build/Plan 定制。

### Windows 桌面端（推荐）

前往本仓库 **[Releases · `0.1.15-j3-r1`](https://github.com/changye-coder/J3-Code/releases/tag/0.1.15-j3-r1)**（或 [Latest Release](https://github.com/changye-coder/J3-Code/releases/latest)）下载安装包（支持自选安装目录，覆盖安装保留历史会话与配对配置）：

- 直链下载：[`J3-Code-0.1.15-x64.exe`](https://github.com/changye-coder/J3-Code/releases/download/0.1.15-j3-r1/J3-Code-0.1.15-x64.exe)

### Android 手机端（干净直连版）

前往本仓库 **[Releases · `0.1.15-j3-r1`](https://github.com/changye-coder/J3-Code/releases/tag/0.1.15-j3-r1)** 下载 APK（`arm64-v8a`，已采用永久私有发布密钥签名，可直接覆盖安装并保留 Tailscale 配置）：

- 直链下载：[`J3-Code-Clean-0.1.15-arm64-v8a.apk`](https://github.com/changye-coder/J3-Code/releases/download/0.1.15-j3-r1/J3-Code-Clean-0.1.15-arm64-v8a.apk)
- 连接电脑：电脑端与手机端登录同一 **Tailscale** 账号（或在同局域网）→ 电脑端 **Settings → Sharing & access → `+ Create link`** → 选择 Tailscale 地址生成二维码 → 手机端扫码直连。
- 需要自己云端编译新版 APK 时，可直接在仓库 **Actions → Build Custom Clean Android APK → Run workflow** 手动触发。

### 从源码自行构建

```bash
git clone https://github.com/changye-coder/J3-Code.git
cd J3-Code
vp install
# 构建 Windows x64 安装包（如已预编译 resource-monitor，可加 T3CODE_DESKTOP_REUSE_RESOURCE_MONITOR=true）
node scripts/build-desktop-artifact.ts --platform win --target nsis --arch x64
```

### 登录至少一个 Agent

启动后至少需要在本机安装并登录一个 Agent（例如 Claude Code `claude auth login`、Codex CLI `codex login` 或 Google Antigravity CLI `agy`）。详见 [Provider setup](./docs/user/install.md#providers)。

---

## Upstream Overview (T3 Code)

T3 Code runs the coding agents on your machine and gives them one fast interface. Start a thread at your desk, then approve the next step from your phone.

It works with Claude Code, Codex, OpenCode, Grok Build, Antigravity, Kiro, Pi, Muse Code, fx, and any [ACP](./docs/user/providers-acp.md) agent. If an agent is set up on your computer, T3 Code can control it.

- **Your subscriptions.** Drives the agents you are already signed in to without reselling tokens.
- **Every agent in one place.** Change models in the middle of a thread, or delegate across agents.
- **Desktop, web, and phone.** One server, and every client shows the same threads.
- **Remote ready.** Connect over your local network or Tailscale ([remote access](./docs/user/remote-access.md)).
- **Git built in.** Each thread can work in its own worktree with built-in diff, commit, push, and PR workflows.

## Documentation

- [Install and first run](./docs/user/install.md)
- [Remote access from a phone or another machine](./docs/user/remote-access.md)
- [Permission modes](./docs/user/permission-modes.md)
- [Source control](./docs/user/source-control.md)
- [Connect outside agents over MCP](./docs/user/outside-agents.md)
- [FAQ](./docs/user/faq.md)

[All docs](./docs/README.md) has the full list.

## Contributing

We have limited review capacity. Small, focused fixes are the most likely to be merged. Features need an approved discussion first.

- Read [CONTRIBUTING.md](./CONTRIBUTING.md) before you report a bug or open a pull request.
- Put feature requests in [Ideas](https://github.com/pingdotgg/t3code/discussions/categories/ideas).
- Build from source with the [development runbook](./docs/operations/00_development.md#first-checkout). The [architecture overview](./docs/internals/01_architecture.md) explains how it works.
- Get help in [Discord](https://discord.gg/jn4EGJjrvv).

## License

The source code in this repository is licensed under the [MIT License](./LICENSE).

## Trademarks and forks

The MIT license applies **only to the source code**. It does not grant any rights to T3 Tools, Inc.'s trademarks, branding, or trade dress, including the **T3 Code** name, wordmark, logos, and application icons.

If you fork, redistribute, or build on T3 Code's source code:

- **Use your own branding.** Replace the T3 Code name, wordmark, logos, and application icons in any public fork, redistributed build, website, package, or app store listing.
- **Be explicitly clear that your project is unofficial.** Do not use the T3 Code name, wordmark, logo, or branding in your own projects without making it unmistakably clear that your project is unofficial and not affiliated with or endorsed by T3 Tools, Inc.

Using our name, wordmark, logo, or branding in a way that suggests official status or affiliation is trademark infringement and unlawful. **Any project indicating or implying that it is an official version of T3 Code when it is not will be pursued to the full extent of the law.**

See [TRADEMARK.md](./TRADEMARK.md) for the full trademark and branding policy.
