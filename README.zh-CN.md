# OLYMPUS · 万神总殿 (`olympus-pantheon`)

**[English](./README.md)** | **简体中文**

> **待机物理内存 `< 41 MB` 的 macOS 原生双进程 AI 统帅工作台、`120fps` WebGL2 保角帕尼尼 `360°` 万神圆厅、`0 node_modules` 单端口控制总线（`48 MB` V8 堆硬上限）与纯 C11 特权网络事务代理。**

[![License: MIT](https://img.shields.io/badge/License-MIT-9E9482.svg)](./LICENSE)
[![NPM Dependencies](https://img.shields.io/badge/dependencies-0%20node__modules-2E5A44.svg)](./package.json)
[![Node.js](https://img.shields.io/badge/Node.js-%3E%3D22.5%20ESM-3C5A78.svg)](./package.json)
[![macOS Native](https://img.shields.io/badge/macOS-Swift%20Cocoa%20%2B%20C11-11171E.svg)](./native/build.sh)

| WebGL2 保角立体帕尼尼 360° 万神圆厅 (`D-01`) | III · MUSE 刚体碰撞记忆圣瓮与双语素笺 |
| :---: | :---: |
| ![Olympus 万神圆厅](./docs/screenshots/olympus-rotunda-day.png) | ![MUSE 圣瓮内殿](./docs/screenshots/olympus-muse-urn.png) |
| **I · ZEUS 异步任务与三阶神盾（Aegis L3）裁决台** | **II · HERMES 免特权只读跨洋路由沙盘** |
| ![ZEUS 内殿](./docs/screenshots/olympus-zeus-sanctum.png) | ![HERMES 路由沙盘](./docs/screenshots/olympus-hermes-sandbox.png) |

---

## 一、架构核心命题：为什么要这样设计 OLYMPUS？

在同时重度使用多款 AI Coding Agents（Gemini / Antigravity、OpenAI Codex、Claude Code、ZCode）的日常研发中，常见的 Electron / WebView 常驻桌面工具往往在菜单栏静置时仍吞噬 `300–800 MB` 物理内存，且存在多端记忆串味、长会话被工具废料撑爆以及跨区网络特征分裂等系统性痛点。

**OLYMPUS** 以系统级基础设施的严苛标准设定了三条底层工程不变量（Invariants）：

1. **Swift 双进程瞬态原生壳：常驻守护 `10.4–17.7 MB`，关窗即刻释放 `~220 MB` WebKit 显存**
   - **常驻守护 `OlympusDaemon.swift`（代号 `HESTIA`）**：纯 `Cocoa` 状态栏守护进程（`LSUIElement = true`），构建脚本 [`native/build.sh`](./native/build.sh) 强制执行 `otool -L` 门禁校验 **0 WebKit 动态库链接**；直接调用 Darwin 内核接口 `proc_pid_rusage(RUSAGE_INFO_V4)` 采样真实物理内存 `ri_phys_footprint`（实测仅 **`10.4 ~ 17.7 MB`**，静置 **`0.0% CPU`**）。
   - **按需瞬态视窗 `OlympusUI.swift`**：`1376:768` 比例锁矢量缩放无边框 `WKWebView` 视窗。启动时保持透明深石底色，待前端 WebGL2 纹理上传完毕发出 `firstFrameReady` 信号后再以 `0.36s` CoreAnimation 曲线平滑浮现（**彻底消灭 WebView 启动白闪**）；**关闭窗口瞬间调用 `Darwin.exit(0)`**，将 `~220 MB` WebKit 与 Metal 渲染内存 100% 归零交还操作系统。
   - **微型原生通知信使 `OlympusHerald.swift`**：独立编译为零常驻微包 `OlympusHerald.app` 瞬启即退，在关窗后台弹出带「准奏放行 / 驳回」交互按钮的 macOS 右上角原生横幅，同时免除重签主应用导致的 macOS TCC 系统权限（`CDHash`）失效问题。
2. **全栈 `0 node_modules` 与 `48 MB` V8 老生代堆硬上限**
   - [`package.json`](./package.json) 声明 **`0` 个第三方 NPM 依赖**。HTTP 服务、SSE 慢客户端背压驱逐、Node 22 原生 `node:sqlite` WAL 持久化、`AES-256-GCM` 密钥保险箱、防 DNS 重绑定 SSRF 守卫、双传输（Streamable HTTP + Stdio）MCP 客户端桥接以及 C11 严格 JSON 解析器（`cjson_strict.c`）全部基于系统与语言标准库自研。
   - 控制总线 [`src/bus.mjs`](./src/bus.mjs) 严格运行于 `--expose-gc --max-old-space-size=48` 之下，按 `/api/<deity>/*` 首次访问动态 `import()` 懒加载业务神殿，并在视窗关闭断开 SSE 后自动执行 `global.gc()` 回收老生代堆。
3. **免密钥 / 免特权「开箱即用优雅降级沙盘（Demo Sandbox Mode）」**
   - 无需安装 `setuid-root` 守护、无需申请飞书企业机器人、无需配置任何付费代理节点，克隆仓库后**一行命令即可在任意桌面浏览器完整交互体验万神圆厅与三座核心内殿**。

---

## 二、四层解耦系统架构图

```mermaid
flowchart TB
  subgraph L1["第一层 · macOS 原生双进程瞬态壳 (Swift / Cocoa)"]
    Hestia["OlympusDaemon (HESTIA)<br/>纯 Cocoa · 0 WebKit 链接 · 10.4-17.7 MB"]
    UI["OlympusUI<br/>1376:768 比例锁无边框视窗 · 关窗 Darwin.exit(0) 显存归零"]
    Herald["OlympusHerald.app<br/>0 MB 常驻右上角交互通知微包"]
  end

  subgraph L2["第二层 · 零依赖单端口本地控制总线 (Node.js 22+ ESM · <= 48 MB V8 堆)"]
    Bus["src/bus.mjs (127.0.0.1:17880)<br/>Host/Origin/Token 守卫 · 动态懒加载 · 关窗自动 GC"]
    Zeus["I · ZEUS 雷霆统帅内殿<br/>异步任务引擎 · <=96KB 结构化 Checkpoint · Aegis 三阶神盾 · MCP 桥"]
    HermesJS["II · HERMES 跨界路由控制面<br/>339 条规则合成器 · 零遮蔽校验器 · 免特权只读沙盘"]
    MuseAdapter["III · MUSE 记忆内殿适配层<br/>单窗短期能力令牌 · 内置 24 枚公开胶囊演示回退"]
  end

  subgraph L3["第三层 · WebGL2 空间几何与刚体器物前端 (零前端框架依赖)"]
    Rotunda["万神圆厅 (Rotunda)<br/>120fps GLSL ES 3.00 保角帕尼尼 360° · 逆变换纯三维拾取"]
    Sanctums["三座差异化器物内殿<br/>ZEUS 浑天钟与裁决台 · HERMES 太平洋大圆罗经 · MUSE 球柱刚体圣瓮"]
  end

  subgraph L4["第四层 · 可选特权网络数据面与外部记忆引擎"]
    CGuard["native/hermes-c-guard (4,175 行纯 C11)<br/>root:wheel 04755 事务代理 · kqueue 守望与崩溃自救"]
    ExternalMihomo["用户外部自备 Mihomo 内核<br/>纯进程 / HTTP 边界通信 (仓库不打包 · GPL 物理隔离)"]
    ExternalMuse["同级 MUSE 跨端记忆引擎 (../muse-memory-hub)<br/>四舱 SQLite FTS5 · 100% 原话无损会话接力"]
  end

  Hestia -->|"托管总线并采样 ri_phys_footprint"| Bus
  Hestia -->|"按需瞬态拉起"| UI
  UI <-->|"SSE + REST + 16KB 零拷贝系统字体流"| Bus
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

### 方式一：跨平台浏览器免编译沙盘预览（推荐首步体验）

仅需 **Node.js `>= 22.5.0`**（使用内置 `node:sqlite`，**无需 `npm install`**，零宿主机网络或系统配置改动）：

```bash
npm run preview
# 或指定独立端口与临时数据目录运行：
OLYMPUS_PORT=18880 OLYMPUS_DATA_DIR=/tmp/olympus-demo npm run preview
```

在浏览器打开 **`http://127.0.0.1:17880`**（或你指定的 `OLYMPUS_PORT`）即可完整交互体验：

- **门外万神圆厅（Rotunda）**：拖拽或滚轮旋转 `120fps` WebGL2 保角帕尼尼 `360°` 八门科林斯柱圆厅；点击穹顶中央**天眼（Oculus）**在 `240ms` 内丝滑切换 `D-01` 帕罗斯雪花玉白昼与 `N-03` 星夜玄武岩双境；操作底部机械星盘精准跃迁。
- **`I · ZEUS` 雷霆内殿**：未配置飞书时自动运行于 **`Local Sovereign Mode`（本殿独立执政态）**，完整开放四屏花体工作台、本机负载体检、待办提醒，以及预置的 **Aegis L3 神盾演练敕书（`W-DEMO01`）**——可直接点击「准奏放行」或「驳回」体验单条原子 SQL 状态机流转（0 真实 Shell 执行）。
- **`II · HERMES` 跨界内殿**：未安装特权守护时自动进入 **`Read-Only Sandbox Preview Mode`（只读沙盘预览模式）**，基于 RFC 5737 标准文档示例 IP（`198.51.100.42` / `203.0.113.88`）完整呈现四屏跨洋大圆航线海图、太平洋子午分流罗经、339 条动静分离规则检阅器与十维就绪星盘，绝不触碰宿主机网络。
- **`III · MUSE` 缪斯内殿**：未挂载外部 `memory_hub.sqlite` 时自动加载 [`config/demo-capsules.json`](./config/demo-capsules.json)（24 枚精心编写的系统架构、WebGL2 几何、C11 事务代理与三维视觉数学公开记忆胶囊），直接把玩 **L1 九热区漫射光主殿**、**L2 三维球柱刚体碰撞手摇圣瓮**、**六层藏书阁双开无标题素笺**以及单窗短暂解锁 `SANCTUARY` 私密圣龛。

### 方式二：构建 macOS 原生双进程 `.app` 壳层

在安装了 Xcode Command Line Tools（`swiftc`）的 macOS 13+ 上执行：

```bash
bash native/build.sh
```

默认安全输出至仓库内 `./dist/Olympus.app` 与 `./dist/OlympusHerald.app`（不会覆盖 `/Applications`，仅当显式传入 `--install-applications` 时才安装至系统应用目录），并在构建期自动通过 `otool -L` 校验常驻守护 `Olympus` 零 WebKit 链接。

### 方式三：可选的 `II · HERMES` 纯 C11 特权代理编译核验

在普通非 root 用户态下执行严格编译校验（`-std=c11 -O2 -Wall -Wextra -Werror`，通过 `-DALLOWED_UID=$(shell id -u)` 动态注入当前用户 UID，零硬编码路径）：

```bash
make -C native/hermes-c-guard check
```

> **高阶真机网络接管说明**：若需在 macOS 上激活真实 `utun` 路由管理，需自行安装上游 `mihomo` 内核至 `/Library/Application Support/Olympus/hermes/bin/mihomo-core`，手动执行 `sudo make -C native/hermes-c-guard install`，并参照 [`config/presets.example.json`](./config/presets.example.json) 在本地未追踪的 `data/hermes/presets.local.json`（`0600` 权限，已列入 `.gitignore`）中填入自有节点。

---

## 四、各子系统硬核工程亮点

1. **WebGL2 保角立体帕尼尼投影与零 DOM 纯三维拾取（[`public/rotunda-gl.js`](./public/rotunda-gl.js)）**
   - 单全屏无顶点缓冲三角形（`gl_VertexID`）+ `GLSL ES 3.00` 片元着色器一体绘制八门双联柱廊与 24 格古罗马阶梯藻井穹顶；精确标定 `PANINI_K = 2.15`，使斜向石门水平径向拉伸率与垂直缩放率 1:1 相等。
   - 采用数值稳定的 **Citardauq 二次方程求根公式**消除 float32 掠射角相交的灾难性有效位抵消；`pickDoorAtClientPoint` 在 JS 侧执行与着色器严格互逆的解析逆帕尼尼射线拾取，静止后立即停止 `requestAnimationFrame`（**待机 `0% CPU/GPU`**）。
2. **`I · ZEUS`：`<= 96 KB` 对象级优先级 Checkpoint 与 Aegis L3 双端原子准奏（[`src/zeus/`](./src/zeus/)）**
   - **结构化 Checkpoint 压缩**：后台异步多步任务绝不粗暴按字节截断 JSON，而是按 4 级对象优先级依次折叠已完成工具输出、历史超大参数与中间旧轮次，确保落盘 JSON 100% 语法合法且 `<= 96 KB`；配合规范化参数 SHA-256 幂等回执表（`task_tool_receipts`），崩溃恢复时只读工具零重复请求、已执行副作用工具零重放。
   - **Aegis 三阶神盾**：L1 只读绿通；L2 写文件前经 `realpathSync` 阻断软链逃逸并以 `COPYFILE_EXCL` 强制生成 `0600` 快照备份；L3 拦截 16 类高危命令生成 10 分钟有效期敕书，通过单条原子 SQL `UPDATE warrants SET status = 'executing' ... WHERE id = ? AND status = 'pending'` 保证 Mac 通知横幅与飞书并发点击时**严格只执行一次**。
3. **`II · HERMES`：4,175 行零依赖 C11 事务代理、四层 Allowlist 测试隔离与崩溃自救（[`native/hermes-c-guard/`](./native/hermes-c-guard/)）**
   - 彻底收敛 root 权限边界：候选配置经匿名管道 FD 传入 C11 严格 JSON 解析器与白名单重建器，校验零规则遮蔽（Zero-Shadowing）与同源防分裂向量后原子落盘；`kqueue EVFILT_PROC` 守望子进程，若 `60s` 内连续崩溃 5 次自动按网卡基线还原全部 DNS 与系统代理，绝不留下死代理断网。
   - 四层 Allowlist 纵深隔离：在 `OLYMPUS_BUS_ISOLATED_TEST=1` 下，从 `bus.mjs`、`deities/hermes.mjs`、`hermes/engine.mjs` 到 `guard-client.v16.2.mjs` 实施四道独立硬拦截，确保自动化测试绝不触碰宿主机在线守护。
4. **`III · MUSE` 内殿：196 枚三维球柱刚体圣瓮、休眠停帧与单窗能力令牌（[`public/sanctums/muse-renderer.js`](./public/sanctums/muse-renderer.js)）**
   - 离屏 `3x` 分辨率预烘焙 `2.8:1` 半球端盖玉石/玄武岩胶囊精灵贴图（单帧绘制 `< 1.5 ms`），在四自由度空间求解球柱线段冲量、旋转力矩与吹制玻璃弧壁反弹，动能连续沉降 16 帧后自动停表休眠（`0% CPU`）。
   - 私密圣龛（`SANCTUARY`）采用仅存 SHA-256 哈希的单窗短期能力令牌（`X-Muse-Window-Token`），绝不污染后台 AI 编程会话分舱状态；未解锁时私密计数恒为 `null`（零总数减法侧信道），锁闭瞬间同步擦除客户端 DOM 与内存缓存。

---

## 五、隔离自动化测试与工程复盘白皮书

全部回归测试均在 `os.tmpdir()` 隔离沙箱与随机高端口中运行，零宿主机副作用：

```bash
# 运行 HERMES 备份清理与十维就绪单测 + ZEUS 核心安全门禁与宿主机金丝雀单测
npm test

# 运行其余专项隔离回归套件（防 SSRF、工作流 Checkpoint、MCP 桥接、双栖 60s 租约）
node scripts/zeus-audit/wave1_tools.test.mjs
node scripts/zeus-audit/wave2_workflow.test.mjs
node scripts/zeus-audit/wave3_ecosystem.test.mjs
node scripts/zeus-audit/outpost_la.test.mjs

# 编译校验 C11 特权代理 (-std=c11 -O2 -Wall -Wextra -Werror)
npm run build:c-guard
```

4 个真实生产级深水区排障闭环案例（「发现问题 → 根因定位 → 架构修复 → 自动化验证」）详见 **[`docs/ENGINEERING_POSTMORTEMS.md`](./docs/ENGINEERING_POSTMORTEMS.md)**。

---

## 六、第三方外部工具协议边界与已知安全模型限制

### 开源协议与版权合规声明
1. **自有源码 100% MIT 开源**：本仓库内全部 Node.js ESM、Swift、C11、WebGL2 GLSL、CSS 与自动化测试代码均为零 NPM 依赖原创实现，采用 [MIT License](./LICENSE) 授权。
2. **GPL-3.0 进程边界严格隔离（不含 `mihomo` 二进制与 Geo 数据）**：本仓库**不打包、不静态/动态链接、也不分发**任何 `mihomo` 二进制及 `.mmdb` / `.dat` 地理数据库文件。高阶用户自行安装外部 `mihomo` 后，`II · HERMES` 仅通过操作系统子进程 `execve` 与本地 HTTP REST 接口与其跨进程通信。
3. **系统字库版权边界（不含 Apple `.ttc` 字体文件）**：本仓库 `public/assets/` **不包含**任何 Apple 系统内置字体文件。在 macOS 上运行时，`src/bus.mjs` 从系统路径 `/System/Library/...` 以 `16 KB` 分块流零拷贝映射本地书法字体，在其他平台上自动无缝回退至标准衬线/书法 CSS 字体栈。

### 威胁模型与已知限制（Threat Model & Known Limitations）
- **单机单管理员 `uid` 威胁模型边界**：OLYMPUS 面向个人单管理员工作站（C11 代理在编译期通过 `-DALLOWED_UID` 绑定唯一授权 UID）。控制总线的 `Host`、精确端口 `Origin`、`Sec-Fetch-Site` 与本机 `0600` `api.token` 旨在纵深防御**浏览器侧跨站攻击（CSRF、恶意网页探测、DNS Rebinding）**，而非防御已获得同一 macOS 登录用户 `uid` 代码执行权限的本地同权进程。
- **残余网络边界诚实留档**：在 `HERMES` 真机接管模式下，基于域名的 Fake-IP 黑洞可拦截全部标准 STUN 域名探测，但硬编码字面量公网 IP 的直接 UDP 对端仍依赖端口/CIDR 阻断规则（合成器默认已注入 `UDP 3478/5349/19302 REJECT`）；此外，macOS 冷启动至用户登录拉起守护进程之前的极短启动窗口不处于用户态守护接管范围内。
