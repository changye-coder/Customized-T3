<p align="center">
  <a href="https://github.com/changye-coder/Customized-T3/releases">
    <img src="./assets/prod/t3-black-web-icon-192x192.png" width="80" height="80" alt="Customized-T3 logo" />
  </a>
</p>

<h1 align="center">Customized-T3 (Unofficial Fork)</h1>

<p align="center">
  基于开源项目 <a href="https://github.com/pingdotgg/t3code">pingdotgg/t3code</a> 的<strong>非官方自用/协作定制版</strong>（与 T3 Tools, Inc. 无关联或背书关系）。<br />
  隐私遥测默认彻底关闭 · Antigravity IDE/CLI 历史会话导入与 Build/Plan 切换 · 实时 Token 速率与缓存命中率 · 干净直连版 Android APK
</p>

<p align="center">
  <a href="https://github.com/changye-coder/Customized-T3/releases/tag/0.1.13-r2"><strong>下载 Windows 安装包 (v0.1.13-r2)</strong></a> ·
  <a href="https://github.com/changye-coder/Customized-T3/releases/tag/android-clean-20261129-2eaf774327"><strong>下载 Android 干净版 APK</strong></a> ·
  <a href="https://github.com/changye-coder/Customized-T3/releases">全部 Releases</a> ·
  <a href="./docs/README.md">文档</a>
</p>

<p align="center">
  <a href="https://github.com/changye-coder/Customized-T3/releases">
    <img src="./.github/readme/hero.webp" width="100%" alt="Customized-T3 desktop and mobile preview" />
  </a>
</p>

## 本定制版主要改动（基于上游 `0.1.13`）

- **隐私加固（默认彻底禁发）**：桌面端、服务端与移动端所有产品遥测、连接追踪、崩溃上报与设备分析标识均改为**默认关闭**（`T3CODE_TELEMETRY_ENABLED=false`），未显式开启时绝不向外部上报，也不在磁盘生成匿名追踪 ID。
- **Antigravity 增强与历史会话导入**：
  - **IDE / CLI 历史会话导入**：自动发现本地 Antigravity IDE / 2.0 App 与 CLI 历史会话，通过 SQLite 只读备份与完整性校验克隆原生会话状态（支持导入后直接续聊，不可用时自动降级为纯历史只读模式），默认按原工作区自动匹配/创建项目，并支持欢迎页按 Agent 来源筛选及侧栏/设置多入口导入；
  - 保留 **Build / Plan 界面模式切换**（并修复切换后发送仍沿用旧模式的问题）；
  - 已同步上游 `0.1.13` 全部 Antigravity / ACP 改进：可选 T3 MCP 工具按需延迟加载（大幅省上下文 Token）、中途插话 404 与原生会话丢失自动恢复、静默流/子 Agent 空闲防卡死、保留宿主 `TEMP/TMP`、`AGY_CLI_DISABLE_AUTO_UPDATE=true`、移除 `zed` 伪装并停用内部配额探测（需 `agy >= 1.5.1`）。
- **实时 Token 速率与提示词缓存命中率**：支持查看实时 Token 输出速率与提示词缓存命中率统计。
- **干净直连版 Android APK**：独立包名 `com.t3tools.t3code.custom`（应用名 **T3 Code Clean**，可与官方版共存），原生层彻底剔除 `expo-observe`，移除 Axiom / Expo OTA / Relay 端点，使用自定义私有正式密钥签名，支持 Tailscale / 局域网扫码直连电脑端。

## 下载与安装（本仓库定制版）

> 请勿使用上游官方 `t3.codes` 下载页或 `winget` / `brew` / 应用商店安装——那些均为官方原版，不包含本仓库的隐私加固与 Build/Plan 定制。

### Windows 桌面端（推荐）

前往本仓库 **[Releases · `0.1.13-r2`](https://github.com/changye-coder/Customized-T3/releases/tag/0.1.13-r2)** 下载安装包（直接覆盖安装即可，保留历史会话与配对配置）：

- 直链下载：[`T3-Code-0.1.13-x64.exe`](https://github.com/changye-coder/Customized-T3/releases/download/0.1.13-r2/T3-Code-0.1.13-x64.exe)

### Android 手机端（干净直连版）

前往本仓库 **[Releases · `android-clean-20261129-2eaf774327`](https://github.com/changye-coder/Customized-T3/releases/tag/android-clean-20261129-2eaf774327)** 下载 APK（`arm64-v8a`）：

- 直链下载：[`T3-Code-Clean-Android-arm64-v8a-2eaf774327.apk`](https://github.com/changye-coder/Customized-T3/releases/download/android-clean-20261129-2eaf774327/T3-Code-Clean-Android-arm64-v8a-2eaf774327.apk)
- 连接电脑：电脑端与手机端登录同一 **Tailscale** 账号（或在同局域网）→ 电脑端 **Settings → Sharing & access → `+ Create link`** → 选择 Tailscale 地址生成二维码 → 手机端扫码直连。
- 需要自己云端编译新版 APK 时，可直接在仓库 **Actions → Build Custom Clean Android APK → Run workflow** 手动触发。

### 从源码自行构建

```bash
git clone https://github.com/changye-coder/Customized-T3.git
cd Customized-T3
vp install
# 构建 Windows x64 安装包（如已预编译 resource-monitor，可加 T3CODE_DESKTOP_REUSE_RESOURCE_MONITOR=true）
node scripts/build-desktop-artifact.ts --platform win --target nsis --arch x64
```

### 登录至少一个 Agent

启动后至少需要在本机安装并登录一个 Agent（例如 Claude Code `claude auth login`、Codex CLI `codex login` 或 Google Antigravity CLI `agy`）。详见 [Provider setup](./docs/user/install.md#providers)。

---

## Upstream Overview (T3 Code)

T3 Code runs the coding agents on your machine and gives them one fast interface. Start a thread at your desk, then approve the next step from your phone.

It works with Claude Code, Codex, Cursor, OpenCode, Grok Build, Antigravity, Kiro, Pi, Muse Code, fx, and any [ACP](./docs/user/providers-acp.md) agent. If an agent is set up on your computer, T3 Code can control it.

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
