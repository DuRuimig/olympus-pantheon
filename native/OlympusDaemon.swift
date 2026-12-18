import Cocoa
import Carbon
import ApplicationServices
import UserNotifications
import Darwin

// ============================================================================
// OLYMPUS · 万神总殿 & HESTIA · 赫斯提亚幕后守火守护进程
// 铁律：纯 Swift Cocoa，物理禁止 import WebKit (~18–22 MB RSS, Timer.tolerance >= 2.0s)
// 职责：
//  1. 占据 macOS 顶部状态栏唯一常驻图标 (OLYMPUS) + 海外伪装态双时区防作息错乱显示
//  2. 托管单端口控制总线 OlympusBus (127.0.0.1:17880, --max-old-space-size=48)
//  3. Hestia 内存巡检看门狗 (proc_pid_rusage 零子进程采样，越界触发 GC，无窗口零轮询)
//  4. 响应 olympus://<deity> 协议地址与按需拉起瞬态 OlympusUI 窗口
// ============================================================================

private func physicalFootprintMB(_ pid: pid_t) -> Double {
    if pid <= 0 { return 0.0 }
    var info = rusage_info_v4()
    let ret: Int32 = withUnsafeMutablePointer(to: &info) { ptr in
        ptr.withMemoryRebound(to: rusage_info_t?.self, capacity: 1) { rptr in
            proc_pid_rusage(pid, RUSAGE_INFO_V4, rptr)
        }
    }
    if ret == 0 && info.ri_phys_footprint > 0 {
        return Double(info.ri_phys_footprint) / (1024.0 * 1024.0)
    }
    var taskInfo = proc_taskinfo()
    let size = Int32(MemoryLayout<proc_taskinfo>.stride)
    if proc_pidinfo(pid, PROC_PIDTASKINFO, 0, &taskInfo, size) == size {
        return Double(taskInfo.pti_resident_size) / (1024.0 * 1024.0)
    }
    return 14.0
}

final class OlympusDaemonDelegate: NSObject, NSApplicationDelegate {
    private var statusItem: NSStatusItem!
    private var bjMenuInfoItem: NSMenuItem!
    private var sysTzMenuInfoItem: NSMenuItem!
    private var hestiaMenuInfoItem: NSMenuItem!
    private var themeToggleItem: NSMenuItem!
    private var hermesQuickSummaryItem: NSMenuItem!
    private var hermesSysProxyMenuItem: NSMenuItem!
    private var hermesRegionMenuItems: [String: NSMenuItem] = [:]

    private var permRootMenuItem: NSMenuItem!
    private var permAxMenuItem: NSMenuItem!
    private var permScreenMenuItem: NSMenuItem!
    private var permAutoMenuItem: NSMenuItem!
    private var permFoldersMenuItem: NSMenuItem!
    private var permNotifMenuItem: NSMenuItem!
    private var permLoginMenuItem: NSMenuItem!
    private var permFdaMenuItem: NSMenuItem!

    private var permNotifGranted: Bool = false
    private var permAutoGranted: Bool = false
    private var permFoldersGranted: Bool = false
    private var permFdaGranted: Bool = false

    private var permGuidePanel: NSPanel?
    private var permGuidePollTimer: Timer?
    private var permRowLabels: [String: NSTextField] = [:]
    private var permRowButtons: [String: NSButton] = [:]
    private var permSummaryField: NSTextField?

    private var watchdogTimer: Timer?
    private var busProcess: Process?
    private var knownBusPid: pid_t = 0
    private var knownMihomoPid: pid_t = 0
    private var uiProcess: Process?
    private var pendingDeepTarget: String?

    private let busPort: String = {
        let env = ProcessInfo.processInfo.environment
        return env["OLYMPUS_PORT"] ?? env["OLYMPUS_BUS_PORT"] ?? "17880"
    }()
    private lazy var busBaseURL: URL = URL(string: "http://127.0.0.1:\(busPort)")!
    private let projectRoot: String = {
        let env = ProcessInfo.processInfo.environment
        if let explicit = env["OLYMPUS_ROOT"], !explicit.isEmpty {
            return explicit
        }
        if let plistRoot = Bundle.main.infoDictionary?["OlympusProjectRoot"] as? String,
           !plistRoot.isEmpty,
           FileManager.default.fileExists(atPath: "\(plistRoot)/src/bus.mjs") {
            return plistRoot
        }
        let bundleParent = Bundle.main.bundleURL.deletingLastPathComponent()
        for candidate in [bundleParent.path, bundleParent.deletingLastPathComponent().path, FileManager.default.currentDirectoryPath] {
            if FileManager.default.fileExists(atPath: "\(candidate)/src/bus.mjs") {
                return candidate
            }
        }
        return FileManager.default.currentDirectoryPath
    }()
    private let nodeBinary: String = {
        let env = ProcessInfo.processInfo.environment
        if let explicit = env["OLYMPUS_NODE_BIN"], !explicit.isEmpty, FileManager.default.isExecutableFile(atPath: explicit) {
            return explicit
        }
        let homeLocal = (NSHomeDirectory() as NSString).appendingPathComponent(".local/bin/node")
        for candidate in [homeLocal, "/opt/homebrew/bin/node", "/usr/local/bin/node"] {
            if FileManager.default.isExecutableFile(atPath: candidate) {
                return candidate
            }
        }
        return "/usr/bin/env"
    }()
    private var appBundleId: String {
        return Bundle.main.bundleIdentifier
            ?? ProcessInfo.processInfo.environment["OLYMPUS_BUNDLE_ID"]
            ?? "dev.olympus.pantheon"
    }
    private var currentTheme: String = "day"
    private var lastBusRssMb: Double = 24.0
    private var lastMihomoRssMb: Double = 0.0
    private var hermesMainRegion: String = "us"
    private var hermesSysProxyActive: Bool = false
    private var hermesTenPass: Int = 10
    private var hermesConflictPort: Int = 0

    private let launchBackgroundOnly: Bool = CommandLine.arguments.contains("--background")

    private let bjBarFormatter: DateFormatter = {
        let f = DateFormatter()
        f.locale = Locale(identifier: "zh_CN")
        f.timeZone = TimeZone(identifier: "Asia/Shanghai")
        f.dateFormat = "M/d EEE HH:mm"
        return f
    }()

    private let bjDetailFormatter: DateFormatter = {
        let f = DateFormatter()
        f.locale = Locale(identifier: "zh_CN")
        f.timeZone = TimeZone(identifier: "Asia/Shanghai")
        f.dateFormat = "yyyy-MM-dd EEE HH:mm"
        return f
    }()

    private let localShortFormatter: DateFormatter = {
        let f = DateFormatter()
        f.locale = Locale(identifier: "zh_CN")
        f.dateFormat = "MM-dd HH:mm"
        return f
    }()

    override init() {
        super.init()
        NSAppleEventManager.shared().setEventHandler(
            self,
            andSelector: #selector(handleGetURLEvent(_:withReplyEvent:)),
            forEventClass: AEEventClass(kInternetEventClass),
            andEventID: AEEventID(kAEGetURL)
        )
    }

