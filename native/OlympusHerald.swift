import Cocoa
import UserNotifications
import Darwin

// ============================================================================
// OLYMPUS HERALD — 宙斯原生 macOS 系统右上角通知信使 (0 MB 常驻 · 免重签主守护保护 CDHash)
// 支持：
//  1. 关窗后台状态下像微信一样在 Mac 屏幕右上角弹出带奥林匹斯金图标的原生系统通知横幅 + 声音
//  2. 点击通知横幅自动调用 olympus://zeus 唤起内殿并路由至目标分屏
//  3. 高危神盾裁决通知支持直接在右上角通知卡片点「准奏放行」或「驳回」同步回传 OlympusBus
// ============================================================================

final class HeraldDelegate: NSObject, NSApplicationDelegate, UNUserNotificationCenterDelegate {
    private var cliMode: String = "status"
    private var payloadJson: String = "{}"
    private var handledAction: Bool = false

    override init() {
        super.init()
        let args = CommandLine.arguments
        if let idx = args.firstIndex(of: "--send"), idx + 1 < args.count {
            cliMode = "send"
            payloadJson = args[idx + 1]
        } else if args.contains("--check") {
            cliMode = "check"
        } else if args.contains("--request-auth") {
            cliMode = "request"
        } else {
            cliMode = "callback"
        }
    }

    func applicationDidFinishLaunching(_ notification: Notification) {
        NSApp.setActivationPolicy(.accessory)
        let center = UNUserNotificationCenter.current()
        center.delegate = self
        registerCategories(center)

        switch cliMode {
        case "check":
            center.getNotificationSettings { settings in
                let statusStr = Self.describeStatus(settings.authorizationStatus)
                let out: [String: Any] = [
                    "ok": true,
                    "status": statusStr,
                    "authorized": settings.authorizationStatus == .authorized || settings.authorizationStatus == .provisional
                ]
                Self.printJsonAndExit(out)
            }
        case "request":
            center.requestAuthorization(options: [.alert, .sound, .badge]) { granted, err in
                let out: [String: Any] = [
                    "ok": err == nil,
                    "granted": granted,
                    "error": err?.localizedDescription ?? ""
                ]
                Self.printJsonAndExit(out)
            }
        case "send":
            sendBanner(center: center, rawJson: payloadJson)
        default:
            // Launched by macOS userNotificationCenter when user clicks a banner or action button!
            DispatchQueue.main.asyncAfter(deadline: .now() + 2.5) {
                if !self.handledAction {
                    Darwin.exit(0)
                }
            }
        }
    }

    private func registerCategories(_ center: UNUserNotificationCenter) {
        let approveAct = UNNotificationAction(
            identifier: "ZEUS_APPROVE",
            title: "准奏放行 · Approve",
            options: [.authenticationRequired]
        )
        let dismissAct = UNNotificationAction(
            identifier: "ZEUS_DISMISS",
            title: "驳回 · Dismiss",
            options: [.destructive]
        )
        let openAct = UNNotificationAction(
            identifier: "ZEUS_OPEN",
            title: "进入宙斯内殿",
            options: [.foreground]
        )
        let warrantCat = UNNotificationCategory(
            identifier: "ZEUS_WARRANT",
            actions: [approveAct, dismissAct],
            intentIdentifiers: [],
            options: [.customDismissAction]
        )
        let generalCat = UNNotificationCategory(
            identifier: "ZEUS_ALERT",
            actions: [openAct],
            intentIdentifiers: [],
            options: []
        )
        center.setNotificationCategories([warrantCat, generalCat])
    }

