import Cocoa
import WebKit
import QuartzCore
import Darwin

// ============================================================================
// OLYMPUS · 万神总殿 — 按需瞬态无边框渲染视窗 (OlympusUI v2.1)
// 1. 首帧零白闪：等待 WebGL2 首帧就绪信号 (firstFrameReady) 后再以原生 CoreAnimation 丝滑浮现视窗
// 2. 100% 全屏沉浸无边框原生窗口（仅左上角保留原生红黄绿三点）
// 3. 关闭窗口（红点或 ⌘W）立即执行 Darwin.exit(0)，将 WebKit + Metal 显存 100% 归零释放
// ============================================================================

final class OlympusWebView: WKWebView {
    var lastLeftMouseDownEvent: NSEvent?

    override func mouseDown(with event: NSEvent) {
        self.lastLeftMouseDownEvent = event
        super.mouseDown(with: event)
    }
}

final class OlympusUIDelegate: NSObject, NSApplicationDelegate, NSWindowDelegate, WKScriptMessageHandler, WKNavigationDelegate {
    private var window: NSWindow!
    private var webView: OlympusWebView!
    private var hasRevealedWindow = false
    private let baseServerString: String = {
        let env = ProcessInfo.processInfo.environment
        let port = env["OLYMPUS_PORT"] ?? env["OLYMPUS_BUS_PORT"] ?? "17880"
        return "http://127.0.0.1:\(port)"
    }()
    private let baseStageWidth: CGFloat = 1376.0
    private let baseStageHeight: CGFloat = 768.0
    private var lastAppliedZoom: CGFloat = 1.0

    private let daemonPid: pid_t? = {
        if CommandLine.arguments.count > 1, let p = Int32(CommandLine.arguments[1]) {
            return p
        }
        return nil
    }()

    private let initialTarget: String? = {
        if CommandLine.arguments.count > 2 {
            return CommandLine.arguments[2].lowercased()
        }
        return nil
    }()

    func applicationDidFinishLaunching(_ notification: Notification) {
        NSApp.setActivationPolicy(.regular)
        let icnsURL = Bundle.main.bundleURL
            .deletingLastPathComponent() // MacOS -> Contents (if run directly) or Bundle root
        // Load AppIcon.icns from enclosing Olympus.app/Contents/Resources/AppIcon.icns
        let execURL = URL(fileURLWithPath: CommandLine.arguments[0]).resolvingSymlinksInPath()
        let resIconURL = execURL
            .deletingLastPathComponent()
            .deletingLastPathComponent()
            .appendingPathComponent("Resources/AppIcon.icns")
        if let iconImg = NSImage(contentsOf: resIconURL) {
            NSApp.applicationIconImage = iconImg
        }
        _ = icnsURL
        setupMainMenu()
        setupBorderlessWindow()

        // Safety fallback reveal if WebGL2 texture upload takes > 320ms
        DispatchQueue.main.asyncAfter(deadline: .now() + 0.32) { [weak self] in
            self?.revealWindowSmoothly()
        }
    }

    func applicationShouldTerminateAfterLastWindowClosed(_ sender: NSApplication) -> Bool {
        return true
    }

    func windowWillClose(_ notification: Notification) {
        webView?.stopLoading()
        Darwin.exit(0)
    }

    private func revealWindowSmoothly() {
        if hasRevealedWindow { return }
        hasRevealedWindow = true

        // Slight subtle scale/frame lift + alpha 0 -> 1 native macOS window entrance
        window.makeKeyAndOrderFront(nil)
        NSApp.activate(ignoringOtherApps: true)

        NSAnimationContext.runAnimationGroup { ctx in
            ctx.duration = 0.36
            ctx.timingFunction = CAMediaTimingFunction(controlPoints: 0.16, 1.0, 0.3, 1.0)
            self.window.animator().alphaValue = 1.0
        }
    }

