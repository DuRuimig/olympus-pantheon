# OLYMPUS · 万神总殿 (`olympus-pantheon`)

**[English](./README.md)** | **简体中文**

OLYMPUS 是一个 macOS 工作台，用于查看智能体任务、检查网络配置和浏览本地记忆。按下方的沙盘说明运行 `npm run preview`，即可体验 WebGL2 界面，无需 API 密钥或管理员权限。

[![License: MIT](https://img.shields.io/badge/License-MIT-9E9482.svg)](./LICENSE)
[![NPM Dependencies](https://img.shields.io/badge/dependencies-0%20node__modules-2E5A44.svg)](./package.json)
[![Node.js](https://img.shields.io/badge/Node.js-tested%2026.4.0-3C5A78.svg)](./package.json)
[![macOS Native](https://img.shields.io/badge/macOS-Swift%20Cocoa%20%2B%20C11-11171E.svg)](./native/build.sh)

| WebGL2 帕尼尼 360° 万神圆厅 (`D-01`) | III · MUSE 刚体碰撞记忆圣瓮与双语素笺 |
| :---: | :---: |
| ![Olympus 万神圆厅](./docs/screenshots/olympus-rotunda-day.png) | ![MUSE 圣瓮内殿](./docs/screenshots/olympus-muse-urn.png) |
| **I · ZEUS 异步任务与三阶神盾（Aegis L3）裁决台** | **II · HERMES 免特权只读跨洋路由沙盘** |
| ![ZEUS 内殿](./docs/screenshots/olympus-zeus-sanctum.png) | ![HERMES 路由沙盘](./docs/screenshots/olympus-hermes-sandbox.png) |

---

## 一、为什么把窗口和菜单栏分开？

用户关闭窗口后，后台任务可能仍在运行。OLYMPUS 将界面与负责监控任务的服务分开。

- **Swift 原生窗口**。`OlympusDaemon.swift` 管理菜单栏，按需启动 `OlympusUI.swift`。关闭窗口后界面进程退出。`OlympusHerald.swift` 处理通知。[构建脚本](./native/build.sh)检查守护进程是否直接链接 WebKit。
- **本地服务**。[Node.js 总线](./src/bus.mjs)按需加载各模块并向界面推送事件。启动参数 `--max-old-space-size=48` 将 V8 老生代空间限制在 48 MiB，进程总内存还包括其他分配。
- **浏览器沙盘**。用示例记录和模拟路由体验界面。无需启动可选的 C11 代理。该预览无法验证原生应用待机内存或持续帧率。

---

## 二、四层解耦系统架构图

```mermaid
flowchart TB
  subgraph L1["第一层 · macOS 原生双进程瞬态壳 (Swift / Cocoa)"]
    Hestia["OlympusDaemon (HESTIA)<br/>Cocoa 菜单栏与进程管理"]
    UI["OlympusUI<br/>按需启动的 WKWebView 窗口"]
    Herald["OlympusHerald.app<br/>按需处理通知"]
  end

  subgraph L2["第二层 · Node.js 本地服务 · V8 老生代限制 48 MiB"]
    Bus["src/bus.mjs (127.0.0.1:17880)<br/>Host/Origin/Token 守卫 · 动态懒加载 · 关窗自动 GC"]
    Zeus["I · ZEUS 雷霆统帅内殿<br/>异步任务引擎 · 检查点目标 96 KiB · Aegis 三阶神盾 · MCP 桥"]
    HermesJS["II · HERMES 跨界路由控制面<br/>339 条规则合成器 · 零遮蔽校验器 · 免特权只读沙盘"]
    MuseAdapter["III · MUSE<br/>单窗令牌 · 默认可见 26 条演示记录"]
  end

  subgraph L3["第三层 · WebGL2 空间几何与刚体器物前端 (零前端框架依赖)"]
    Rotunda["万神圆厅 (Rotunda)<br/>GLSL ES 3.00 帕尼尼 360° · 逆变换纯三维拾取"]
    Sanctums["三座差异化器物内殿<br/>ZEUS 浑天钟与裁决台 · HERMES 太平洋大圆罗经 · MUSE 球柱刚体圣瓮"]
  end

  subgraph L4["第四层 · 可选特权网络数据面与外部记忆引擎"]
    CGuard["native/hermes-c-guard (含 C 头文件共 4,175 行)<br/>root:wheel 04755 事务代理 · kqueue 进程监控"]
    ExternalMihomo["用户外部自备 Mihomo 内核<br/>纯进程 / HTTP 边界通信 (仓库不打包)"]
    ExternalMuse["同级 MUSE 跨端记忆引擎 (../muse-memory-hub)<br/>四舱 SQLite FTS5 · Gemini 脱敏会话交接"]
  end

  Hestia -->|"托管总线并采样 ri_phys_footprint"| Bus
  Hestia -->|"按需瞬态拉起"| UI
  UI <-->|"SSE + REST + 16 KiB 分块字体流"| Bus
  UI --> Rotunda
  Rotunda --> Sanctums
  Bus --> Zeus
  Bus --> HermesJS
  Bus --> MuseAdapter
  Zeus -->|"L3 高危敕书双端告警"| Herald
  Herald -->|"X-Olympus-Token 原子回传"| Bus
  HermesJS -->|"匿名管道 FD + SHA-256 摘要对账"| CGuard
  CGuard -->|"execve + 继承 flock 排他锁"| ExternalMihomo
  MuseAdapter -.->|"自动探测挂载或回退内置沙盘"| ExternalMuse
```

---

## 三、快速体验指南

### 方式一 浏览器沙盘

实测环境为 macOS arm64、**Node.js 26.4.0**。请使用支持 WebGL2 的浏览器。`package.json` 按[内置 SQLite 的可用版本](https://nodejs.org/api/sqlite.html)声明运行环境，其他版本尚未逐一验证。无需安装 npm 包或编译。请在仓库根目录选择空闲端口和独立临时目录。

```bash
OLYMPUS_PORT=18990 OLYMPUS_DATA_DIR="$(mktemp -d)" ZEUS_HERALD_DRY_RUN=1 npm run preview
```

在浏览器打开 `http://127.0.0.1:18990`，结束时按 `Ctrl+C` 停止服务。临时目录可能保留预览数据。

- 旋转圆厅，选择一扇门进入对应工作区。
- **ZEUS** 展示后台任务及审批示例。
- **HERMES** 以只读方式展示模拟路由。
- **MUSE** 加载 [28 条虚构记录](./config/demo-capsules.json)，默认显示 26 条，另有 2 条锁定示例。记录用于展示界面，不能作为性能测试依据。

### 方式二：构建 macOS 原生双进程 `.app` 壳层

在安装了 Xcode Command Line Tools（`swiftc`）的 macOS 13+ 上执行：

```bash
bash native/build.sh
```

默认安全输出至仓库内 `./dist/Olympus.app` 与 `./dist/OlympusHerald.app`（不会覆盖 `/Applications`，仅当显式传入 `--install-applications` 时才安装至系统应用目录），并在构建期自动通过 `otool -L` 校验常驻守护 `Olympus` 未直接链接 WebKit。

### 方式三：可选的 `II · HERMES` 纯 C11 特权代理编译核验

代理共有 4 个 C 源文件和 3 个头文件，含注释和空行共 4,175 行。以下命令以普通用户身份执行编译检查（`-std=c11 -O2 -Wall -Wextra -Werror`）。

```bash
make -C native/hermes-c-guard check
```

> 编译仅验证构建过程。真实网络变更还需额外软件和权限，沙盘无需这些条件。

---

## 四、子系统设计

1. **WebGL2 投影与拾取**。[渲染器](./public/rotunda-gl.js)绘制柱廊和穹顶。`pickDoorAtClientPoint()` 根据指针位置反推出场景中的射线。运动结束后，渲染循环停止申请新帧。
2. **ZEUS 任务恢复**。[任务执行器](./src/zeus/task-runner.mjs)按优先级精简检查点，大小目标为 96 KiB。工具回执用于减少中断恢复时的重复操作。高风险任务需审批，通过数据库条件更新处理并发确认。
3. **HERMES 配置变更**。[C11 代理](./native/hermes-c-guard/)检查候选配置。子进程连续崩溃后，监控逻辑会尝试恢复已保存的设置。隔离测试通过总线、路由、引擎与客户端四层检查限制对在线代理的访问。
4. **MUSE 记忆浏览**。[渲染器](./public/sanctums/muse-renderer.js)复用预计算贴图，连续 16 帧运动趋于平稳后暂停物理模拟。[适配器](./src/deities/muse.mjs)使用短期窗口令牌控制锁定记录的显示，与助手会话权限分开。

---

## 五、验证与扩展测试

实测环境为 macOS arm64、Node.js 26.4.0。`npm test` 通过 **2 套共 26 项检查**，其中清理模块 10 项、Batch A 16 项。下列其余 7 个脚本需另行运行。部分脚本依赖 `/usr/bin/python3` 下的 `reportlab`、`python-docx`、`pypdf`、Pillow 或兼容的 Chromium。

```bash
# 运行 HERMES 备份清理与十维就绪单测 + ZEUS 核心安全门禁与宿主机金丝雀单测
npm test

# 运行其余专项隔离回归套件（防 SSRF、工作流 Checkpoint、MCP 桥接、双栖 60s 租约）
node scripts/zeus-audit/wave1_tools.test.mjs
node scripts/zeus-audit/wave2_workflow.test.mjs
node scripts/zeus-audit/wave3_ecosystem.test.mjs
node scripts/zeus-audit/outpost_la.test.mjs
node scripts/zeus-audit/practical_5.test.mjs
node scripts/zeus-audit/ai_daily_briefing.test.mjs
node scripts/zeus-audit/gpt_batch_verify.test.mjs

# 编译校验 C11 特权代理 (-std=c11 -O2 -Wall -Wextra -Werror)
npm run build:c-guard
```

**扩展测试结果**。首次在干净环境中运行，9 套中有 6 套完整通过。`wave3_ecosystem` 在两次运行中出现不同的断言失败，提供已有 Python 依赖后另一次运行通过。`wave1_tools` 起初缺少 `reportlab`，补充依赖后 PDF 步骤仍未完成。`ai_daily_briefing` 出现浏览器超时，13 项中通过 3 项。浏览器渲染问题仍待排查。

[工程记录](./docs/ENGINEERING_POSTMORTEMS.md)收录了四个开发案例。

---

## 六、第三方外部工具协议边界与已知安全模型限制

### 开源协议与版权合规声明
1. 项目代码采用 [MIT License](./LICENSE) 授权。开发过程中使用了 AI 编程工具辅助，外部工具遵循各自的许可。
2. 仓库不含 `mihomo` 二进制和 GeoIP 数据库。可选集成通过独立进程和本地 HTTP 接口通信。
3. **系统字库版权边界（不含 Apple `.ttc` 字体文件）**：本仓库 `public/assets/` **不包含**任何 Apple 系统内置字体文件。在 macOS 上运行时，`src/bus.mjs` 从系统路径 `/System/Library/...` 以 `16 KB` 分块流读取本地书法字体，在其他平台上自动无缝回退至标准衬线/书法 CSS 字体栈。

### 威胁模型与已知限制（Threat Model & Known Limitations）
- **单机单管理员 `uid` 威胁模型边界**：OLYMPUS 面向个人单管理员工作站（C11 代理在编译期通过 `-DALLOWED_UID` 绑定唯一授权 UID）。控制总线的 `Host`、精确端口 `Origin`、`Sec-Fetch-Site` 与本机 `0600` `api.token` 旨在纵深防御**浏览器侧跨站攻击（CSRF、恶意网页探测、DNS Rebinding）**，而非防御已获得同一 macOS 登录用户 `uid` 代码执行权限的本地同权进程。
- **网络边界**。实际结果取决于本地网络引擎、接口与规则。浏览器预览不验证实际路由和系统启动期间的行为。
