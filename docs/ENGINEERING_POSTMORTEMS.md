# OLYMPUS engineering notes

These four cases describe issues observed during development. The public sandbox uses simulated routing and fictional memories. The [test summary](../README.md#5-verification) distinguishes the two default suites from optional checks. Compiling the native components does not validate live routing, memory usage or rendering speed.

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
The current implementation checks the execution mode at several points.
1. **Layer 1 — Pre-Import Bus Namespace Allowlist (`src/bus.mjs`)**: Under `OLYMPUS_BUS_ISOLATED_TEST=1`, only `ISOLATED_ALLOWED_API_NAMESPACES = new Set(["zeus", "muse", "olympus", "hestia"])` are permitted. Any request to `/api/hermes/*` or `/api/artemis/*` is rejected with `503 ISOLATED_ROUTE_DISABLED` **before** `import()` executes.
2. **Layer 2 — Deity Adapter Gate (`src/deities/hermes.mjs`)**: Explicitly throws `503 ISOLATED_ROUTE_DISABLED` at the handler entrypoint.
3. **Layer 3 — Inert Singleton Stub (`src/hermes/engine.mjs`)**: Under `OLYMPUS_BUS_ISOLATED_TEST=1`, module evaluation instantiates `createIsolatedDisabledHermesStub()` instead of `createHermesEngineV16_2()`, keeping the production broker out of the test path. Additionally, when no setuid broker is installed (or `OLYMPUS_SANDBOX_PREVIEW=1`), it falls back to an in-memory `createSandboxPreviewHermesEngine()`.
4. **Layer 4 — Canonical `realpathSync` Guard Client Refusal (`src/hermes/guard-client.v16.2.mjs`)**: `assertNotIsolatedProdGuard()` resolves symlinks via `fs.realpathSync()` and refuses to execute `execFile` against `/Library/Application Support/Olympus/hermes` whenever `OLYMPUS_BUS_ISOLATED_TEST=1` is active.

### 4. Automated Verification
`scripts/zeus-audit/batch_a.test.mjs` (`ISO-1 Canary`) snapshots `pgrep -f mihomo-core` PIDs before and after firing `GET/POST` requests at `/api/hermes/status`, `/api/hermes/state`, `/api/hermes/update`, and `/api/artemis/status`, asserting both `HTTP 503 ISOLATED_ROUTE_DISABLED` and strict host daemon PID invariance.

---

## Case 2 · Network settings and runtime observations

A development setup with two network interfaces produced inconsistent results between a DNS check and browser connectivity. A separate configuration was rolled back because the external engine and broker interpreted an omitted protocol option differently.

The changes concern the configuration synthesizer and `native/hermes-c-guard/guard_http_tx.c`. The public build checks that the C sources compile with warnings treated as errors. The preview uses simulated addresses, so neither the build nor the preview verifies behavior on a particular machine or network.

---

## Case 3 · Closing file streams after a client disconnects

### 1. Symptom Discovery
OLYMPUS streams locally installed fonts. During development, repeated client disconnects left more file descriptors open than expected.

### 2. Root-Cause Analysis
1. Reading a whole font into a buffer can increase process memory. The 48 MiB V8 old-space setting does not describe the memory used by all buffers.
2. An earlier `fs.createReadStream().pipe(res)` implementation attached no `res.on("close")` cleanup listener and started piping before verifying `rs.once("open")`, leaving underlying file descriptors unclosed whenever `WKWebView` cancelled an in-flight font request mid-stream.

### 3. Architectural Fix (`src/bus.mjs:serveStaticFile`)
The server uses `highWaterMark: 16 * 1024` and ties the file stream to the response lifecycle.
- Attach `res.on("close", () => { if (!rs.destroyed) rs.destroy(); })` immediately upon stream creation.
- Defer `res.writeHead(200, ...)` until `rs.once("open")`, checking `if (res.destroyed || res.writableEnded)` first so early client aborts immediately destroy `rs` before writing headers.
- Drive transfer exclusively via `node:stream` `pipeline(rs, res, callback)` so errors on either duplex end deterministically tear down both streams.

### 4. Automated Verification
The related MUSE test interrupts a stream after the first chunk and compares open descriptor counts. A standalone MUSE run reported `leakedFds = 0`. It exercised the standalone HTTP service. Testing the OLYMPUS route requires the optional integration setup.

---

## Case 4 · WebGL2 picking and demand-driven rendering

### 1. Symptom Discovery
In the `360°` Pantheon Rotunda (`public/rotunda-gl.js` & `public/app.js`), three subtle visual/performance defects emerged during high-DPI Retina testing:
1. Rectangular overlays drifted away from the projected doors when the viewport changed shape.
2. At grazing ray angles near the 24-coffer Roman dome seam and zenith Oculus ring, `float32` ray-sphere intersection exhibited sub-pixel shimmer ("moire jitter").
3. The renderer continued requesting frames when the scene was static.

### 2. Root-Cause Analysis
1. Rectangular overlays approximate the curved projected boundaries.
2. In a quadratic root calculation, subtracting similar floating-point values can lose significant digits.
3. A continuous loop redraws the scene even when no visible state changes.

### 3. Architectural Fix
1. **Panini projection and picking.** `public/rotunda-gl.js` draws the scene. `pickDoorAtClientPoint()` maps pointer coordinates back to a ray so the renderer and input handling can share the same geometry.
2. **Quadratic roots.** The shader uses a rearranged quadratic formula to reduce cancellation near grazing intersections.
3. **Strict Demand-Driven Frame Halting (`public/app.js` & `public/sanctums/muse-renderer.js`)**:
   - In the Rotunda, once angular velocity damping converges (`|vel| < 1e-4` and transition timers complete), the render loop cancels itself (`app.rafId = null`).
   - The capsule simulation pauses after 16 consecutive quiet frames and resumes after an interaction.

### 4. Verification
The optional MUSE browser checks sample three viewport sizes, inspect the formula ribbon and check for extra physics or rendering steps after navigation. These checks measure specific layout and idle-loop behavior. Sustained frame rates and total CPU or GPU utilization require separate profiling.