    func applicationDidFinishLaunching(_ notification: Notification) {
        // Single-instance daemon lock: if another Olympus daemon is already running, forward intent & exit immediately (zero duplicate icons!)
        let myPid = ProcessInfo.processInfo.processIdentifier
        for app in NSWorkspace.shared.runningApplications where app.processIdentifier != myPid {
            if app.executableURL?.lastPathComponent == "Olympus" {
                if CommandLine.arguments.contains("--request-permissions") {
                    if let u = URL(string: "olympus://permissions") { NSWorkspace.shared.open(u) }
                } else if !launchBackgroundOnly {
                    if let u = URL(string: "olympus://rotunda") { NSWorkspace.shared.open(u) }
                }
                Darwin.exit(0)
            }
        }

        NSApp.setActivationPolicy(.accessory)
        setupStatusBar()
        refreshPermissionStatesAsync()
        startHestiaLowPowerWatchdog()
        if CommandLine.arguments.contains("--request-permissions") {
            DispatchQueue.main.asyncAfter(deadline: .now() + 0.35) { [weak self] in
                self?.showPermissionGuideAndTriggerMissing()
            }
        }
        ensureBusAndMaybeOpenUI(attempt: 0, shouldOpenUI: !launchBackgroundOnly && !CommandLine.arguments.contains("--request-permissions"))
    }

    func applicationShouldHandleReopen(_ sender: NSApplication, hasVisibleWindows flag: Bool) -> Bool {
        let target = pendingDeepTarget ?? "awakening"
        pendingDeepTarget = nil
        openOrNavigateUI(target: target)
        return true
    }

    func applicationWillTerminate(_ notification: Notification) {
        watchdogTimer?.invalidate()
        if let ui = uiProcess, ui.isRunning { ui.terminate() }
        if let bus = busProcess, bus.isRunning {
            bus.terminate()
        } else if knownBusPid > 0 {
            kill(knownBusPid, SIGTERM)
        }
    }

    // Handle olympus://<deity> URL scheme
    @objc private func handleGetURLEvent(_ event: NSAppleEventDescriptor, withReplyEvent replyEvent: NSAppleEventDescriptor) {
        guard let urlStr = event.paramDescriptor(forKeyword: AEKeyword(keyDirectObject))?.stringValue,
              let url = URL(string: urlStr) else { return }
        let rawHost = (url.host ?? url.path).trimmingCharacters(in: CharacterSet(charactersIn: "/")).lowercased()
        if rawHost == "permissions" || rawHost == "auth" {
            showPermissionGuideAndTriggerMissing()
            return
        }
        let target = rawHost.isEmpty ? "rotunda" : rawHost
        pendingDeepTarget = target
        ensureBusAndMaybeOpenUI(attempt: 0, shouldOpenUI: true)
    }

    private func currentMacTimeZoneId() -> String {
        if let dest = try? FileManager.default.destinationOfSymbolicLink(atPath: "/etc/localtime"),
           let range = dest.range(of: "zoneinfo/") {
            return String(dest[range.upperBound...])
        }
        return TimeZone.current.identifier
    }

    private func describeTz(_ tz: String) -> String {
        if tz == "Asia/Shanghai" || tz == "Asia/Chongqing" { return "北京时间" }
        if tz == "Asia/Taipei" { return "台北时间" }
        if tz == "Asia/Tokyo" { return "东京时间" }
        if tz == "Asia/Hong_Kong" { return "香港时间" }
        if tz == "America/Los_Angeles" || tz == "America/Vancouver" { return "美西时间" }
        if tz == "America/New_York" || tz == "America/Detroit" { return "美东时间" }
        if tz.hasPrefix("America/") { return "美国时间" }
        return tz
    }

