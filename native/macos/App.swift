// claude-manager.app: a native window around the local dashboard. Built by scripts/build.native.ts (docs/native.md).
// The dashboard itself is the bundled CLI (Contents/MacOS/claude-manager): the app asks it for the address with
// `claude-manager open --start --print --json`, which reuses a running dashboard or starts one (service or detached).
import AppKit
import WebKit

/// Hash routes of the dashboard (src/control/open.links.ts).
private enum Route {
    static let preferences = "#/claude"
    static let needsYou = "#/managers/needs-you"
}

/// How often the menu-bar item refreshes the approvals count.
private let pollSeconds: TimeInterval = 30
/// Hosts the window navigates itself; any other link opens in the default browser.
private let localHosts: Set<String> = ["127.0.0.1", "localhost"]

/// `route` ("" = the address itself) on the dashboard at `base`.
private func page(_ route: String, on base: URL) -> URL {
    route.isEmpty ? base : URL(string: route, relativeTo: base)?.absoluteURL ?? base
}

final class AppDelegate: NSObject, NSApplicationDelegate, WKNavigationDelegate, WKUIDelegate {
    private var window: NSWindow!
    private var webView: WKWebView!
    private var statusItem: NSStatusItem!
    private let countItem = NSMenuItem(title: "Starting the dashboard…", action: nil, keyEquivalent: "")
    private var base: URL?
    private var timer: Timer?

    func applicationDidFinishLaunching(_ note: Notification) {
        NSApp.mainMenu = mainMenu()
        makeWindow()
        makeStatusItem()
        connect(route: "")
        timer = Timer.scheduledTimer(withTimeInterval: pollSeconds, repeats: true) { [weak self] _ in self?.refreshCount() }
    }

    func applicationShouldHandleReopen(_ sender: NSApplication, hasVisibleWindows flag: Bool) -> Bool {
        showWindow(nil)
        return true
    }

    // MARK: Window

    private func makeWindow() {
        let config = WKWebViewConfiguration()
        config.preferences.setValue(true, forKey: "developerExtrasEnabled") // Inspect Element, as in a browser
        webView = WKWebView(frame: .zero, configuration: config)
        webView.navigationDelegate = self
        webView.uiDelegate = self
        webView.allowsBackForwardNavigationGestures = true
        window = NSWindow(contentRect: NSRect(x: 0, y: 0, width: 1280, height: 820),
                          styleMask: [.titled, .closable, .miniaturizable, .resizable], backing: .buffered, defer: false)
        window.title = "claude-manager"
        window.contentView = webView
        window.isReleasedWhenClosed = false
        window.center()
        window.setFrameAutosaveName("MainWindow") // size and position kept across launches
        window.makeKeyAndOrderFront(nil)
        NSApp.activate(ignoringOtherApps: true)
    }

    @objc func showWindow(_ sender: Any?) {
        window.makeKeyAndOrderFront(nil)
        NSApp.activate(ignoringOtherApps: true)
    }

    private func showError(_ text: String) {
        let html = "<html><body style=\"font:14px -apple-system;padding:2em;color-scheme:light dark\"><h2>claude-manager</h2><pre style=\"white-space:pre-wrap\">\(text.replacingOccurrences(of: "<", with: "&lt;"))</pre><p>Use View &gt; Reload (⌘R) to try again.</p></body></html>"
        webView.loadHTMLString(html, baseURL: nil)
    }

    // MARK: Dashboard

    /// Asks the CLI for the dashboard address (starting it when needed), then loads `route` there.
    private func connect(route: String) {
        countItem.title = "Starting the dashboard…"
        DispatchQueue.global(qos: .userInitiated).async {
            let result = Result { try Self.dashboardURL() }
            DispatchQueue.main.async {
                switch result {
                case .success(let url):
                    self.base = url
                    self.webView.load(URLRequest(url: page(route, on: url)))
                    self.refreshCount()
                case .failure(let err):
                    self.countItem.title = "Dashboard not running"
                    self.showError("Could not start the dashboard.\n\n\(err.localizedDescription)")
                }
            }
        }
    }

