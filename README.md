# OLYMPUS (`olympus-pantheon`)

**English** | **[简体中文](./README.zh-CN.md)**

OLYMPUS is a macOS workbench for reviewing agent tasks, inspecting network settings and browsing local memories. Try the WebGL2 interface using the [sandbox instructions](#3-quick-start). No API keys or administrator access are needed for the preview.

[![License: MIT](https://img.shields.io/badge/License-MIT-9E9482.svg)](./LICENSE)
[![NPM Dependencies](https://img.shields.io/badge/dependencies-0%20node__modules-2E5A44.svg)](./package.json)
[![Node.js](https://img.shields.io/badge/Node.js-tested%2026.4.0-3C5A78.svg)](./package.json)
[![macOS Native](https://img.shields.io/badge/macOS-Swift%20Cocoa%20%2B%20C11-11171E.svg)](./native/build.sh)

| WebGL2 Panini 360° Rotunda (`D-01`) | III · MUSE Rigid-Body Memory Urn & Bilingual Notes |
| :---: | :---: |
| ![Olympus Rotunda](./docs/screenshots/olympus-rotunda-day.png) | ![MUSE Sanctum Urn](./docs/screenshots/olympus-muse-urn.png) |
| **I · ZEUS Sovereign Console & Aegis L3 Shield** | **II · HERMES Zero-Privilege Routing Sandbox** |
| ![ZEUS Sanctum](./docs/screenshots/olympus-zeus-sanctum.png) | ![HERMES Sandbox](./docs/screenshots/olympus-hermes-sandbox.png) |

---

## 1. Why separate the window from the menu bar?

A task can keep running after the user closes the window. OLYMPUS splits the interface from the services that monitor those tasks.

- **Swift shell.** `OlympusDaemon.swift` manages the menu bar and starts `OlympusUI.swift` on demand. The UI process exits when its window closes. `OlympusHerald.swift` handles notifications. The [build script](./native/build.sh) checks that the daemon has no direct WebKit dependency.
- **Local service.** [The Node.js bus](./src/bus.mjs) loads handlers on demand and streams events to the interface. The launch flag `--max-old-space-size=48` limits V8 old space to 48 MiB. Total process memory includes other allocations.
- **Browser preview.** The preview uses sample memory records and simulated routing. It does not require the optional C11 broker or measure native idle memory or sustained frame rate.

---

## 2. Four-Layer Decoupled Architecture

```mermaid
flowchart TB
  subgraph L1["Layer 1 · macOS Native Transient Shell (Swift / Cocoa)"]
    Hestia["OlympusDaemon (HESTIA)<br/>Cocoa menu bar and process supervision"]
    UI["OlympusUI<br/>1376:768 Borderless WKWebView · Darwin.exit(0) on Close"]
    Herald["OlympusHerald.app<br/>On-demand notifications"]
  end

  subgraph L2["Layer 2 · Local Node.js service · 48 MiB V8 old space"]
    Bus["src/bus.mjs (127.0.0.1:17880)<br/>Host/Origin/Token Guard · Lazy Dynamic import() · Idle GC"]
    Zeus["I · ZEUS Sanctum<br/>Async Task Runner · 96 KiB checkpoint target · Aegis L1/L2/L3 · MCP Bridge"]
    HermesJS["II · HERMES Control Plane<br/>339-Rule Manifest Synthesizer · Zero-Shadow Verifier · Sandbox Preview"]
    MuseAdapter["III · MUSE<br/>Window tokens · 26 visible demo records"]
  end

  subgraph L3["Layer 3 · Spatial WebGL2 & Rigid-Body Sanctums (0 Frontend Frameworks)"]
    Rotunda["Pantheon Rotunda<br/>GLSL ES 3.00 Panini 360° · Analytic 3D Ray-Picking"]
    Sanctums["Sanctum Workbenches<br/>ZEUS Chronos & Aegis · HERMES Geodesic Compass · MUSE Spherocylinder Jar"]
  end

  subgraph L4["Layer 4 · Optional Privileged Data Plane & External Memory Engine"]
    CGuard["native/hermes-c-guard (4,175 lines including C headers)<br/>root:wheel 04755 Transaction Broker · kqueue monitoring"]
    ExternalMihomo["External User-Installed Mihomo Kernel<br/>Process / HTTP Boundary (Not bundled)"]
    ExternalMuse["External MUSE Memory Hub (../muse-memory-hub)<br/>4-Vault SQLite FTS5 · Redacted Gemini handoffs"]
  end

  Hestia -->|"Spawns & Monitors ri_phys_footprint"| Bus
  Hestia -->|"On-Demand Launch"| UI
  UI <-->|"SSE + REST + 16 KiB font stream"| Bus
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

## 3. Quick start

### Mode A · Browser preview

Tested on macOS arm64 with **Node.js 26.4.0**. Use a WebGL2-capable browser. The runtime range in `package.json` reflects [built-in SQLite availability](https://nodejs.org/api/sqlite.html). Other releases have not been individually tested here. No `npm install` or compilation is required. From the repository root, use a free port and temporary data directory.

```bash
OLYMPUS_PORT=18990 OLYMPUS_DATA_DIR="$(mktemp -d)" ZEUS_HERALD_DRY_RUN=1 npm run preview
```

Open `http://127.0.0.1:18990` and stop the server with `Ctrl+C` when finished. The temporary directory may retain preview data.

- Rotate the hall and select a door to open a workspace.
- **ZEUS** shows task status and an example approval request.
- **HERMES** displays simulated route information in read-only mode.
- **MUSE** presents [28 fictional records](./config/demo-capsules.json). The default view shows 26 and hides two locked examples. The records illustrate the interface and do not establish performance benchmarks.

### Mode B: macOS Native Dual-Process `.app` Shell

On macOS 13+ with Xcode Command Line Tools (`swiftc`):

```bash
bash native/build.sh
```

The script builds `Olympus`, `OlympusUI` and `OlympusHerald` in `./dist` and checks direct library dependencies with `otool -L`. Installation is separate.

### Mode C: Optional `II · HERMES` C11 Transaction Broker Compilation

The broker has four C source files and three headers (4,175 lines including comments and blank lines). To compile with `-std=c11 -O2 -Wall -Wextra -Werror` as a regular user, run the following command.

```bash
make -C native/hermes-c-guard check
```

> This checks compilation only. Real network changes require additional software and privileges. Neither is needed for the sandbox.

---

## 4. Core Subsystem Engineering Highlights

### 4.1 Panini projection and picking

[The renderer](./public/rotunda-gl.js) draws the colonnade and dome using WebGL2. `pickDoorAtClientPoint()` maps a pointer position back to a ray in the scene. The animation loop stops scheduling frames when motion settles.

### 4.2 `I · ZEUS`: Bounded Async Agent Runtime & Aegis L1/L2/L3 Governance
- The [task runner](./src/zeus/task-runner.mjs) compacts checkpoints by priority with a 96 KiB target. Tool receipts help avoid repeating completed work after an interruption. High-risk tasks require approval. Conditional updates coordinate competing approvals.

### 4.3 `II · HERMES`: Pure C11 Setuid Broker & Four-Layer Test Isolation
- The [C11 broker](./native/hermes-c-guard/) validates proposed configuration changes. A supervisor watches the child process and can attempt to restore saved settings after repeated crashes.
- Under `OLYMPUS_BUS_ISOLATED_TEST=1`, checks in the bus, handler, engine and client restrict access to the live broker. See the [development notes](./docs/ENGINEERING_POSTMORTEMS.md) for the incident behind these checks.

### 4.4 `III · MUSE` Sanctum: 3D Spherocylinder Physics Jar & Window Capability Tokens
- [The renderer](./public/sanctums/muse-renderer.js) reuses precomputed sprites and pauses the physics loop after 16 quiet frames.
- [The adapter](./src/deities/muse.mjs) checks short-lived window tokens before displaying locked records. Agent session permissions are stored separately.

---

## 5. Verification

On macOS arm64 with Node.js 26.4.0, `npm test` passed **26 checks across two suites** (10 cleaner and 16 Batch A). The seven additional scripts below run separately. Some use `/usr/bin/python3` with `reportlab`, `python-docx`, `pypdf` and Pillow, or a compatible Chromium build.

```bash
# Run HERMES isolated cleaner & 10-dimension readiness suite + ZEUS P0 security & canary suite
npm test

# Additional ZEUS / Outpost / MCP / Workflow isolated suites
node scripts/zeus-audit/wave1_tools.test.mjs
node scripts/zeus-audit/wave2_workflow.test.mjs
node scripts/zeus-audit/wave3_ecosystem.test.mjs
node scripts/zeus-audit/outpost_la.test.mjs
node scripts/zeus-audit/practical_5.test.mjs
node scripts/zeus-audit/ai_daily_briefing.test.mjs
node scripts/zeus-audit/gpt_batch_verify.test.mjs

# Verify C11 broker (-std=c11 -O2 -Wall -Wextra -Werror)
npm run build:c-guard
```

**Extended checks.** In a clean environment, six of the nine suites finished successfully. `wave3_ecosystem` failed on different assertions across runs and passed in a separate run with Python packages available. `wave1_tools` first lacked `reportlab`. After supplying the packages its PDF step still did not finish. `ai_daily_briefing` reported a browser timeout and 3 of 13 checks passed. The rendering failures remain unresolved.

[Engineering notes](./docs/ENGINEERING_POSTMORTEMS.md) cover four development incidents.

---

## 6. Repository Layout

```text
olympus-pantheon/
├── config/
│   ├── demo-capsules.json          # 28 synthetic records, 26 visible by default
│   └── presets.example.json        # Template for gitignored data/hermes/presets.local.json
├── design-system/
│   ├── olympus-tokens.css          # Canonical D-01 Paros Day & N-03 Astral Basalt Night tokens
│   └── references/                 # Architectural lighting master reference plates
├── docs/
│   └── ENGINEERING_POSTMORTEMS.md  # Four development case studies
├── native/
│   ├── OlympusDaemon.swift         # HESTIA pure-Cocoa menu-bar supervisor (no direct WebKit dependency)
│   ├── OlympusUI.swift             # Transient 1376:768 borderless WKWebView (Darwin.exit(0) on close)
│   ├── OlympusHerald.swift         # On-demand actionable macOS notification micro-bundle
│   ├── Info.plist & AppIcon.icns   # Parameterized macOS bundle metadata
│   ├── build.sh                    # Builds ./dist/Olympus.app & verifies otool -L zero-WebKit gate
│   └── hermes-c-guard/             # C11 privileged transaction broker + Makefile
├── outpost-la/                     # Optional remote Eternal Outpost 60s lease coordinator & offline worker
├── public/
│   ├── index.html, styles.css      # Spatial stage shell
│   ├── app.js, rotunda-gl.js       # WebGL2 Panini rotunda and navigation
│   ├── sanctums/                   # ZEUS, HERMES, and MUSE interactive sanctum workbenches
│   └── assets/                     # WebP architectural plates & textures (0 proprietary font binaries)
├── scripts/
│   ├── test-claude-cleaner.mjs     # HERMES backup-first cleaner & 10-dim readiness isolated tests
│   └── zeus-audit/                 # 8 isolated security, SSRF, warrant, MCP, and lease test suites
├── src/
│   ├── config-paths.mjs            # Unified env & relative path resolver
│   ├── bus.mjs                     # Local service and 16 KiB font stream pipeline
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

### License and external components
- **License.** The project code is distributed under the [MIT License](./LICENSE). AI coding tools assisted development. External tools retain their own licenses.
- **Optional network engine.** This repository does not include `mihomo` or GeoIP databases. The optional integration uses a separate process and a local HTTP API.
- **System Font Copyright Boundary (Apple `.ttc` Not Included)**: This repository **does not include** Apple system font files (`SnellRoundhand.ttc`, `Xingkai.ttc`). On macOS, `src/bus.mjs` streams system-installed fonts locally from `/System/Library/...` in `16 KB` chunks at runtime and falls back cleanly to standard serif/calligraphic CSS stacks on other platforms.

### Threat Model & Known Limitations
- **Single-User Workstation Threat Model**: OLYMPUS is engineered for a single-administrator personal workstation (`ALLOWED_UID` injected at C11 compile time). Local HTTP guards (`Host` / port-pinned `Origin` / `Sec-Fetch-Site` / `0600` `api.token`) defend against **browser-originated attacks** (CSRF, malicious web pages, DNS rebinding)—they are **not** designed to isolate against untrusted local processes already executing under the same macOS user `uid`.
- **Network scope.** Results depend on the installed network engine, interface and rules. The browser preview does not test live routing or system startup behavior.
