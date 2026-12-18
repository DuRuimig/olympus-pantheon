# OLYMPUS (`olympus-pantheon`)

**English** | **[简体中文](./README.zh-CN.md)**

> **A sub-41 MB native macOS AI sovereign workstation shell, 120fps WebGL2 conformal Panini rotunda, zero-dependency Node.js 22 control bus (`48 MB` V8 heap cap), and C11 privileged network transaction broker.**

[![License: MIT](https://img.shields.io/badge/License-MIT-9E9482.svg)](./LICENSE)
[![NPM Dependencies](https://img.shields.io/badge/dependencies-0%20node__modules-2E5A44.svg)](./package.json)
[![Node.js](https://img.shields.io/badge/Node.js-%3E%3D22.5%20ESM-3C5A78.svg)](./package.json)
[![macOS Native](https://img.shields.io/badge/macOS-Swift%20Cocoa%20%2B%20C11-11171E.svg)](./native/build.sh)

| WebGL2 Conformal Panini 360° Rotunda (`D-01`) | III · MUSE Rigid-Body Memory Urn & Bilingual Notes |
| :---: | :---: |
| ![Olympus Rotunda](./docs/screenshots/olympus-rotunda-day.png) | ![MUSE Sanctum Urn](./docs/screenshots/olympus-muse-urn.png) |
| **I · ZEUS Sovereign Console & Aegis L3 Shield** | **II · HERMES Zero-Privilege Routing Sandbox** |
| ![ZEUS Sanctum](./docs/screenshots/olympus-zeus-sanctum.png) | ![HERMES Sandbox](./docs/screenshots/olympus-hermes-sandbox.png) |

---

## 1. Architectural Thesis: Why Build OLYMPUS?

Modern desktop AI workbenches frequently bundle permanent Electron/WebView renderers and sprawling dependency trees—consuming `300–800 MB` of resident RAM even while idle in the menu bar. **OLYMPUS** explores the opposite extreme of systems craftsmanship for heavy multi-agent workflows (Gemini, OpenAI Codex, Claude Code, ZCode):

1. **Dual-Process Transient Native Shell (`10.4–17.7 MB` Resident Daemon + `0 MB` Closed-Window WebKit)**:
   - **`OlympusDaemon.swift` (`HESTIA`)** is a pure-Cocoa `LSUIElement` menu-bar supervisor. Our build pipeline (`native/build.sh`) enforces `otool -L` verification to guarantee **zero WebKit framework linkage**. It samples kernel memory directly via Darwin `proc_pid_rusage(RUSAGE_INFO_V4)` (`ri_phys_footprint` **`10.4–17.7 MB`**, **`0.0%` idle CPU**).
   - **`OlympusUI.swift`** is an on-demand, borderless `1376:768` aspect-locked `WKWebView` stage. It waits for the WebGL2 `firstFrameReady` signal before revealing via a `0.36s` CoreAnimation curve (eliminating WebView white-flash), and executes **`Darwin.exit(0)` immediately upon window close**, returning `~220 MB` of WebKit and Metal GPU buffers completely to macOS.
   - **`OlympusHerald.swift`** is a zero-resident notification micro-bundle (`OlympusHerald.app`) that handles actionable macOS top-right banners without re-signing the primary daemon bundle (preserving macOS TCC `CDHash` permission grants).
2. **`0 node_modules` & Hard `48 MB` V8 Old-Space Heap Ceiling**:
   - `package.json` declares **zero** runtime or development npm dependencies. HTTP routing, SSE backpressure, `node:sqlite` WAL storage, AES-256-GCM secret encryption, DNS-pinned SSRF blocking, Streamable HTTP / Stdio MCP client bridging, and strict C11 JSON parsing (`cjson_strict.c`) are implemented directly against standard libraries.
   - `src/bus.mjs` runs under `node --expose-gc --max-old-space-size=48`, lazy-loads `/api/<deity>/*` packs on first request, and invokes `global.gc()` 500 ms after the last UI SSE stream disconnects.
3. **Out-of-the-Box Zero-Key, Zero-Privilege Sandbox Preview**:
   - Reviewers can launch the entire Pantheon in any desktop browser in 5 seconds—**no `npm install`, no `sudo` / `setuid`, no Feishu bot credentials, and no paid proxy subscriptions required**.

---

## 2. Four-Layer Decoupled Architecture

```mermaid
flowchart TB
  subgraph L1["Layer 1 · macOS Native Transient Shell (Swift / Cocoa)"]
    Hestia["OlympusDaemon (HESTIA)<br/>Pure Cocoa · 0 WebKit · 10.4-17.7 MB"]
    UI["OlympusUI<br/>1376:768 Borderless WKWebView · Darwin.exit(0) on Close"]
    Herald["OlympusHerald.app<br/>0 MB Resident Actionable Banner Micro-Bundle"]
  end

  subgraph L2["Layer 2 · Zero-Dependency Control Bus (Node.js 22+ ESM · <= 48 MB V8 Heap)"]
    Bus["src/bus.mjs (127.0.0.1:17880)<br/>Host/Origin/Token Guard · Lazy Dynamic import() · Idle GC"]
    Zeus["I · ZEUS Sanctum<br/>Async Task Runner · <=96KB Checkpoint · Aegis L1/L2/L3 · MCP Bridge"]
    HermesJS["II · HERMES Control Plane<br/>339-Rule Manifest Synthesizer · Zero-Shadow Verifier · Sandbox Preview"]
    MuseAdapter["III · MUSE Sanctum Adapter<br/>Window Capability Token · Built-in 24-Capsule Demo Fallback"]
  end

  subgraph L3["Layer 3 · Spatial WebGL2 & Rigid-Body Sanctums (0 Frontend Frameworks)"]
    Rotunda["Pantheon Rotunda<br/>120fps GLSL ES 3.00 Conformal Panini 360° · Analytic 3D Ray-Picking"]
    Sanctums["Sanctum Workbenches<br/>ZEUS Chronos & Aegis · HERMES Geodesic Compass · MUSE Spherocylinder Jar"]
  end

  subgraph L4["Layer 4 · Optional Privileged Data Plane & External Memory Engine"]
    CGuard["native/hermes-c-guard (4,175 LoC Pure C11)<br/>root:wheel 04755 Transaction Broker · kqueue Crash Self-Heal"]
    ExternalMihomo["External User-Installed Mihomo Kernel<br/>Process / HTTP Boundary (Not Bundled · GPL-Isolated)"]
    ExternalMuse["External MUSE Memory Hub (../muse-memory-hub)<br/>4-Vault SQLite FTS5 · Lossless Verbatim Session Relay"]
  end

  Hestia -->|"Spawns & Monitors ri_phys_footprint"| Bus
  Hestia -->|"On-Demand Launch"| UI
  UI <-->|"SSE + REST + 16KB Zero-Copy Font Stream"| Bus
  UI --> Rotunda
  Rotunda --> Sanctums
  Bus --> Zeus
  Bus --> HermesJS
  Bus --> MuseAdapter
  Zeus -->|"Actionable L3 Warrant Banner"| Herald
  Herald -->|"X-Olympus-Token Callback"| Bus
  HermesJS -->|"Anonymous Pipe FD + SHA-256 Digest"| CGuard
  CGuard -->|"execve + Inherited flock"| ExternalMihomo
  MuseAdapter -.->|"Dynamic import() or Demo Fallback"| ExternalMuse
```

---

## 3. Quick Start (1-Minute Interactive Sandbox)

### Mode A: Cross-Platform Browser Sandbox Preview (Recommended First Step)

Requires only **Node.js `>= 22.5.0`** (uses built-in `node:sqlite`). No `npm install`, no compilation, and zero host network/system mutations:

```bash
npm run preview
# Or specify a custom port and isolated temp data directory:
OLYMPUS_PORT=18880 OLYMPUS_DATA_DIR=/tmp/olympus-demo npm run preview
```

Open **`http://127.0.0.1:17880`** (or your custom `OLYMPUS_PORT`) in Chrome / Safari / Edge:

- **Pantheon Rotunda**: Drag or scroll across the `120fps` WebGL2 `360°` eight-door Corinthian rotunda, click the overhead **Oculus** to morph between `D-01` Paros Marble Day and `N-03` Astral Basalt Night in `240ms`, or steer with the bottom mechanical astrolabe.
- **`I · ZEUS` Sanctum**: Runs automatically in **Local Sovereign Mode**—inspect live host telemetry, explore the 4 wings (*Throne*, *Aquila*, *Chronos*, *Aegis*), and test-approve or dismiss the pre-seeded **Aegis L3 rehearsal warrant (`W-DEMO01`)** with zero shell side effects.
- **`II · HERMES` Sanctum**: Runs automatically in **Read-Only Sandbox Preview Mode** using RFC 5737 documentation IPs (`198.51.100.42`, `203.0.113.88`)—explore the trans-Pacific great-circle chart, geodesic routing compass, 339-rule dynamic/static inspector, and 10-dimension readiness astrolabe without touching host network settings.
- **`III · MUSE` Sanctum**: Automatically loads `config/demo-capsules.json` (24 public engineering, WebGL2, C11 systems, and 3D computer vision mathematics capsules)—enter the **L1 9-zone Grand Hall**, drill into the **L2 3D spherocylinder rigid-body capsule jar** (drag to stir capsules or shake the jar!), toggle the **6-tier bookcase & dual-page manuscript folio**, and test single-window **Sanctuary** lock/unlock isolation.

### Mode B: macOS Native Dual-Process `.app` Shell

On macOS 13+ with Xcode Command Line Tools (`swiftc`):

```bash
bash native/build.sh
```

This compiles all three Swift components (`Olympus`, `OlympusUI`, and `OlympusHerald`) into `./dist/Olympus.app` and `./dist/OlympusHerald.app` and verifies via `otool -L` that the resident `Olympus` daemon links **zero WebKit symbols**. Pass `--install-applications` only if you wish to copy `Olympus.app` into `/Applications`.

### Mode C: Optional `II · HERMES` C11 Transaction Broker Compilation

To verify the `4,175`-line C11 privileged broker in non-root user space (`-std=c11 -O2 -Wall -Wextra -Werror`, dynamically injecting `-DALLOWED_UID=$(id -u)`):

```bash
make -C native/hermes-c-guard check
```

> **Note for Advanced Network Users**: Activating real `utun` routing on macOS requires providing your own upstream `mihomo` binary under `/Library/Application Support/Olympus/hermes/bin/mihomo-core`, installing the broker via `sudo make -C native/hermes-c-guard install`, and placing your own endpoints in gitignored `data/hermes/presets.local.json` (see [`config/presets.example.json`](./config/presets.example.json)).

---

## 4. Core Subsystem Engineering Highlights

### 4.1 Pantheon Rotunda: WebGL2 Conformal Stereographic Panini & Analytic Picking
- **Single-Triangle Bufferless Pipeline (`public/rotunda-gl.js`)**: Renders the entire 8-door colonnade and 24-coffer Roman dome in one fragment shader pass via `gl_VertexID` with `preserveDrawingBuffer: false`.
- **Conformal Panini Projection**: Calibrated at `PANINI_K = 2.15, PANINI_F = 1080.0, VERT_F = 748.0` so horizontal radial stretching matches vertical scaling 1:1 on oblique doors without cropping the zenith Oculus or nadir astrolabe.
- **Citardauq Root Stability & Inverse-Panini Ray Picking**: Uses the Citardauq quadratic formula to eliminate float32 catastrophic cancellation at grazing dome angles. `pickDoorAtClientPoint()` computes the exact analytic inverse-Panini ray in JS—requiring **zero HTML overlay hitboxes**—and halts `requestAnimationFrame` (`0%` CPU/GPU) the instant damping settles.

### 4.2 `I · ZEUS`: Bounded Async Agent Runtime & Aegis L1/L2/L3 Governance
- **Structured `<= 96 KB` Checkpoint Compaction (`src/zeus/task-runner.mjs`)**: Background multi-step tool tasks (`MAX_CONCURRENT_TASKS = 2`) never truncate JSON strings mid-byte; checkpoints compact in 4 deterministic object-priority tiers while preserving initial instructions, paired tool turns, and active warrants, backed by SHA-256 canonical tool receipts (`task_tool_receipts`) for idempotent crash recovery.
- **Aegis Three-Tier Shield (`src/zeus/tools.mjs`)**:
  - **L1 (Read-Only)**: System health, DNS-pinned anti-SSRF web reader (`src/zeus/web-watcher.mjs`), public memory lookup.
  - **L2 (Pre-Write Atomic Snapshot)**: Blocks sensitive paths (`~/.ssh`, system directories, symlink escapes via `realpathSync`) and enforces `COPYFILE_EXCL` `0600` rolling backups before modifying any workspace file.
  - **L3 (Dual-Endpoint Atomic Warrant)**: Intercepts 16 high-risk shell/MCP write classes (`rm`, `sudo`, `kill`, `launchctl`, command substitution), suspends the task with a 10-minute TTL warrant, and uses a single atomic SQL CAS (`UPDATE warrants SET status = 'executing' ... WHERE id = ? AND status = 'pending'`) so concurrent clicks from macOS notifications and mobile Feishu execute **at most once**.
- **60s Lease Arbitration (`src/zeus/outpost-client.mjs` & `outpost-la/`)**: Optional remote sentinel takes over lightweight offline Q&A only after Mac's 60-second SSH lease expires during lid-close sleep, queuing host tasks as `pending_review` (`handoff_from='outpost'`) so remote items never auto-execute without explicit local confirmation.

### 4.3 `II · HERMES`: Pure C11 Setuid Broker & Four-Layer Test Isolation
- **Strict C11 Privileged Transaction Broker (`native/hermes-c-guard/`)**: Eliminates privilege-escalation surfaces where a root daemon loads user-writable configs. Candidate JSON configs pass over an anonymous pipe FD into `cjson_strict.c` and constructive schema sanitizer (`guard_schema.c`), verify proxy `udp`/TLS invariants and SHA-256 digests (`guard_http_tx.c`), and are supervised via `kqueue EVFILT_PROC`. If the kernel crashes 5 times within 60 seconds, `handle_detached_crash_giveup` automatically restores all managed NICs to direct DNS/proxy baselines.
- **Four-Layer Allowlist Test Isolation**: Under `OLYMPUS_BUS_ISOLATED_TEST=1`, `bus.mjs`, `deities/hermes.mjs`, `hermes/engine.mjs`, and `guard-client.v16.2.mjs` enforce four independent allowlist/realpath barriers so isolated test suites can never interact with a running host `mihomo-core` daemon.

### 4.4 `III · MUSE` Sanctum: 3D Spherocylinder Physics Jar & Window Capability Tokens
- **Pre-Baked `2.8:1` Spherocylinder Physics (`public/sanctums/muse-renderer.js`)**: Pre-bakes 6 opaque stone/jade (Day) and basalt/quartz (Night) sprites at `3x` Retina offscreen resolution (`< 1.5 ms` per frame for 196 capsules), solving 4-DOF segment-to-segment impulses, rotational torque, and curved blown-glass wall normals before auto-sleeping after 16 quiet frames (`0%` idle CPU).
- **Per-Window Capability Isolation (`src/deities/muse.mjs`)**: Unlocks private `SANCTUARY` capsules strictly via short-lived SHA-256 window tokens (`X-Muse-Window-Token`) without mutating background AI coding session scopes, returning `null` counts when locked (zero count-subtraction side channel) and scrubbing DOM caches synchronously upon lock or exit.

---

## 5. Verification & Isolated Test Suites

All automated tests run in `os.tmpdir()` sandboxes with `OLYMPUS_BUS_ISOLATED_TEST=1` and zero host side effects:

```bash
# Run HERMES isolated cleaner & 10-dimension readiness suite + ZEUS P0 security & canary suite
npm test

# Additional ZEUS / Outpost / MCP / Workflow isolated suites
node scripts/zeus-audit/wave1_tools.test.mjs
node scripts/zeus-audit/wave2_workflow.test.mjs
node scripts/zeus-audit/wave3_ecosystem.test.mjs
node scripts/zeus-audit/outpost_la.test.mjs

# Verify C11 broker (-std=c11 -O2 -Wall -Wextra -Werror)
npm run build:c-guard
```

For real production debugging case studies, read **[`docs/ENGINEERING_POSTMORTEMS.md`](./docs/ENGINEERING_POSTMORTEMS.md)**.

---

## 6. Repository Layout

```text
olympus-pantheon/
├── config/
│   ├── demo-capsules.json          # 24 public architecture & 3D-math capsules for MUSE sandbox
│   └── presets.example.json        # Template for gitignored data/hermes/presets.local.json
├── design-system/
│   ├── olympus-tokens.css          # Canonical D-01 Paros Day & N-03 Astral Basalt Night tokens
│   └── references/                 # Architectural lighting master reference plates
├── docs/
│   └── ENGINEERING_POSTMORTEMS.md  # 4 real-world root-cause & verification postmortems
├── native/
│   ├── OlympusDaemon.swift         # HESTIA pure-Cocoa menu-bar supervisor (0 WebKit linkage)
│   ├── OlympusUI.swift             # Transient 1376:768 borderless WKWebView (Darwin.exit(0) on close)
│   ├── OlympusHerald.swift         # 0 MB resident actionable macOS notification micro-bundle
│   ├── Info.plist & AppIcon.icns   # Parameterized macOS bundle metadata
│   ├── build.sh                    # Builds ./dist/Olympus.app & verifies otool -L zero-WebKit gate
│   └── hermes-c-guard/             # 4,175-line dependency-free C11 privileged transaction broker + Makefile
├── outpost-la/                     # Optional remote Eternal Outpost 60s lease coordinator & offline worker
├── public/
│   ├── index.html, styles.css      # Spatial stage shell
│   ├── app.js, rotunda-gl.js       # WebGL2 conformal Panini 360° rotunda & zero-GC astrolabe
│   ├── sanctums/                   # ZEUS, HERMES, and MUSE interactive sanctum workbenches
│   └── assets/                     # WebP architectural plates & textures (0 proprietary font binaries)
├── scripts/
│   ├── test-claude-cleaner.mjs     # HERMES backup-first cleaner & 10-dim readiness isolated tests
│   └── zeus-audit/                 # 8 isolated security, SSRF, warrant, MCP, and lease test suites
├── src/
│   ├── config-paths.mjs            # Unified env & relative path resolver (zero hardcoded host paths)
│   ├── bus.mjs                     # Single-port 48 MB V8 heap control bus & 16 KB font stream pipeline
│   ├── registry.mjs                # 8-door Pantheon metadata registry
│   ├── deities/                    # Lazy-loaded route packs (zeus, hermes, muse, artemis)
│   ├── zeus/                       # Async task engine, Aegis L1-L3, encrypted vault, MCP & Outpost bridge
│   └── hermes/                     # v16.2 rule synthesizer, zero-shadow sanitizer, C-broker client & sandbox
├── .env.example
├── .gitignore
├── LICENSE                         # MIT License
├── README.md
└── README.zh-CN.md
```

---

## 7. Third-Party Tooling, Licensing Boundaries & Threat Model

### Open-Source Licensing & Clean-Room Boundaries
- **100% MIT-Licensed Original Code**: All Node.js ESM, Swift, C11, GLSL ES 3.00, CSS, and test files in this repository contain zero third-party npm packages and are released under the [MIT License](./LICENSE).
- **Strict GPL-3.0 Process Isolation (`mihomo` Not Included)**: This repository **does not bundle, link, or distribute** any `mihomo` / `Clash.Meta` binary or `.mmdb` / `.dat` GeoIP databases. When a user optionally installs `mihomo` externally, `II · HERMES` interacts with it strictly across an operating-system `execve` + localhost HTTP REST boundary.
- **System Font Copyright Boundary (Apple `.ttc` Not Included)**: This repository **does not include** Apple system font files (`SnellRoundhand.ttc`, `Xingkai.ttc`). On macOS, `src/bus.mjs` streams system-installed fonts locally from `/System/Library/...` in `16 KB` chunks at runtime and falls back cleanly to standard serif/calligraphic CSS stacks on other platforms.

### Threat Model & Known Limitations
- **Single-User Workstation Threat Model**: OLYMPUS is engineered for a single-administrator personal workstation (`ALLOWED_UID` injected at C11 compile time). Local HTTP guards (`Host` / port-pinned `Origin` / `Sec-Fetch-Site` / `0600` `api.token`) defend against **browser-originated attacks** (CSRF, malicious web pages, DNS rebinding)—they are **not** designed to isolate against untrusted local processes already executing under the same macOS user `uid`.
- **Documented Residual Network Boundaries**: In live `HERMES` mode, domain-based Fake-IP blackholing intercepts standard STUN hostnames, whereas raw literal-IP UDP peers require corresponding CIDR/port rules (`UDP 3478/5349/19302 REJECT` is synthesized by default); similarly, system boot traffic occurring prior to user login and daemon startup is outside user-session control.
