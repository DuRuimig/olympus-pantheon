# OLYMPUS Engineering Postmortems: Real-World Failure Modes & Verification Closures

This document records four production engineering postmortems encountered while building and hardening **OLYMPUS (`olympus-pantheon`)**. Each case follows the full systems engineering loop: **Symptom Discovery → Root-Cause Analysis → Architectural Invariant Fix → Deterministic Automated Verification**.

> *All IP addresses in this document follow RFC 5737 (`198.51.100.0/24`, `203.0.113.0/24`) and RFC 2544 (`198.18.0.0/15`) documentation conventions.*

---

## Case 1: Lazy-Loaded Route Triggering Privileged Daemon Stop During Isolated Tests → Four-Layer Allowlist Isolation

### 1. Symptom Discovery
While executing an early isolated security regression suite (`OLYMPUS_BUS_ISOLATED_TEST=1`) with `OLYMPUS_DATA_DIR` pointed at an empty `/tmp` sandbox directory, a test case sent `GET /api/hermes/status` to verify HTTP header guards. Immediately after that test ran, the developer workstation lost outbound network connectivity: the host's production `mihomo-core` routing daemon had been terminated, while macOS network interfaces remained locked to local proxy `:17897` and Fake-IP DNS `198.18.0.2`.

### 2. Root-Cause Analysis
1. At startup (`src/bus.mjs`), `OLYMPUS_BUS_ISOLATED_TEST === "1"` correctly skipped background `initHermesEngine()`.
2. However, `src/bus.mjs` still permitted dynamic lazy-loading (`await import("./deities/hermes.mjs")`) when an incoming HTTP request matched `/api/hermes/*`.
3. Importing `src/deities/hermes.mjs` imported `src/hermes/engine.mjs`, whose module-level default singleton bound to the hardcoded production setuid binary path (`PROD_GUARD_BIN = "/Library/Application Support/Olympus/hermes/bin/hermes-tun-guard"`).
4. Because the temporary `/tmp` test directory had no `state-v3.json`, the engine initialized with `connected: false` and dutifully reconciled state during `initHermesEngine()` by invoking `stopDaemon()` against the real host setuid broker.

### 3. Architectural Fix: "Test Isolation Must Be Allowlist-Based, Never Denylist-Based"
Instead of patching a single `if` branch, we established four independent defense-in-depth barriers:
1. **Layer 1 — Pre-Import Bus Namespace Allowlist (`src/bus.mjs`)**: Under `OLYMPUS_BUS_ISOLATED_TEST=1`, only `ISOLATED_ALLOWED_API_NAMESPACES = new Set(["zeus", "muse", "olympus", "hestia"])` are permitted. Any request to `/api/hermes/*` or `/api/artemis/*` is rejected with `503 ISOLATED_ROUTE_DISABLED` **before** `import()` executes.
2. **Layer 2 — Deity Adapter Gate (`src/deities/hermes.mjs`)**: Explicitly throws `503 ISOLATED_ROUTE_DISABLED` at the handler entrypoint.
3. **Layer 3 — Inert Singleton Stub (`src/hermes/engine.mjs`)**: Under `OLYMPUS_BUS_ISOLATED_TEST=1`, module evaluation instantiates `createIsolatedDisabledHermesStub()` instead of `createHermesEngineV16_2()`—zero disk reads/writes and zero `PROD_GUARD_BIN` binding. Additionally, when no setuid broker is installed (or `OLYMPUS_SANDBOX_PREVIEW=1`), it falls back to an in-memory `createSandboxPreviewHermesEngine()`.
4. **Layer 4 — Canonical `realpathSync` Guard Client Refusal (`src/hermes/guard-client.v16.2.mjs`)**: `assertNotIsolatedProdGuard()` resolves symlinks via `fs.realpathSync()` and refuses to execute `execFile` against `/Library/Application Support/Olympus/hermes` whenever `OLYMPUS_BUS_ISOLATED_TEST=1` is active.

### 4. Automated Verification
`scripts/zeus-audit/batch_a.test.mjs` (`ISO-1 Canary`) snapshots `pgrep -f mihomo-core` PIDs before and after firing `GET/POST` requests at `/api/hermes/status`, `/api/hermes/state`, `/api/hermes/update`, and `/api/artemis/status`, asserting both `HTTP 503 ISOLATED_ROUTE_DISABLED` and strict host daemon PID invariance.