    private func sendBanner(center: UNUserNotificationCenter, rawJson: String) {
        guard let data = rawJson.data(using: .utf8),
              let dict = (try? JSONSerialization.jsonObject(with: data)) as? [String: Any] else {
            Self.printJsonAndExit(["ok": false, "error": "Invalid JSON payload"])
        }

        center.requestAuthorization(options: [.alert, .sound, .badge]) { granted, authErr in
            if !granted {
                // Fallback to AppleScript display notification so the user STILL gets an immediate top-right macOS banner even before toggling Settings
                let title = (dict["title"] as? String) ?? "I · ZEUS — 宙斯雷霆统帅"
                let subtitle = (dict["subtitle"] as? String) ?? ""
                let body = (dict["body"] as? String) ?? ""
                Self.fireAppleScriptFallback(title: title, subtitle: subtitle, body: body)
                Self.printJsonAndExit([
                    "ok": true,
                    "channel": "applescript_fallback",
                    "granted": false,
                    "note": authErr?.localizedDescription ?? "Notification permission not yet granted to Herald; used native osascript banner."
                ])
            }

            let content = UNMutableNotificationContent()
            content.title = (dict["title"] as? String) ?? "I · ZEUS — 宙斯雷霆统帅"
            if let sub = dict["subtitle"] as? String, !sub.isEmpty {
                content.subtitle = sub
            }
            content.body = (dict["body"] as? String) ?? ""
            let silent = (dict["silent"] as? Bool) ?? false
            if !silent {
                content.sound = .default
            }

            let category = (dict["category"] as? String) ?? "ZEUS_ALERT"
            content.categoryIdentifier = category
            var userInfo: [String: String] = [
                "wing": (dict["wing"] as? String) ?? "throne"
            ]
            if let wid = dict["warrantId"] as? String, !wid.isEmpty {
                userInfo["warrantId"] = wid
            }
            content.userInfo = userInfo

            let reqId = (dict["id"] as? String) ?? "zeus-\(Int(Date().timeIntervalSince1970 * 1000))"
            let req = UNNotificationRequest(identifier: reqId, content: content, trigger: nil)
            center.add(req) { err in
                if let err = err {
                    Self.fireAppleScriptFallback(title: content.title, subtitle: content.subtitle, body: content.body)
                    Self.printJsonAndExit(["ok": true, "channel": "applescript_fallback", "error": err.localizedDescription])
                } else {
                    // Wait briefly so UserNotification daemon finishes IPC handoff before exit
                    DispatchQueue.main.asyncAfter(deadline: .now() + 0.35) {
                        Self.printJsonAndExit(["ok": true, "channel": "un_user_notification", "granted": true, "id": reqId])
                    }
                }
            }
        }
    }

    // Ensure banner pops down from top-right even if app is active
    func userNotificationCenter(
        _ center: UNUserNotificationCenter,
        willPresent notification: UNNotification,
        withCompletionHandler completionHandler: @escaping (UNNotificationPresentationOptions) -> Void
    ) {
        completionHandler([.banner, .list, .sound])
    }

    func userNotificationCenter(
        _ center: UNUserNotificationCenter,
        didReceive response: UNNotificationResponse,
        withCompletionHandler completionHandler: @escaping () -> Void
    ) {
        handledAction = true
        let info = response.notification.request.content.userInfo
        let wing = (info["wing"] as? String) ?? "throne"
        let warrantId = (info["warrantId"] as? String) ?? ""
        let act = response.actionIdentifier

        if (act == "ZEUS_APPROVE" || act == "ZEUS_DISMISS"), !warrantId.isEmpty {
            let decision = act == "ZEUS_APPROVE" ? "approved" : "dismissed"
            Self.postToBus(path: "/api/zeus/warrants/decide", body: [
                "id": warrantId,
                "decision": decision,
                "decidedBy": "mac_notification"
            ]) {
                completionHandler()
                Darwin.exit(0)
            }
            return
        }

        // Default click or ZEUS_OPEN -> focus Olympus window into I · ZEUS target wing!
        Self.postToBus(path: "/api/zeus/focus-wing", body: ["wing": wing]) {
            if let u = URL(string: "olympus://zeus") {
                NSWorkspace.shared.open(u)
            }
            DispatchQueue.main.asyncAfter(deadline: .now() + 0.25) {
                completionHandler()
                Darwin.exit(0)
            }
        }
    }