    /// Runs the bundled CLI through the login shell, so the dashboard it may start gets the owner's PATH (claude, git).
    private static func dashboardURL() throws -> URL {
        guard let cli = Bundle.main.url(forAuxiliaryExecutable: "claude-manager") else {
            throw NSError(domain: "claude-manager", code: 1, userInfo: [NSLocalizedDescriptionKey: "the bundled claude-manager CLI is missing from the app"])
        }
        let shell = ProcessInfo.processInfo.environment["SHELL"].flatMap { $0.isEmpty ? nil : $0 } ?? "/bin/zsh"
        let task = Process()
        task.executableURL = URL(fileURLWithPath: shell)
        task.arguments = ["-l", "-c", "exec \"$0\" open --start --print --json", cli.path]
        let out = Pipe(), err = Pipe()
        task.standardOutput = out
        task.standardError = err
        task.standardInput = FileHandle.nullDevice
        try task.run()
        let data = out.fileHandleForReading.readDataToEndOfFile()
        let errText = String(decoding: err.fileHandleForReading.readDataToEndOfFile(), as: UTF8.self)
        task.waitUntilExit()
        // A login shell may print its own lines first; the CLI's JSON is the last line.
        let line = String(decoding: data, as: UTF8.self).split(separator: "\n").last { $0.hasPrefix("{") }
        struct Reply: Decodable { let ok: Bool; let url: String?; let running: Bool?; let error: String? }
        guard let line, let reply = try? JSONDecoder().decode(Reply.self, from: Data(line.utf8)) else {
            throw NSError(domain: "claude-manager", code: 2, userInfo: [NSLocalizedDescriptionKey: "claude-manager open exited \(task.terminationStatus)\n\(errText)"])
        }
        guard reply.ok, reply.running == true, let raw = reply.url, let url = URL(string: raw) else {
            throw NSError(domain: "claude-manager", code: 3, userInfo: [NSLocalizedDescriptionKey: reply.error ?? "the dashboard did not start\n\(errText)"])
        }
        return url
    }

    // MARK: Links

    func webView(_ webView: WKWebView, decidePolicyFor action: WKNavigationAction, decisionHandler: @escaping (WKNavigationActionPolicy) -> Void) {
        if let url = action.request.url, let host = url.host, !localHosts.contains(host) {
            NSWorkspace.shared.open(url)
            return decisionHandler(.cancel)
        }
        decisionHandler(.allow)
    }

    /// target=_blank and window.open: local pages stay in this window, the rest go to the browser.
    func webView(_ webView: WKWebView, createWebViewWith configuration: WKWebViewConfiguration, for action: WKNavigationAction, windowFeatures: WKWindowFeatures) -> WKWebView? {
        if let url = action.request.url {
            if let host = url.host, localHosts.contains(host) { webView.load(URLRequest(url: url)) } else { NSWorkspace.shared.open(url) }
        }
        return nil
    }

    // MARK: Menus

    @objc func reload(_ sender: Any?) { connect(route: webView.url?.fragment.map { "#\($0)" } ?? "") }
    @objc func openPreferences(_ sender: Any?) { open(Route.preferences) }
    @objc func openNeedsYou(_ sender: Any?) { open(Route.needsYou) }
    @objc func openHome(_ sender: Any?) { open("") }

    private func open(_ route: String) {
        showWindow(nil)
        if let base { webView.load(URLRequest(url: page(route, on: base))) } else { connect(route: route) }
    }