    private func setupStatusBar() {
        statusItem = NSStatusBar.system.statusItem(withLength: NSStatusItem.variableLength)
        if let btn = statusItem.button {
            btn.font = NSFont.monospacedDigitSystemFont(ofSize: 12.0, weight: .medium)
            btn.title = "OLYMPUS"
        }

        let menu = NSMenu()

        hestiaMenuInfoItem = NSMenuItem(title: "HESTIA 守火：静默巡检就绪", action: nil, keyEquivalent: "")
        hestiaMenuInfoItem.isEnabled = false
        bjMenuInfoItem = NSMenuItem(title: "正常北京：--", action: nil, keyEquivalent: "")
        bjMenuInfoItem.isEnabled = false
        sysTzMenuInfoItem = NSMenuItem(title: "本机时区：--", action: nil, keyEquivalent: "")
        sysTzMenuInfoItem.isEnabled = false

        menu.addItem(hestiaMenuInfoItem)
        menu.addItem(bjMenuInfoItem)
        menu.addItem(sysTzMenuInfoItem)
        menu.addItem(NSMenuItem.separator())

        menu.addItem(NSMenuItem(title: "打开 OLYMPUS · 万神圆厅", action: #selector(openRotunda), keyEquivalent: "o"))
        menu.addItem(NSMenuItem(title: "重播启殿开机动画", action: #selector(replayAwakening), keyEquivalent: ""))
        menu.addItem(NSMenuItem.separator())

        let zeusItem = NSMenuItem(title: "I · ZEUS — 宙斯雷霆统帅内殿", action: #selector(openZeus), keyEquivalent: "1")
        let hermesItem = NSMenuItem(title: "II · HERMES — 赫尔墨斯跨界移居内殿", action: #selector(openHermes), keyEquivalent: "2")
        let museItem = NSMenuItem(title: "III · MUSE — 缪斯四舱记忆典藏内殿", action: #selector(openMuse), keyEquivalent: "3")
        let artemisItem = NSMenuItem(title: "IV · ARTEMIS — 阿尔忒弥斯月夜狩猎台", action: #selector(openArtemis), keyEquivalent: "4")
        menu.addItem(zeusItem)
        menu.addItem(hermesItem)

        // HERMES Quick Teleport & Clean Capsule Submenu
        let hermesQuickRoot = NSMenuItem(title: "   ↳ HERMES · 快捷跨界移居与专舱", action: nil, keyEquivalent: "")
        let hSub = NSMenu()
        hermesQuickSummaryItem = NSMenuItem(title: "路由内核：:17897 准备中…", action: nil, keyEquivalent: "")
        hermesQuickSummaryItem.isEnabled = false
        hSub.addItem(hermesQuickSummaryItem)
        hSub.addItem(NSMenuItem.separator())

        let usTele = NSMenuItem(title: "一键全量移居美国 (US · en-US)", action: #selector(teleportUS), keyEquivalent: "")
        let twTele = NSMenuItem(title: "一键全量移居台湾 (TW · zh-TW)", action: #selector(teleportTW), keyEquivalent: "")
        let jpTele = NSMenuItem(title: "一键全量移居日本 (JP · en-JP)", action: #selector(teleportJP), keyEquivalent: "")
        hermesRegionMenuItems = ["us": usTele, "tw": twTele, "jp": jpTele]
        hSub.addItem(usTele)
        hSub.addItem(twTele)
        hSub.addItem(jpTele)
        hSub.addItem(NSMenuItem.separator())

        hSub.addItem(NSMenuItem(title: "启动当前驻地纯净 Chrome 专舱", action: #selector(launchHermesCapsule), keyEquivalent: ""))
        hermesSysProxyMenuItem = NSMenuItem(title: "开启系统全局代理接管 (:17897)", action: #selector(toggleHermesSysProxy), keyEquivalent: "")
        hSub.addItem(hermesSysProxyMenuItem)
        hSub.addItem(NSMenuItem.separator())
        hSub.addItem(NSMenuItem(title: "一键回国还原 (东八区中文)", action: #selector(restoreHomeCN), keyEquivalent: ""))

        hermesQuickRoot.submenu = hSub
        menu.addItem(hermesQuickRoot)

        menu.addItem(museItem)
        menu.addItem(artemisItem)
        menu.addItem(NSMenuItem.separator())

        themeToggleItem = NSMenuItem(title: "切换至星夜境 (N-03)", action: #selector(toggleRealmTheme), keyEquivalent: "d")
        menu.addItem(themeToggleItem)
        menu.addItem(NSMenuItem(title: "HESTIA · 立即执行空闲内存回收", action: #selector(triggerManualGc), keyEquivalent: ""))

        permRootMenuItem = NSMenuItem(title: "HESTIA · 系统权限与开机自启巡检", action: nil, keyEquivalent: "")
        let pSub = NSMenu()
        pSub.addItem(NSMenuItem(title: "打开系统权限实时核验面板 & 补弹缺失项…", action: #selector(showPermissionGuideAndTriggerMissing), keyEquivalent: ""))
        pSub.addItem(NSMenuItem(title: "重新触发全部缺失权限申请", action: #selector(requestAllSystemPermissions), keyEquivalent: ""))
        pSub.addItem(NSMenuItem.separator())

        permAxMenuItem = NSMenuItem(title: "辅助功能控机 (I · ZEUS)", action: #selector(promptOrOpenAccessibility), keyEquivalent: "")
        permScreenMenuItem = NSMenuItem(title: "屏幕视觉感知 (I · ZEUS)", action: #selector(promptOrOpenScreenRecording), keyEquivalent: "")
        permAutoMenuItem = NSMenuItem(title: "自动化控制 (HERMES / ZEUS)", action: #selector(promptOrOpenAutomation), keyEquivalent: "")
        permFoldersMenuItem = NSMenuItem(title: "受保护目录读写 (文稿 / 下载 / 桌面)", action: #selector(promptProtectedFolders), keyEquivalent: "")
        permNotifMenuItem = NSMenuItem(title: "系统通知推送 (ZEUS / ARTEMIS)", action: #selector(promptOrOpenNotifications), keyEquivalent: "")
        permLoginMenuItem = NSMenuItem(title: "开机静默自启守护 (LaunchAgent)", action: #selector(toggleLoginLaunchAgent), keyEquivalent: "")
        pSub.addItem(permAxMenuItem)
        pSub.addItem(permScreenMenuItem)
        pSub.addItem(permAutoMenuItem)
        pSub.addItem(permFoldersMenuItem)
        pSub.addItem(permNotifMenuItem)
        pSub.addItem(permLoginMenuItem)
        pSub.addItem(NSMenuItem.separator())

        permFdaMenuItem = NSMenuItem(title: "完全磁盘访问权限 (可选进阶 · 点击跳转设置)", action: #selector(openFullDiskAccessSettings), keyEquivalent: "")
        pSub.addItem(permFdaMenuItem)
        pSub.addItem(NSMenuItem(title: "在访达中定位 /Applications/Olympus.app", action: #selector(revealOlympusAppInFinder), keyEquivalent: ""))

        permRootMenuItem.submenu = pSub
        menu.addItem(permRootMenuItem)
        menu.addItem(NSMenuItem.separator())

        menu.addItem(NSMenuItem(title: "退出 OLYMPUS · 万神总殿", action: #selector(NSApplication.terminate(_:)), keyEquivalent: "q"))

        statusItem.menu = menu
        refreshStatusBarLabels()
    }

    // Timer.tolerance >= 2.0s strictly enforced per OLYMPUS_MASTER_HANDOFF.md §三.1
    private func startHestiaLowPowerWatchdog() {
        let timer = Timer.scheduledTimer(withTimeInterval: 15.0, repeats: true) { [weak self] _ in
            self?.runHestiaWatchdogTick()
        }
        timer.tolerance = 3.0
        RunLoop.main.add(timer, forMode: .common)
        self.watchdogTimer = timer
    }

    private func refreshStatusBarLabels() {
        let now = Date()
        let sysTzId = currentMacTimeZoneId()
        let isDisguised = !(sysTzId == "Asia/Shanghai" || sysTzId == "Asia/Chongqing")

        if let btn = statusItem.button {
            btn.title = isDisguised ? "OLYMPUS · 北京 \(bjBarFormatter.string(from: now))" : "OLYMPUS"
        }

        let daemonMb = physicalFootprintMB(ProcessInfo.processInfo.processIdentifier)
        let activeBusPid: pid_t = (busProcess?.isRunning == true) ? (busProcess?.processIdentifier ?? 0) : knownBusPid
        if activeBusPid > 0 {
            let measuredBus = physicalFootprintMB(activeBusPid)
            if measuredBus > 1.0 { lastBusRssMb = measuredBus }
        }
        if knownMihomoPid > 0 {
            let measuredMihomo = physicalFootprintMB(knownMihomoPid)
            lastMihomoRssMb = measuredMihomo > 0.5 ? measuredMihomo : 0.0
        } else {
            lastMihomoRssMb = 0.0
        }
        let baseMb = daemonMb + lastBusRssMb
        let uiStateText = (uiProcess?.isRunning == true) ? "视窗开启" : "视窗归零"
        if lastMihomoRssMb > 0.5 {
            hestiaMenuInfoItem.title = String(format: "HESTIA 守火：底座 %.1f + 路由核 %.1f MB (%@)", baseMb, lastMihomoRssMb, uiStateText)
        } else {
            hestiaMenuInfoItem.title = String(format: "HESTIA 守火：静默 %.1f / 55 MB (%@)", baseMb, uiStateText)
        }

        if hermesQuickSummaryItem != nil {
            let proxyTag = hermesSysProxyActive ? "系统代理已接管" : (hermesConflictPort > 0 ? "与 :\(hermesConflictPort) 零断网共存" : "终端与专舱守护中")
            hermesQuickSummaryItem.title = "入口 :17897 · 十维护盾 \(hermesTenPass)/10 · \(proxyTag)"
            for (rk, item) in hermesRegionMenuItems {
                item.state = (rk == hermesMainRegion) ? .on : .off
            }
            hermesSysProxyMenuItem.state = hermesSysProxyActive ? .on : .off
            hermesSysProxyMenuItem.title = hermesSysProxyActive ? "系统全局代理接管中 (:17897 · 点击关闭)" : "开启系统全局代理接管 (:17897)"
        }

        bjMenuInfoItem.title = "正常北京：\(bjDetailFormatter.string(from: now))"
        localShortFormatter.timeZone = TimeZone(identifier: sysTzId) ?? .current
        sysTzMenuInfoItem.title = "本机当前：\(describeTz(sysTzId)) (\(localShortFormatter.string(from: now)) · \(sysTzId))"
        themeToggleItem.title = currentTheme == "day" ? "切换至星夜境 (N-03)" : "切换至白昼境 (D-01)"
        updatePermissionMenuLabels()
    }

    private func runHestiaWatchdogTick() {
        let daemonMb = physicalFootprintMB(ProcessInfo.processInfo.processIdentifier)
        var measuredBusMb: Double = 0.0
        let activeBusPid: pid_t = (busProcess?.isRunning == true) ? (busProcess?.processIdentifier ?? 0) : knownBusPid
        if activeBusPid > 0 {
            measuredBusMb = physicalFootprintMB(activeBusPid)
            if measuredBusMb > 1.0 { lastBusRssMb = measuredBusMb }
        }
        refreshStatusBarLabels()

        // Reap finished UI child reference so Process object holds zero stale handle
        if let ui = uiProcess, !ui.isRunning {
            self.uiProcess = nil
        }

        var payload: [String: Any] = ["daemonRssMb": daemonMb]
        if measuredBusMb > 1.0 {
            payload["busFootprintMb"] = measuredBusMb
        }
        if knownMihomoPid > 0 {
            let mMb = physicalFootprintMB(knownMihomoPid)
            if mMb > 0.5 {
                lastMihomoRssMb = mMb
                payload["mihomoFootprintMb"] = mMb
            }
        }

        var req = URLRequest(url: busBaseURL.appendingPathComponent("api/hestia/heartbeat"))
        req.httpMethod = "POST"
        req.setValue("application/json", forHTTPHeaderField: "Content-Type")
        req.timeoutInterval = 2.0
        req.httpBody = try? JSONSerialization.data(withJSONObject: payload)

        URLSession.shared.dataTask(with: req) { [weak self] data, resp, _ in
            guard let self = self else { return }
            if let http = resp as? HTTPURLResponse, http.statusCode == 200,
               let data = data,
               let json = try? JSONSerialization.jsonObject(with: data) as? [String: Any] {
                DispatchQueue.main.async {
                    if let bPid = json["busPid"] as? Int32, bPid > 0 {
                        self.knownBusPid = bPid
                    }
                    if let bRss = json["busRssMb"] as? Double {
                        self.lastBusRssMb = bRss
                    }
                    if let t = json["theme"] as? String {
                        self.currentTheme = t
                    }
                    if let h = json["hermes"] as? [String: Any] {
                        self.knownMihomoPid = pid_t((h["mihomoPid"] as? Int32) ?? 0)
                        if let mr = h["mainRegion"] as? String { self.hermesMainRegion = mr }
                        self.hermesSysProxyActive = (h["sysProxyActive"] as? Bool) ?? false
                        self.hermesTenPass = (h["tenDimPass"] as? Int) ?? 10
                        self.hermesConflictPort = (h["conflictPort"] as? Int) ?? 0
                    }
                    self.refreshStatusBarLabels()
                }
            } else {
                // Bus unreachable — respawn cleanly if daemon owns it
                DispatchQueue.main.async {
                    if self.busProcess == nil || self.busProcess?.isRunning == false {
                        self.spawnOlympusBus(thenOpenUI: false)
                    }
                }
            }
        }.resume()
    }

    private func postBusJSON(_ path: String, body: [String: Any], completion: (() -> Void)? = nil) {
        guard let url = URL(string: "http://127.0.0.1:\(busPort)\(path)") else { return }
        var req = URLRequest(url: url)
        req.httpMethod = "POST"
        req.setValue("application/json", forHTTPHeaderField: "Content-Type")
        req.timeoutInterval = 4.0
        req.httpBody = try? JSONSerialization.data(withJSONObject: body)
        URLSession.shared.dataTask(with: req) { _, _, _ in
            DispatchQueue.main.async { completion?() }
        }.resume()
    }

    @objc private func openRotunda() { openOrNavigateUI(target: "rotunda") }
    @objc private func replayAwakening() { openOrNavigateUI(target: "awakening") }
    @objc private func openZeus() { openOrNavigateUI(target: "zeus") }
    @objc private func openHermes() { openOrNavigateUI(target: "hermes") }
    @objc private func openMuse() { openOrNavigateUI(target: "muse") }
    @objc private func openArtemis() { openOrNavigateUI(target: "artemis") }

    private func confirmHighRiskMenuAction(title: String, message: String, confirmTitle: String, onConfirm: () -> Void) {
        NSApp.activate(ignoringOtherApps: true)
        let alert = NSAlert()
        alert.alertStyle = .critical
        alert.messageText = title
        alert.informativeText = message
        alert.addButton(withTitle: "取消 · 保持现状")
        let confirmBtn = alert.addButton(withTitle: confirmTitle)
        if #available(macOS 11.0, *) {
            confirmBtn.hasDestructiveAction = true
        }
        let resp = alert.runModal()
        if resp == .alertSecondButtonReturn {
            onConfirm()
        }
    }

    @objc private func teleportUS() {
        confirmHighRiskMenuAction(
            title: "封号风控确认 · 全量移居美国 (US)？",
            message: "此操作将切换主力 AI 出口至美国住宅家宽、改写 macOS 系统时区与语言，并强制断开当前活跃代理连接。\n\n若 Claude / ChatGPT 等客户端正在保持其他国家的活跃会话，跨国瞬移极易触发风控封号！请确认无活跃敏感会话后再执行。",
            confirmTitle: "已知晓风控风险 · 确认移居美国"
        ) {
            triggerHermesTeleport(["region": "us"])
        }
    }

    @objc private func teleportTW() {
        confirmHighRiskMenuAction(
            title: "封号风控确认 · 跨国移居台湾 (TW)？",
            message: "此操作将把主力 AI 出口跨国切往台湾家宽、改写 macOS 时区至 Asia/Taipei，并断开既有连接。\n\n若账号刚在美国或其他驻地在线，瞬间跨国跳变（Impossible Travel）极易触发异地封号！请先退出活跃 AI 客户端。",
            confirmTitle: "已知晓跨国风控 · 确认移居台湾"
        ) {
            triggerHermesTeleport(["region": "tw"])
        }
    }

    @objc private func teleportJP() {
        confirmHighRiskMenuAction(
            title: "封号风控确认 · 跨国移居日本 (JP)？",
            message: "此操作将把主力 AI 出口跨国切往日本节点、改写 macOS 时区至 Asia/Tokyo，并断开既有连接。\n\n若账号刚在其他驻地在线，瞬间跨国跳变（Impossible Travel）极易触发异地封号！请先退出活跃 AI 客户端。",
            confirmTitle: "已知晓跨国风控 · 确认移居日本"
        ) {
            triggerHermesTeleport(["region": "jp"])
        }
    }

    @objc private func restoreHomeCN() {
        confirmHighRiskMenuAction(
            title: "严重封号风险拦截 · 确认「一键回国还原」？",
            message: "本机系统时区将立即跳回东八区（Asia/Shanghai · UTC+8）并恢复中文系统语言，而 :17897 代理出口仍挂载海外节点。\n\n若 Claude / ChatGPT 仍保持在线，将立刻暴露「海外住宅 IP + 中国大陆东八区时区」严重特征分裂，极易直接封号！请务必先彻底退出海外 AI 客户端。",
            confirmTitle: "已退出敏感会话 · 确认回国还原"
        ) {
            triggerHermesTeleport(["action": "restore_home"])
        }
    }

    private func triggerHermesTeleport(_ body: [String: Any]) {
        guard let url = URL(string: "http://127.0.0.1:\(busPort)/api/hermes/teleport") else { return }
        var req = URLRequest(url: url)
        req.httpMethod = "POST"
        req.setValue("application/json", forHTTPHeaderField: "Content-Type")
        req.timeoutInterval = 65.0
        req.httpBody = try? JSONSerialization.data(withJSONObject: body)
        URLSession.shared.dataTask(with: req) { [weak self] _, _, _ in
            DispatchQueue.main.async {
                self?.runHestiaWatchdogTick()
            }
        }.resume()
    }

    @objc private func launchHermesCapsule() {
        postBusJSON("/api/hermes/open-capsule", body: ["region": hermesMainRegion])
    }

    @objc private func toggleHermesSysProxy() {
        let nextOn = !hermesSysProxyActive
        confirmHighRiskMenuAction(
            title: nextOn ? "全局网路接管确认 · 开启 :17897 系统全局代理？" : "全局网路接管确认 · 关闭 :17897 系统全局代理？",
            message: nextOn
                ? "开启后 macOS 全局浏览器与跟随系统代理的应用将全部改走 HERMES :17897 出口；若主浏览器正在访问海外敏感站点，中途切出口可能触发异地风控。"
                : "关闭后 macOS 全局系统代理将撤销，主浏览器流量将切回直连或原外部代理。",
            confirmTitle: nextOn ? "确认开启系统全局代理" : "确认关闭系统全局代理"
        ) {
            postBusJSON("/api/hermes/update", body: ["connected": nextOn]) { [weak self] in
                self?.runHestiaWatchdogTick()
            }
        }
    }

    @objc private func toggleRealmTheme() {
        let next = currentTheme == "day" ? "night" : "day"
        currentTheme = next
        refreshStatusBarLabels()
        postBusJSON("/api/olympus/state", body: ["theme": next])
    }

    @objc private func triggerManualGc() {
        postBusJSON("/api/hestia/gc", body: [:]) { [weak self] in
            self?.runHestiaWatchdogTick()
        }
    }

    // ========================================================================
    // macOS 系统权限巡检、开机静默自启与官方 TCC 授权触发中心
    // ========================================================================
    private var launchAgentPlistPath: String {
        return (NSHomeDirectory() as NSString).appendingPathComponent("Library/LaunchAgents/\(appBundleId).plist")
    }

    private func isLoginLaunchAgentInstalled() -> Bool {
        return FileManager.default.fileExists(atPath: launchAgentPlistPath)
    }

    private func checkFullDiskAccessSilent() -> Bool {
        let fm = FileManager.default
        let home = NSHomeDirectory()
        let probes = [
            (home as NSString).appendingPathComponent("Library/Safari"),
            (home as NSString).appendingPathComponent("Library/Messages"),
            "/Library/Application Support/com.apple.TCC"
        ]
        for p in probes {
            if (try? fm.contentsOfDirectory(atPath: p)) != nil {
                return true
            }
        }
        return false
    }

    private func checkAutomationSilent() -> Bool {
        let sysDesc = NSAppleEventDescriptor(bundleIdentifier: "com.apple.systemevents")
        let st = AEDeterminePermissionToAutomateTarget(sysDesc.aeDesc, AEEventClass(kCoreEventClass), AEEventID(kAEGetData), false)
        if st == noErr { return true }
        let finderDesc = NSAppleEventDescriptor(bundleIdentifier: "com.apple.finder")
        let fst = AEDeterminePermissionToAutomateTarget(finderDesc.aeDesc, AEEventClass(kCoreEventClass), AEEventID(kAEGetData), false)
        return fst == noErr
    }

    private func refreshPermissionStatesAsync(completion: (() -> Void)? = nil) {
        let fda = checkFullDiskAccessSilent()
        let home = NSHomeDirectory()
        let docsOk = fda || FileManager.default.isReadableFile(atPath: (home as NSString).appendingPathComponent("Documents"))

        // Note: AEDeterminePermissionToAutomateTarget returns -1744 (errAEWouldBlock) on main thread;
        // verify once asynchronously via read-only AppleScript when not yet confirmed so we never clobber a valid grant.
        if !self.permAutoGranted {
            DispatchQueue.global(qos: .utility).async { [weak self] in
                var err1: NSDictionary?
                _ = NSAppleScript(source: "tell application \"Finder\" to get name")?.executeAndReturnError(&err1)
                var err2: NSDictionary?
                _ = NSAppleScript(source: "tell application \"System Events\" to get name")?.executeAndReturnError(&err2)
                if err1 == nil && err2 == nil {
                    DispatchQueue.main.async {
                        self?.permAutoGranted = true
                        self?.updatePermissionMenuLabels()
                    }
                }
            }
        }

        if Bundle.main.bundleIdentifier != nil {
            UNUserNotificationCenter.current().getNotificationSettings { [weak self] settings in
                let notifOk = (settings.authorizationStatus == .authorized || settings.authorizationStatus == .provisional)
                DispatchQueue.main.async {
                    guard let self = self else { return }
                    self.permFdaGranted = fda
                    self.permFoldersGranted = self.permFoldersGranted || docsOk
                    self.permNotifGranted = notifOk
                    self.updatePermissionMenuLabels()
                    completion?()
                }
            }
        } else {
            self.permFdaGranted = fda
            self.permFoldersGranted = docsOk
            self.updatePermissionMenuLabels()
            completion?()
        }
    }

    private func updatePermissionMenuLabels() {
        guard permRootMenuItem != nil else { return }
        let axOk = AXIsProcessTrusted()
        let screenOk = CGPreflightScreenCaptureAccess()
        let loginOk = isLoginLaunchAgentInstalled()
        let foldersOk = permFdaGranted || permFoldersGranted

        let passCount = [axOk, screenOk, permAutoGranted, foldersOk, permNotifGranted, loginOk].filter { $0 }.count
        permRootMenuItem.title = "HESTIA · 系统权限与开机自启 (\(passCount)/6 已就绪)"

        permAxMenuItem.state = axOk ? .on : .off
        permAxMenuItem.title = axOk ? "辅助功能控机 (I · ZEUS) — 已授权" : "辅助功能控机 (I · ZEUS) — 待开启 · 点击授权"

        permScreenMenuItem.state = screenOk ? .on : .off
        permScreenMenuItem.title = screenOk ? "屏幕视觉感知 (I · ZEUS) — 已授权" : "屏幕视觉感知 (I · ZEUS) — 待开启 · 点击授权"

        permAutoMenuItem.state = permAutoGranted ? .on : .off
        permAutoMenuItem.title = permAutoGranted ? "自动化控制 (HERMES / ZEUS) — 已授权" : "自动化控制 (HERMES / ZEUS) — 待开启 · 点击授权"

        permFoldersMenuItem.state = foldersOk ? .on : .off
        permFoldersMenuItem.title = foldersOk ? "受保护目录读写 (文稿 / 下载 / 桌面) — 已就绪" : "受保护目录读写 (文稿 / 下载 / 桌面) — 点击触发授权"

        permNotifMenuItem.state = permNotifGranted ? .on : .off
        permNotifMenuItem.title = permNotifGranted ? "系统通知推送 (ZEUS / ARTEMIS) — 已授权" : "系统通知推送 (ZEUS / ARTEMIS) — 待开启 · 点击授权"

        permLoginMenuItem.state = loginOk ? .on : .off
        permLoginMenuItem.title = loginOk ? "开机静默自启守护 (LaunchAgent) — 已启用" : "开机静默自启守护 (LaunchAgent) — 点击启用"

        permFdaMenuItem.state = permFdaGranted ? .on : .off
        permFdaMenuItem.title = permFdaGranted ? "完全磁盘访问权限 (全盘直读) — 已授权" : "完全磁盘访问权限 (可选一劳永逸 · 点击打开设置)"

        let snap: [String: Any] = [
            "bundleId": Bundle.main.bundleIdentifier ?? "unknown",
            "passCount": passCount,
            "accessibility": axOk,
            "screenRecording": screenOk,
            "automation": permAutoGranted,
            "protectedFolders": foldersOk,
            "notifications": permNotifGranted,
            "loginLaunchAgent": loginOk,
            "fullDiskAccess": permFdaGranted,
            "updatedAt": ISO8601DateFormatter().string(from: Date())
        ]
        if let jsonData = try? JSONSerialization.data(withJSONObject: snap, options: [.prettyPrinted]) {
            let statusPath = "\(projectRoot)/data/permissions-status.json"
            try? jsonData.write(to: URL(fileURLWithPath: statusPath), options: .atomic)
        }
        updatePermissionGuidePanelUI(
            axOk: axOk,
            screenOk: screenOk,
            autoOk: permAutoGranted,
            foldersOk: foldersOk,
            notifOk: permNotifGranted,
            fdaOk: permFdaGranted,
            loginOk: loginOk,
            passCount: passCount
        )
    }

    private func openSystemSettingsPane(_ urlString: String) {
        if let url = URL(string: urlString) {
            NSWorkspace.shared.open(url)
        }
    }

    @objc private func promptOrOpenAccessibility() {
        if !AXIsProcessTrusted() {
            let opts = [kAXTrustedCheckOptionPrompt.takeUnretainedValue() as String: true] as CFDictionary
            _ = AXIsProcessTrustedWithOptions(opts)
        }
        openSystemSettingsPane("x-apple.systempreferences:com.apple.preference.security?Privacy_Accessibility")
        DispatchQueue.main.asyncAfter(deadline: .now() + 1.5) { [weak self] in
            self?.refreshPermissionStatesAsync()
        }
    }

    @objc private func promptOrOpenScreenRecording() {
        if !CGPreflightScreenCaptureAccess() {
            _ = CGRequestScreenCaptureAccess()
        }
        openSystemSettingsPane("x-apple.systempreferences:com.apple.preference.security?Privacy_ScreenCapture")
        DispatchQueue.main.asyncAfter(deadline: .now() + 1.5) { [weak self] in
            self?.refreshPermissionStatesAsync()
        }
    }

    @objc private func promptOrOpenAutomation() {
        DispatchQueue.global(qos: .userInitiated).async { [weak self] in
            var err1: NSDictionary?
            _ = NSAppleScript(source: "tell application \"System Events\" to get name")?.executeAndReturnError(&err1)
            var err2: NSDictionary?
            _ = NSAppleScript(source: "tell application \"Finder\" to get name")?.executeAndReturnError(&err2)
            let ok = (err1 == nil && err2 == nil)
            DispatchQueue.main.async {
                guard let self = self else { return }
                self.permAutoGranted = ok || self.checkAutomationSilent()
                self.updatePermissionMenuLabels()
                if !self.permAutoGranted {
                    self.openSystemSettingsPane("x-apple.systempreferences:com.apple.preference.security?Privacy_Automation")
                }
            }
        }
    }

    @objc private func promptProtectedFolders() {
        DispatchQueue.global(qos: .userInitiated).async { [weak self] in
            let fm = FileManager.default
            let home = NSHomeDirectory()
            var allRead = true
            for sub in ["Documents", "Downloads", "Desktop"] {
                let p = (home as NSString).appendingPathComponent(sub)
                if (try? fm.contentsOfDirectory(atPath: p)) == nil {
                    allRead = false
                }
            }
            DispatchQueue.main.async {
                guard let self = self else { return }
                self.permFoldersGranted = allRead
                self.updatePermissionMenuLabels()
                if !allRead {
                    self.openSystemSettingsPane("x-apple.systempreferences:com.apple.preference.security?Privacy_FilesAndFolders")
                }
            }
        }
    }

    @objc private func promptOrOpenNotifications() {
        guard Bundle.main.bundleIdentifier != nil else { return }
        UNUserNotificationCenter.current().getNotificationSettings { [weak self] settings in
            if settings.authorizationStatus == .notDetermined {
                UNUserNotificationCenter.current().requestAuthorization(options: [.alert, .sound, .badge]) { granted, _ in
                    DispatchQueue.main.async {
                        self?.permNotifGranted = granted
                        self?.updatePermissionMenuLabels()
                        if !granted {
                            self?.openSystemSettingsPane("x-apple.systempreferences:com.apple.Notifications-Settings.extension")
                        }
                    }
                }
            } else {
                DispatchQueue.main.async {
                    let ok = (settings.authorizationStatus == .authorized || settings.authorizationStatus == .provisional)
                    self?.permNotifGranted = ok
                    self?.updatePermissionMenuLabels()
                    if !ok {
                        self?.openSystemSettingsPane("x-apple.systempreferences:com.apple.Notifications-Settings.extension")
                    }
                }
            }
        }
    }

    private func installLoginLaunchAgentSilent() {
        let dir = (NSHomeDirectory() as NSString).appendingPathComponent("Library/LaunchAgents")
        try? FileManager.default.createDirectory(atPath: dir, withIntermediateDirectories: true)
        let plist = """
        <?xml version="1.0" encoding="UTF-8"?>
        <!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
        <plist version="1.0">
        <dict>
          <key>Label</key>
          <string>\(appBundleId)</string>
          <key>ProgramArguments</key>
          <array>
            <string>\(Bundle.main.executablePath ?? "/Applications/Olympus.app/Contents/MacOS/Olympus")</string>
            <string>--background</string>
          </array>
          <key>RunAtLoad</key>
          <true/>
          <key>KeepAlive</key>
          <false/>
          <key>ProcessType</key>
          <string>Interactive</string>
        </dict>
        </plist>
        """
        try? plist.write(toFile: launchAgentPlistPath, atomically: true, encoding: .utf8)
        updatePermissionMenuLabels()
    }

    @objc private func toggleLoginLaunchAgent() {
        if isLoginLaunchAgentInstalled() {
            try? FileManager.default.removeItem(atPath: launchAgentPlistPath)
            updatePermissionMenuLabels()
        } else {
            installLoginLaunchAgentSilent()
        }
    }

    @objc private func openFullDiskAccessSettings() {
        openSystemSettingsPane("x-apple.systempreferences:com.apple.preference.security?Privacy_AllFiles")
    }

    @objc private func revealOlympusAppInFinder() {
        NSWorkspace.shared.activateFileViewerSelecting([Bundle.main.bundleURL])
    }

    @objc private func openFullDiskAndRevealApp() {
        openSystemSettingsPane("x-apple.systempreferences:com.apple.preference.security?Privacy_AllFiles")
        DispatchQueue.main.asyncAfter(deadline: .now() + 0.4) {
            NSWorkspace.shared.activateFileViewerSelecting([Bundle.main.bundleURL])
        }
    }

    @objc private func showPermissionGuideAndTriggerMissing() {
        ensurePermissionGuidePanel()
        permGuidePanel?.makeKeyAndOrderFront(nil)
        NSApp.activate(ignoringOtherApps: true)
        requestAllSystemPermissions()
    }

    private func ensurePermissionGuidePanel() {
        if permGuidePanel != nil {
            startPermissionGuideTimer()
            return
        }

        let panelRect = NSRect(x: 0, y: 0, width: 540, height: 446)
        let panel = NSPanel(
            contentRect: panelRect,
            styleMask: [.titled, .closable, .nonactivatingPanel],
            backing: .buffered,
            defer: false
        )
        panel.title = "OLYMPUS · 万神总殿 — 系统权限实时核验与一键开启"
        panel.level = .floating
        panel.isFloatingPanel = true
        panel.hidesOnDeactivate = false
        panel.isReleasedWhenClosed = false
        if let vis = NSScreen.main?.visibleFrame {
            // Place cleanly on the right half so System Settings on the left never covers it
            let px = min(vis.maxX - 560, max(vis.minX + 40, vis.maxX - 568))
            let py = round(vis.midY - 223)
            panel.setFrameOrigin(NSPoint(x: px, y: py))
        } else {
            panel.center()
        }

        let content = NSView(frame: panelRect)
        panel.contentView = content

        let header = NSTextField(labelWithString: "OLYMPUS · 系统权限核验中心（每秒自动刷新状态）")
        header.font = NSFont.boldSystemFont(ofSize: 15)
        header.frame = NSRect(x: 22, y: 404, width: 496, height: 22)
        content.addSubview(header)

        let tip = NSTextField(wrappingLabelWithString: "点击右侧按钮可直接跳到对应系统设置页。注：若某项在系统设置中看似已开但此处仍显示“待开启”，请将该开关【先关再重开一次】即可绑定最新签名。")
        tip.font = NSFont.systemFont(ofSize: 11.5)
        tip.textColor = .secondaryLabelColor
        tip.frame = NSRect(x: 22, y: 364, width: 496, height: 34)
        content.addSubview(tip)

        let rows: [(key: String, title: String, action: Selector)] = [
            ("ax", "1. 辅助功能控机 (I · ZEUS 本机统帅)", #selector(promptOrOpenAccessibility)),
            ("screen", "2. 屏幕与音频录制 (I · ZEUS 查屏诊断)", #selector(promptOrOpenScreenRecording)),
            ("notif", "3. 系统通知推送 (ZEUS 心跳 / ARTEMIS)", #selector(promptOrOpenNotifications)),
            ("auto", "4. 自动化控制 (System Events & 访达)", #selector(promptOrOpenAutomation)),
            ("folders", "5. 受保护目录读写 (文稿 / 下载 / 桌面)", #selector(promptProtectedFolders)),
            ("fda", "6. 完全磁盘访问 (推荐：拖入 Olympus.app)", #selector(openFullDiskAndRevealApp)),
            ("login", "7. 开机静默自启守护 (HESTIA 常驻)", #selector(toggleLoginLaunchAgent))
        ]

        var curY: CGFloat = 322
        for r in rows {
            let nameLbl = NSTextField(labelWithString: r.title)
            nameLbl.font = NSFont.systemFont(ofSize: 13, weight: .medium)
            nameLbl.frame = NSRect(x: 22, y: curY + 3, width: 268, height: 20)
            content.addSubview(nameLbl)

            let stateLbl = NSTextField(labelWithString: "检测中…")
            stateLbl.font = NSFont.monospacedDigitSystemFont(ofSize: 12.5, weight: .semibold)
            stateLbl.frame = NSRect(x: 294, y: curY + 3, width: 92, height: 20)
            content.addSubview(stateLbl)
            permRowLabels[r.key] = stateLbl

            let btn = NSButton(title: "去开启 →", target: self, action: r.action)
            btn.bezelStyle = .rounded
            btn.font = NSFont.systemFont(ofSize: 12)
            btn.frame = NSRect(x: 390, y: curY - 1, width: 130, height: 28)
            content.addSubview(btn)
            permRowButtons[r.key] = btn

            curY -= 40
        }

        let summary = NSTextField(labelWithString: "状态汇总：正在实时同步 macOS TCC 权限库…")
        summary.font = NSFont.systemFont(ofSize: 12.5, weight: .medium)
        summary.frame = NSRect(x: 22, y: 16, width: 350, height: 20)
        content.addSubview(summary)
        self.permSummaryField = summary

        let retriggerBtn = NSButton(title: "全部重弹一次", target: self, action: #selector(requestAllSystemPermissions))
        retriggerBtn.bezelStyle = .rounded
        retriggerBtn.frame = NSRect(x: 390, y: 12, width: 130, height: 28)
        content.addSubview(retriggerBtn)

        self.permGuidePanel = panel
        startPermissionGuideTimer()
        refreshPermissionStatesAsync()
    }

    private func startPermissionGuideTimer() {
        permGuidePollTimer?.invalidate()
        let t = Timer.scheduledTimer(withTimeInterval: 1.2, repeats: true) { [weak self] timer in
            guard let self = self else { timer.invalidate(); return }
            if self.permGuidePanel?.isVisible != true {
                timer.invalidate()
                self.permGuidePollTimer = nil
                return
            }
            self.refreshPermissionStatesAsync()
        }
        t.tolerance = 0.2
        RunLoop.main.add(t, forMode: .common)
        self.permGuidePollTimer = t
    }

    private func updatePermissionGuidePanelUI(
        axOk: Bool,
        screenOk: Bool,
        autoOk: Bool,
        foldersOk: Bool,
        notifOk: Bool,
        fdaOk: Bool,
        loginOk: Bool,
        passCount: Int
    ) {
        guard permGuidePanel != nil else { return }
        let states: [(String, Bool, String, String)] = [
            ("ax", axOk, "✅ 已开启", "打开辅助功能"),
            ("screen", screenOk, "✅ 已开启", "打开屏幕录制"),
            ("notif", notifOk, "✅ 已开启", "打开通知设置"),
            ("auto", autoOk, "✅ 已开启", "重新触发授权"),
            ("folders", foldersOk, "✅ 已开启", "检测目录授权"),
            ("fda", fdaOk, "✅ 已开启", "打开并定位App"),
            ("login", loginOk, "✅ 已启用", "一键启用自启")
        ]
        for (k, ok, okText, btnPrompt) in states {
            if let lbl = permRowLabels[k] {
                lbl.stringValue = ok ? okText : "⚠️ 待开启"
                lbl.textColor = ok ? NSColor.systemGreen : NSColor.systemOrange
            }
            if let btn = permRowButtons[k] {
                btn.title = ok ? (k == "login" ? "已启用 (可关)" : "查看设置页") : btnPrompt
            }
        }
        permSummaryField?.stringValue = passCount >= 6
            ? "✅ 核心 6/6 项系统权限已全部就绪，可直接关闭本窗口！"
            : "当前核心进度：\(passCount)/6 已就绪（开启后此处 1 秒内自动变绿）"
    }

    @objc private func requestAllSystemPermissions() {
        NSApp.activate(ignoringOtherApps: true)

        // 1. Install silent login LaunchAgent so Hestia + OlympusBus survive Mac reboots
        if !isLoginLaunchAgentInstalled() {
            installLoginLaunchAgentSilent()
        }

        // 2. Request macOS Notifications authorization
        if Bundle.main.bundleIdentifier != nil {
            UNUserNotificationCenter.current().requestAuthorization(options: [.alert, .sound, .badge]) { [weak self] granted, _ in
                DispatchQueue.main.async {
                    self?.permNotifGranted = granted
                    self?.updatePermissionMenuLabels()
                }
            }
        }

        // 3. Trigger read-only probe of Documents / Downloads / Desktop + Automation (System Events & Finder)
        DispatchQueue.global(qos: .userInitiated).async { [weak self] in
            let fm = FileManager.default
            let home = NSHomeDirectory()
            var foldersOk = true
            for sub in ["Documents", "Downloads", "Desktop"] {
                let p = (home as NSString).appendingPathComponent(sub)
                if (try? fm.contentsOfDirectory(atPath: p)) == nil {
                    foldersOk = false
                }
            }

            var err1: NSDictionary?
            _ = NSAppleScript(source: "tell application \"System Events\" to get name")?.executeAndReturnError(&err1)
            var err2: NSDictionary?
            _ = NSAppleScript(source: "tell application \"Finder\" to get name")?.executeAndReturnError(&err2)
            let autoOk = (err1 == nil && err2 == nil)

            DispatchQueue.main.async {
                guard let self = self else { return }
                self.permFoldersGranted = foldersOk
                self.permAutoGranted = autoOk || self.checkAutomationSilent()
                self.permFdaGranted = self.checkFullDiskAccessSilent()
                self.updatePermissionMenuLabels()
            }
        }

        // 4. Trigger Accessibility & Screen Recording system registrations if not yet trusted
        let axBefore = AXIsProcessTrusted()
        if !axBefore {
            let opts = [kAXTrustedCheckOptionPrompt.takeUnretainedValue() as String: true] as CFDictionary
            _ = AXIsProcessTrustedWithOptions(opts)
        }

        let screenBefore = CGPreflightScreenCaptureAccess()
        if !screenBefore {
            DispatchQueue.main.asyncAfter(deadline: .now() + 0.6) {
                _ = CGRequestScreenCaptureAccess()
            }
        }

        // 5. Refresh status after prompts register in TCC and open the first missing System Settings pane automatically
        DispatchQueue.main.asyncAfter(deadline: .now() + 1.1) { [weak self] in
            self?.refreshPermissionStatesAsync {
                guard let self = self else { return }
                if !AXIsProcessTrusted() {
                    self.openSystemSettingsPane("x-apple.systempreferences:com.apple.preference.security?Privacy_Accessibility")
                } else if !CGPreflightScreenCaptureAccess() {
                    self.openSystemSettingsPane("x-apple.systempreferences:com.apple.preference.security?Privacy_ScreenCapture")
                } else if !self.permNotifGranted {
                    self.openSystemSettingsPane("x-apple.systempreferences:com.apple.Notifications-Settings.extension")
                }
            }
        }
    }

    private func openOrNavigateUI(target: String?) {
        if let ui = uiProcess, ui.isRunning {
            if let t = target {
                postBusJSON("/api/olympus/navigate", body: ["target": t])
            }
            if let running = NSRunningApplication(processIdentifier: ui.processIdentifier) {
                running.activate(options: [.activateAllWindows])
            }
            return
        }

        let uiBin = Bundle.main.bundleURL.appendingPathComponent("Contents/MacOS/OlympusUI")
        guard FileManager.default.isExecutableFile(atPath: uiBin.path) else { return }

        let proc = Process()
        proc.executableURL = uiBin
        var args = [String(ProcessInfo.processInfo.processIdentifier)]
        if let t = target, !t.isEmpty {
            args.append(t)
        }
        proc.arguments = args
        proc.terminationHandler = { [weak self] _ in
            DispatchQueue.main.async {
                self?.uiProcess = nil
                self?.refreshStatusBarLabels()
            }
        }
        try? proc.run()
        self.uiProcess = proc
        refreshStatusBarLabels()
    }

    private func ensureBusAndMaybeOpenUI(attempt: Int, shouldOpenUI: Bool) {
        var req = URLRequest(url: busBaseURL.appendingPathComponent("api/olympus/bootstrap"))
        req.timeoutInterval = 0.7
        URLSession.shared.dataTask(with: req) { [weak self] data, resp, _ in
            guard let self = self else { return }
            if let http = resp as? HTTPURLResponse, http.statusCode == 200 {
                if let data = data,
                   let json = try? JSONSerialization.jsonObject(with: data) as? [String: Any],
                   let hestia = json["hestia"] as? [String: Any],
                   let bRss = hestia["busRssMb"] as? Double {
                    DispatchQueue.main.async {
                        if let bPid = hestia["busPid"] as? Int32, bPid > 0 {
                            self.knownBusPid = bPid
                        }
                        self.lastBusRssMb = bRss
                        if let t = json["theme"] as? String { self.currentTheme = t }
                        self.refreshStatusBarLabels()
                    }
                }
                DispatchQueue.main.async {
                    let target = self.pendingDeepTarget
                    self.pendingDeepTarget = nil
                    if shouldOpenUI {
                        self.openOrNavigateUI(target: target)
                    }
                    DispatchQueue.main.asyncAfter(deadline: .now() + 0.4) { [weak self] in
                        self?.runHestiaWatchdogTick()
                    }
                }
            } else if attempt == 0 {
                DispatchQueue.main.async {
                    self.spawnOlympusBus(thenOpenUI: shouldOpenUI)
                }
            } else if attempt < 20 {
                DispatchQueue.main.asyncAfter(deadline: .now() + 0.2) {
                    self.ensureBusAndMaybeOpenUI(attempt: attempt + 1, shouldOpenUI: shouldOpenUI)
                }
            }
        }.resume()
    }

    private func spawnOlympusBus(thenOpenUI: Bool) {
        let proc = Process()
        proc.executableURL = URL(fileURLWithPath: nodeBinary)
        let nodeArgs = [
            "--no-warnings",
            "--expose-gc",
            "--max-semi-space-size=2",
            "--max-old-space-size=48",
            "\(projectRoot)/src/bus.mjs"
        ]
        proc.arguments = (nodeBinary == "/usr/bin/env") ? (["node"] + nodeArgs) : nodeArgs
        proc.currentDirectoryURL = URL(fileURLWithPath: projectRoot)
        try? proc.run()
        self.busProcess = proc
        DispatchQueue.main.asyncAfter(deadline: .now() + 0.3) { [weak self] in
            self?.ensureBusAndMaybeOpenUI(attempt: 1, shouldOpenUI: thenOpenUI)
        }
    }
}

let app = NSApplication.shared
let delegate = OlympusDaemonDelegate()
app.delegate = delegate
app.run()