    private static func readLocalApiToken() -> (token: String?, error: String?) {
        let envPath = ProcessInfo.processInfo.environment["OLYMPUS_API_TOKEN_PATH"] ?? ""
        let tokenPath = !envPath.isEmpty
            ? envPath
            : (NSHomeDirectory() as NSString).appendingPathComponent("Library/Application Support/Olympus/api.token")
        guard FileManager.default.fileExists(atPath: tokenPath) else {
            return (nil, "token_file_missing")
        }
        do {
            let raw = try String(contentsOfFile: tokenPath, encoding: .utf8)
            let trimmed = raw.trimmingCharacters(in: .whitespacesAndNewlines)
            guard trimmed.count >= 32 else {
                return (nil, "token_too_short")
            }
            return (trimmed, nil)
        } catch {
            return (nil, "token_read_failed")
        }
    }

    private static func postToBus(path: String, body: [String: Any], done: @escaping () -> Void) {
        let tokRes = readLocalApiToken()
        guard let token = tokRes.token else {
            fputs("[OlympusHerald] ERROR: local api.token unavailable (\(tokRes.error ?? "unknown")); aborted POST \(path)\n", stderr)
            fflush(stderr)
            done()
            return
        }
        let env = ProcessInfo.processInfo.environment
        let port = env["OLYMPUS_PORT"] ?? env["OLYMPUS_BUS_PORT"] ?? "17880"
        guard let url = URL(string: "http://127.0.0.1:\(port)\(path)") else {
            fputs("[OlympusHerald] ERROR: invalid bus URL for path \(path)\n", stderr)
            fflush(stderr)
            done()
            return
        }
        var req = URLRequest(url: url)
        req.httpMethod = "POST"
        req.timeoutInterval = 2.0
        req.setValue("application/json", forHTTPHeaderField: "Content-Type")
        req.setValue("1", forHTTPHeaderField: "X-Olympus-UI")
        req.setValue(token, forHTTPHeaderField: "X-Olympus-Token")
        req.httpBody = try? JSONSerialization.data(withJSONObject: body)
        URLSession.shared.dataTask(with: req) { _, resp, err in
            if let err = err {
                fputs("[OlympusHerald] ERROR: POST \(path) network error: \(err.localizedDescription)\n", stderr)
                fflush(stderr)
            } else if let http = resp as? HTTPURLResponse, http.statusCode != 200 {
                fputs("[OlympusHerald] ERROR: POST \(path) rejected with HTTP \(http.statusCode)\n", stderr)
                fflush(stderr)
            }
            done()
        }.resume()
    }

    private static func fireAppleScriptFallback(title: String, subtitle: String, body: String) {
        let esc = { (s: String) -> String in
            s.replacingOccurrences(of: "\\", with: "\\\\").replacingOccurrences(of: "\"", with: "\\\"")
        }
        var script = "display notification \"\(esc(body))\" with title \"\(esc(title))\""
        if !subtitle.isEmpty {
            script += " subtitle \"\(esc(subtitle))\""
        }
        script += " sound name \"Glass\""
        let proc = Process()
        proc.executableURL = URL(fileURLWithPath: "/usr/bin/osascript")
        proc.arguments = ["-e", script]
        try? proc.run()
        proc.waitUntilExit()
    }

    private static func describeStatus(_ s: UNAuthorizationStatus) -> String {
        switch s {
        case .authorized: return "authorized"
        case .provisional: return "provisional"
        case .ephemeral: return "ephemeral"
        case .denied: return "denied"
        case .notDetermined: return "not_determined"
        @unknown default: return "unknown"
        }
    }

    private static func printJsonAndExit(_ dict: [String: Any]) -> Never {
        if let d = try? JSONSerialization.data(withJSONObject: dict),
           let s = String(data: d, encoding: .utf8) {
            print(s)
        } else {
            print("{\"ok\":true}")
        }
        fflush(stdout)
        Darwin.exit(0)
    }
}

let app = NSApplication.shared
let delegate = HeraldDelegate()
app.delegate = delegate
app.run()