    private func mainMenu() -> NSMenu {
        let main = NSMenu()
        func sub(_ title: String, _ items: [NSMenuItem]) -> NSMenu {
            let menu = NSMenu(title: title)
            items.forEach(menu.addItem)
            let holder = NSMenuItem()
            holder.submenu = menu
            main.addItem(holder)
            return menu
        }
        func item(_ title: String, _ action: Selector, _ key: String, _ mods: NSEvent.ModifierFlags = .command) -> NSMenuItem {
            let i = NSMenuItem(title: title, action: action, keyEquivalent: key)
            i.keyEquivalentModifierMask = mods
            return i
        }
        _ = sub("claude-manager", [
            item("About claude-manager", #selector(NSApplication.orderFrontStandardAboutPanel(_:)), ""),
            .separator(),
            item("Settings…", #selector(openPreferences(_:)), ","),
            .separator(),
            item("Hide claude-manager", #selector(NSApplication.hide(_:)), "h"),
            item("Hide Others", #selector(NSApplication.hideOtherApplications(_:)), "h", [.command, .option]),
            item("Show All", #selector(NSApplication.unhideAllApplications(_:)), ""),
            .separator(),
            item("Quit claude-manager", #selector(NSApplication.terminate(_:)), "q"),
        ])
        // Standard selectors go to the first responder (the web view), so copy and paste work in the page.
        _ = sub("Edit", [
            item("Undo", Selector(("undo:")), "z"),
            item("Redo", Selector(("redo:")), "z", [.command, .shift]),
            .separator(),
            item("Cut", #selector(NSText.cut(_:)), "x"),
            item("Copy", #selector(NSText.copy(_:)), "c"),
            item("Paste", #selector(NSText.paste(_:)), "v"),
            item("Select All", #selector(NSText.selectAll(_:)), "a"),
        ])
        _ = sub("View", [
            item("Reload", #selector(reload(_:)), "r"),
            item("Home", #selector(openHome(_:)), "1"),
            item("Needs You", #selector(openNeedsYou(_:)), "2"),
            .separator(),
            item("Enter Full Screen", #selector(NSWindow.toggleFullScreen(_:)), "f", [.command, .control]),
        ])
        let windowMenu = sub("Window", [
            item("Minimize", #selector(NSWindow.performMiniaturize(_:)), "m"),
            item("Zoom", #selector(NSWindow.performZoom(_:)), ""),
            .separator(),
            item("Dashboard", #selector(showWindow(_:)), "0"),
        ])
        NSApp.windowsMenu = windowMenu
        return main
    }

    // MARK: Menu-bar item

    private func makeStatusItem() {
        statusItem = NSStatusBar.system.statusItem(withLength: NSStatusItem.variableLength)
        if let icon = NSApp.applicationIconImage.copy() as? NSImage {
            icon.size = NSSize(width: 18, height: 18)
            statusItem.button?.image = icon
        }
        statusItem.button?.imagePosition = .imageLeading
        let menu = NSMenu()
        menu.addItem(withTitle: "Open Dashboard", action: #selector(showWindow(_:)), keyEquivalent: "")
        countItem.action = #selector(openNeedsYou(_:))
        menu.addItem(countItem)
        menu.addItem(.separator())
        menu.addItem(withTitle: "Quit claude-manager", action: #selector(NSApplication.terminate(_:)), keyEquivalent: "")
        statusItem.menu = menu
    }

    /// Pending approvals from the dashboard's own API (GET /api/approvals); policy requests are not counted here.
    private func refreshCount() {
        guard let base, let url = URL(string: "/api/approvals", relativeTo: base) else { return }
        URLSession.shared.dataTask(with: url) { data, _, _ in
            struct Items: Decodable { let items: [AnyDecodable] }
            struct AnyDecodable: Decodable { init(from decoder: Decoder) throws {} }
            let count = data.flatMap { try? JSONDecoder().decode(Items.self, from: $0) }?.items.count
            DispatchQueue.main.async {
                guard let count else { self.countItem.title = "Approvals: unavailable"; return }
                self.countItem.title = count == 0 ? "Nothing needs you" : "\(count) approval\(count == 1 ? "" : "s") waiting"
                self.statusItem.button?.title = count == 0 ? "" : " \(count)"
            }
        }.resume()
    }
}

let app = NSApplication.shared
let delegate = AppDelegate()
app.delegate = delegate
app.setActivationPolicy(.regular)
app.run()