    private func setupMainMenu() {
        let mainMenu = NSMenu()
        let appMenuItem = NSMenuItem()
        mainMenu.addItem(appMenuItem)

        let appMenu = NSMenu()
        appMenu.addItem(
            NSMenuItem(
                title: "收起总殿视窗（100% 释放渲染内存）",
                action: #selector(closeTransientWindow),
                keyEquivalent: "w"
            )
        )
        appMenu.addItem(
            NSMenuItem(
                title: "返回万神圆厅",
                action: #selector(goBackToRotunda),
                keyEquivalent: "["
            )
        )
        appMenu.addItem(
            NSMenuItem(
                title: "重新载入视图（重播启殿仪式）",
                action: #selector(reloadWebView),
                keyEquivalent: "r"
            )
        )
        appMenu.addItem(NSMenuItem.separator())
        appMenu.addItem(
            NSMenuItem(
                title: "彻底退出 OLYMPUS · 万神总殿",
                action: #selector(quitEntireOlympus),
                keyEquivalent: "q"
            )
        )
        appMenuItem.submenu = appMenu

        let editMenuItem = NSMenuItem()
        mainMenu.addItem(editMenuItem)
        let editMenu = NSMenu(title: "编辑")
        editMenu.addItem(NSMenuItem(title: "撤销", action: Selector(("undo:")), keyEquivalent: "z"))
        editMenu.addItem(NSMenuItem(title: "重做", action: Selector(("redo:")), keyEquivalent: "Z"))
        editMenu.addItem(NSMenuItem.separator())
        editMenu.addItem(NSMenuItem(title: "剪切", action: #selector(NSText.cut(_:)), keyEquivalent: "x"))
        editMenu.addItem(NSMenuItem(title: "复制", action: #selector(NSText.copy(_:)), keyEquivalent: "c"))
        editMenu.addItem(NSMenuItem(title: "粘贴", action: #selector(NSText.paste(_:)), keyEquivalent: "v"))
        editMenu.addItem(NSMenuItem(title: "全选", action: #selector(NSText.selectAll(_:)), keyEquivalent: "a"))
        editMenuItem.submenu = editMenu

        let viewMenuItem = NSMenuItem()
        mainMenu.addItem(viewMenuItem)
        let viewMenu = NSMenu(title: "视图")
        viewMenu.addItem(
            NSMenuItem(
                title: "标准基准尺寸 (1376×768 · 100%)",
                action: #selector(resetCanonicalWindowSize),
                keyEquivalent: "0"
            )
        )
        viewMenu.addItem(
            NSMenuItem(
                title: "等比放大总殿视窗",
                action: #selector(scaleWindowUp),
                keyEquivalent: "="
            )
        )
        viewMenu.addItem(
            NSMenuItem(
                title: "等比缩小总殿视窗",
                action: #selector(scaleWindowDown),
                keyEquivalent: "-"
            )
        )
        viewMenuItem.submenu = viewMenu

        NSApp.mainMenu = mainMenu
    }

    @objc private func closeTransientWindow() {
        window.close()
        Darwin.exit(0)
    }

    @objc private func goBackToRotunda() {
        webView.evaluateJavaScript("window.olympusNavigate && window.olympusNavigate('rotunda');", completionHandler: nil)
    }

    @objc private func reloadWebView() {
        webView.reload()
    }

    @objc private func resetCanonicalWindowSize() {
        applySteppedWindowScale(targetWidth: baseStageWidth, recenter: false)
    }

    @objc private func scaleWindowUp() {
        guard let win = window else { return }
        applySteppedWindowScale(targetWidth: round(win.frame.width * 1.10), recenter: false)
    }

    @objc private func scaleWindowDown() {
        guard let win = window else { return }
        applySteppedWindowScale(targetWidth: round(win.frame.width / 1.10), recenter: false)
    }

    private func applySteppedWindowScale(targetWidth: CGFloat, recenter: Bool) {
        guard let win = window, !win.styleMask.contains(.fullScreen) else { return }
        let vis = win.screen?.visibleFrame ?? NSScreen.main?.visibleFrame ?? NSRect(x: 0, y: 0, width: 1920, height: 1080)
        let aspect = baseStageWidth / baseStageHeight
        let maxWByWidth = vis.width * 0.98
        let maxWByHeight = vis.height * 0.98 * aspect
        let maxW = max(688.0, min(maxWByWidth, maxWByHeight))
        let clampedW = min(maxW, max(688.0, targetWidth))
        let clampedH = round(clampedW / aspect)

        let oldFrame = win.frame
        var nextX = round(oldFrame.midX - clampedW * 0.5)
        var nextY = round(oldFrame.midY - clampedH * 0.5)
        if recenter {
            nextX = round(vis.midX - clampedW * 0.5)
            nextY = round(vis.midY - clampedH * 0.5)
        } else {
            nextX = max(vis.minX, min(vis.maxX - clampedW, nextX))
            nextY = max(vis.minY, min(vis.maxY - clampedH, nextY))
        }
        win.setFrame(NSRect(x: nextX, y: nextY, width: clampedW, height: clampedH), display: true, animate: true)
        layoutProportionalStage(forceDispatchResize: true)
    }

    @objc private func quitEntireOlympus() {
        if let dpid = daemonPid, dpid > 0 {
            kill(dpid, SIGTERM)
        }
        Darwin.exit(0)
    }

    func userContentController(_ userContentController: WKUserContentController, didReceive message: WKScriptMessage) {
        if message.name == "firstFrameReady" {
            revealWindowSmoothly()
        } else if message.name == "windowDrag", let ev = webView.lastLeftMouseDownEvent {
            window.performDrag(with: ev)
        } else if message.name == "setAppearance", let mode = message.body as? String {
            if mode == "night" {
                window.appearance = NSAppearance(named: .darkAqua)
                window.backgroundColor = NSColor(srgbRed: 0x0B / 255.0, green: 0x10 / 255.0, blue: 0x16 / 255.0, alpha: 1.0)
            } else {
                window.appearance = NSAppearance(named: .aqua)
                window.backgroundColor = NSColor(srgbRed: 0xDF / 255.0, green: 0xE5 / 255.0, blue: 0xEC / 255.0, alpha: 1.0)
            }
        }
    }

    func webView(_ webView: WKWebView, didFinish navigation: WKNavigation!) {
        layoutProportionalStage(forceDispatchResize: true)
    }

    func windowDidResize(_ notification: Notification) {
        layoutProportionalStage(forceDispatchResize: false)
    }

    func windowDidEndLiveResize(_ notification: Notification) {
        layoutProportionalStage(forceDispatchResize: true)
    }

    func windowDidChangeBackingProperties(_ notification: Notification) {
        layoutProportionalStage(forceDispatchResize: true)
    }

    func windowDidEnterFullScreen(_ notification: Notification) {
        layoutProportionalStage(forceDispatchResize: true)
    }

    func windowDidExitFullScreen(_ notification: Notification) {
        layoutProportionalStage(forceDispatchResize: true)
    }

    private func layoutProportionalStage(forceDispatchResize: Bool) {
        guard let rootView = window?.contentView, webView != nil else { return }
        let bounds = rootView.bounds
        if bounds.width < 16 || bounds.height < 16 { return }

        let targetAspect = baseStageWidth / baseStageHeight
        var stageW = bounds.width
        var stageH = round(stageW / targetAspect)
        if stageH > bounds.height {
            stageH = bounds.height
            stageW = round(stageH * targetAspect)
        }
        let originX = floor((bounds.width - stageW) * 0.5)
        let originY = floor((bounds.height - stageH) * 0.5)
        let nextFrame = NSRect(x: originX, y: originY, width: stageW, height: stageH)
        if webView.frame != nextFrame {
            webView.frame = nextFrame
        }

        let zoom = max(0.45, stageW / baseStageWidth)
        let zoomChanged = abs(webView.pageZoom - zoom) > 0.0004 || abs(lastAppliedZoom - zoom) > 0.0004
        if zoomChanged {
            webView.pageZoom = zoom
            lastAppliedZoom = zoom
        }
        if zoomChanged || forceDispatchResize {
            let safePad = max(84, Int(ceil(76.0 / zoom)))
            let js = """
            if (document.documentElement) {
              document.documentElement.style.setProperty('--oly-safe-traffic-pad', '\(safePad)px');
            }
            window.dispatchEvent(new Event('resize'));
            """
            webView.evaluateJavaScript(js, completionHandler: nil)
        }
    }

    private func setupBorderlessWindow() {
        let vis = NSScreen.main?.visibleFrame ?? NSRect(x: 0, y: 0, width: 1920, height: 1080)
        let aspect = baseStageWidth / baseStageHeight
        let maxInitW = min(baseStageWidth, min(vis.width * 0.96, vis.height * 0.96 * aspect))
        let initW = max(688.0, round(maxInitW))
        let initH = round(initW / aspect)
        let rect = NSRect(x: 0, y: 0, width: initW, height: initH)
        window = NSWindow(
            contentRect: rect,
            styleMask: [.titled, .closable, .miniaturizable, .resizable, .fullSizeContentView],
            backing: .buffered,
            defer: false
        )
        window.setFrame(rect, display: false)
        window.title = "OLYMPUS · 万神总殿"
        window.titleVisibility = .hidden
        window.titlebarAppearsTransparent = true
        window.isMovableByWindowBackground = false
        window.isOpaque = true
        // Quiet stone tone before first frame so zero bright white flash ever occurs
        window.backgroundColor = NSColor(srgbRed: 0x13 / 255.0, green: 0x19 / 255.0, blue: 0x20 / 255.0, alpha: 1.0)
        window.alphaValue = 0.0
        window.hasShadow = true
        // Strict 1376:768 (86:48) aspect ratio lock + uniform proportional stage scaling down to 50% (688×384)
        window.minSize = NSSize(width: 688, height: 384)
        window.aspectRatio = NSSize(width: 1376, height: 768)
        window.appearance = NSAppearance(named: .aqua)
        window.center()
        window.delegate = self

        let rootView = NSView(frame: NSRect(origin: .zero, size: window.frame.size))
        rootView.autoresizingMask = [.width, .height]
        rootView.wantsLayer = true
        window.contentView = rootView

        let ucc = WKUserContentController()
        ucc.add(self, name: "firstFrameReady")
        ucc.add(self, name: "windowDrag")
        ucc.add(self, name: "setAppearance")

        let scaleGuardJS = """
        (function() {
          var applyStyle = function() {
            if (!document.head || document.getElementById('oly-proportional-guard')) return;
            var st = document.createElement('style');
            st.id = 'oly-proportional-guard';
            st.textContent = ':root { --oly-safe-traffic-pad: 84px; } .sanctum-architrave, .muse-arch, .hm-architrave { padding-left: var(--oly-safe-traffic-pad, 84px) !important; }';
            document.head.appendChild(st);
          };
          if (document.head) applyStyle();
          else document.addEventListener('DOMContentLoaded', applyStyle, { once: true });
        })();
        """
        ucc.addUserScript(WKUserScript(source: scaleGuardJS, injectionTime: .atDocumentStart, forMainFrameOnly: true))

        let cfg = WKWebViewConfiguration()
        cfg.userContentController = ucc
        cfg.websiteDataStore = WKWebsiteDataStore.nonPersistent()

        webView = OlympusWebView(frame: rootView.bounds, configuration: cfg)
        webView.translatesAutoresizingMaskIntoConstraints = true
        webView.navigationDelegate = self
        webView.setValue(false, forKey: "drawsBackground")
        rootView.addSubview(webView)
        layoutProportionalStage(forceDispatchResize: false)

        var urlStr = baseServerString
        if let target = initialTarget, target != "rotunda" && target != "olympus" && target != "awakening" {
            urlStr += "/#sanctum/\(target)"
        }
        if let url = URL(string: urlStr) {
            webView.load(URLRequest(url: url))
        }
    }
}

let app = NSApplication.shared
let delegate = OlympusUIDelegate()
app.delegate = delegate
app.run()