---

## Case 2: WebRTC Physical NIC (`IP_BOUND_IF=en0`) Public IP Leak & `hysteria2` Implicit UDP Transaction Rollback

### 1. Symptom Discovery
During live dual-NIC (`Wi-Fi` + USB Ethernet) verification of `II · HERMES v16.2`:
- **Issue A**: Standard DNS leak checks passed `34/34` (zero domestic DNS resolvers leaked), yet browser WebRTC ICE candidate gathering intermittently exposed the physical router's real ISP public IPv4 address despite `gVisor` `utun` global routing being active.
- **Issue B**: Committing a multi-region configuration containing `hysteria2` nodes was aborted and rolled back by the C11 transaction broker (`guard_http_tx.c`) with `ERR_CODE=PROXY_UDP_MISMATCH`.

### 2. Root-Cause Analysis
- **Issue A (`+.stun.*.*` Fake-IP Filter + macOS `IP_BOUND_IF`)**: The configuration synthesizer initially inherited a common community `dns.fake-ip-filter` entry: `+.stun.*.*`. Because STUN domains were exempted from `198.18.0.1/16` Fake-IP allocation, DNS queries for `stun.l.google.com` returned real public IPv4 addresses. On macOS, Chromium's WebRTC UDP socket binds directly to the physical hardware interface via `setsockopt(..., IP_BOUND_IF, en0)`, **bypassing the system default `utun` routing table** and sending STUN binding requests straight out of the physical NIC.
- **Issue B (Upstream Kernel Implicit `udp: true` Semantics)**: For `hysteria2` proxies where `"udp"` was omitted in the input JSON/YAML, the upstream routing kernel's `/proxies` REST inspection endpoint unconditionally reports `"udp": true`, whereas `guard_http_tx.c` assumed omitted `"udp"` defaulted to `false` across all proxy protocols during post-reload readback verification.

### 3. Architectural Fix
1. **STUN Fake-IP Blackholing (`src/hermes/config-synth.v16.2.mjs`)**: Removed `+.stun.*.*` from `dns.fake-ip-filter` so every STUN hostname resolves inside the `198.18.0.1/16` Fake-IP sinkhole, paired with top-priority `AND,((NETWORK,UDP),(DST-PORT,3478-3479/5349-5350/19302-19309)),REJECT` rules.
2. **Protocol-Aware Readback Accounting (`native/hermes-c-guard/guard_http_tx.c`)**: Updated post-PUT proxy verification to compute `default_udp = (strcmp(pt, "hysteria2") == 0) ? 1 : 0` and recompiled cleanly under `-std=c11 -O2 -Wall -Wextra -Werror`.

### 4. Automated & Live Verification
- Constructive schema and zero-shadowing vector assertions in `src/hermes/config-synth.v16.2.mjs` verify first-match routing across mandatory anti-split-origin probes.
- Re-testing live browser ICE gathering confirmed **0 WebRTC public IP leaks** and **0 DNS leaks**, while transactional `full-reload`, `rules-only`, and `rollback` commits succeeded with zero packet drop.

---

## Case 3: Aborted `84 MB` System Font Streams Under a Hard `48 MB` V8 Heap Cap → Zero FD Leak Pipeline

### 1. Symptom Discovery
To avoid bundling proprietary Apple calligraphic fonts in the repository while keeping `OlympusBus` under `--max-old-space-size=48`, `src/bus.mjs` streams macOS system `.ttc` collections (such as `Xingkai.ttc`, `84.65 MB` on disk—nearly `2x` the entire V8 old-space heap limit!) directly from `/System/Library/AssetsV2/...`. Under rapid view switching or aborted HTTP client connections (`req.destroy()` after reading the first `16 KB` chunk), process open file descriptors (`lsof` / `/dev/fd`) monotonically climbed.

### 2. Root-Cause Analysis
1. Buffering an `84.65 MB` font with `fs.readFile` would immediately crash `OlympusBus` with a V8 `Allocation failed - JavaScript heap out of memory` fatal error under the `48 MB` cap.
2. An earlier `fs.createReadStream().pipe(res)` implementation attached no `res.on("close")` cleanup listener and started piping before verifying `rs.once("open")`, leaving underlying file descriptors unclosed whenever `WKWebView` cancelled an in-flight font request mid-stream.

### 3. Architectural Fix (`src/bus.mjs:serveStaticFile`)
Refactored static & zero-copy font serving around `16 KB` bounded chunks (`highWaterMark: 16 * 1024`) and explicit lifecycle coupling:
- Attach `res.on("close", () => { if (!rs.destroyed) rs.destroy(); })` immediately upon stream creation.
- Defer `res.writeHead(200, ...)` until `rs.once("open")`, checking `if (res.destroyed || res.writableEnded)` first so early client aborts immediately destroy `rs` before writing headers.
- Drive transfer exclusively via `node:stream` `pipeline(rs, res, callback)` so errors on either duplex end deterministically tear down both streams.

### 4. Automated Verification
Stress-tested with 25 consecutive HTTP requests to `/assets/muse/fonts/xingkai.ttc` where the client reads the first chunk and immediately calls `req.destroy()`: V8 `heapUsed` remained flat well below `28 MB`, and the process file-descriptor count returned from baseline `26` to **exact `26` (`leakedFds = 0`)**.

---

## Case 4: WebGL2 Analytic Inverse-Panini 3D Ray-Picking, Citardauq Stability & `0%` Idle CPU Halting

### 1. Symptom Discovery
In the `360°` Pantheon Rotunda (`public/rotunda-gl.js` & `public/app.js`), three subtle visual/performance defects emerged during high-DPI Retina testing:
1. Standard perspective projection stretched peripheral Corinthian columns horizontally by `>2.1x`, while standard cylindrical projection bent horizontal architraves; overlays using 2D HTML hit-rectangles drifted out of alignment whenever the viewport aspect ratio changed.
2. At grazing ray angles near the 24-coffer Roman dome seam and zenith Oculus ring, `float32` ray-sphere intersection exhibited sub-pixel shimmer ("moire jitter").
3. Keeping a continuous `120fps` `requestAnimationFrame` loop alive while the user read static text inside a sanctum wasted `6–11%` GPU/CPU power on battery.

### 2. Root-Cause Analysis
1. HTML DOM rectangles cannot represent curvilinear non-perspective projections without per-frame polygon approximation drift.
2. The textbook quadratic formula `(-b - sqrt(b*b - 4*a*c)) / (2*a)` suffers catastrophic significand cancellation in 23-bit `float32` mantissas whenever `b^2 >> |4ac|`.
3. Continuous RAF loops violate the "zero idle tax" philosophy of a resident sovereign shell.

### 3. Architectural Fix
1. **Conformal Stereographic Panini + Exact Analytic Inverse Picking (`public/rotunda-gl.js`)**: Implemented conformal Panini projection (`PANINI_K = 2.15`) in `GLSL ES 3.00`, and implemented its exact mathematical inverse in `pickDoorAtClientPoint()` on the JS side—achieving pixel-exact 3D hover/click picking on all 8 stone doors and the overhead Oculus with **zero DOM hitboxes**.
2. **Citardauq Quadratic Formula**: Replaced standard quadratic roots in shader ray intersections with `q = -0.5 * (b + sign(b) * sqrt(disc))`, avoiding subtraction of nearly equal floats and eliminating dome seam shimmer.
3. **Strict Demand-Driven Frame Halting (`public/app.js` & `public/sanctums/muse-renderer.js`)**:
   - In the Rotunda, once angular velocity damping converges (`|vel| < 1e-4` and transition timers complete), the render loop cancels itself (`app.rafId = null`).
   - In the `III · MUSE` 3D spherocylinder capsule jar, once average capsule kinetic energy remains below threshold for **16 consecutive frames**, the physics stepper automatically enters sleep mode (`0%` idle CPU/GPU) until the next pointer drag or jar-shake impulse.

### 4. Verification
Verified across `16:9`, `16:10`, and ultrawide viewports and under `1376:768` native `OlympusUI` `pageZoom` scaling: 3D door seam highlights track pointer rays to sub-pixel accuracy, and Activity Monitor confirms **`0.0%` CPU / `0.0%` GPU** within 400 ms of pointer rest.
