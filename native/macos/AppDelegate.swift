// claude-manager.app: a native window around the local dashboard. Built by scripts/build.native.ts (docs/native.md).
// First-run setup (Terminal command, Claude Code connection, Claude Code check) is SetupSheet.swift.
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
/// After Restart Engine, how long the app waits for the dashboard to answer again, and how often it asks.
private let restartWaitSeconds: TimeInterval = 60
private let restartPollSeconds: TimeInterval = 1
/// Hosts the window navigates itself; any other link opens in the default browser.
let localHosts: Set<String> = ["127.0.0.1", "localhost"]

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
    private var setup: SetupSheet?
    private lazy var bridge = WorkspaceBridge(window: { [weak self] in self?.window }, dashboardPort: { [weak self] in self?.base?.port })

    func applicationDidFinishLaunching(_ note: Notification) {
        UserDefaults.standard.register(defaults: [SetupSheet.autoRepairKey: true])
        CLI.clearDownloadMark() // before the first run of the bundled program
        NSApp.mainMenu = mainMenu()
        makeWindow()
        makeStatusItem()
        #if CM_DEBUG_SNAPSHOT
        // Debug builds only: CM_SETUP_SNAPSHOT=<png> shows the setup sheet, saves a picture of it and quits, without starting a dashboard.
        if let png = ProcessInfo.processInfo.environment["CM_SETUP_SNAPSHOT"] { return snapshotSetup(to: png) }
        #endif
        launch()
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
        config.userContentController.addScriptMessageHandler(bridge, contentWorld: .page, name: WorkspaceBridge.name)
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

    // MARK: Setup

    /// Repairs what the app set up earlier first, and only then starts the dashboard, so the repair never races
    /// `open --start`; then offers the setup sheet once if something is still missing.
    private func launch() {
        let repair = UserDefaults.standard.bool(forKey: SetupSheet.autoRepairKey)
        DispatchQueue.global(qos: .userInitiated).async {
            if repair, let out = try? CLI.run(["setup", "repair", "--json"]), out.code != 0 { NSLog("claude-manager: setup repair failed: \(out.err)") }
            DispatchQueue.main.async { self.connect(route: "") }
            guard !UserDefaults.standard.bool(forKey: SetupSheet.seenKey) else { return }
            let status = (try? CLI.run(["setup", "status", "--json"])).flatMap { CLI.decode(SetupStatus.self, from: $0) }
            if let status, !status.needsSetup { return UserDefaults.standard.set(true, forKey: SetupSheet.seenKey) }
            DispatchQueue.main.async { self.showSetup(nil) }
        }
    }

    #if CM_DEBUG_SNAPSHOT
    private func snapshotSetup(to path: String) {
        showSetup(nil)
        DispatchQueue.main.asyncAfter(deadline: .now() + 6) {
            self.setup?.snapshot(to: path)
            NSApp.terminate(nil)
        }
    }
    #endif

    @objc func showSetup(_ sender: Any?) {
        showWindow(nil)
        if setup == nil { setup = SetupSheet(parent: window) { [weak self] in self?.setup = nil } }
        setup?.present()
    }

    @objc func removeTerminalCommand(_ sender: Any?) {
        DispatchQueue.global(qos: .userInitiated).async {
            let result = Result { try CLI.run(["setup", "remove-cli", "--json"]) }
            DispatchQueue.main.async {
                let alert = NSAlert()
                switch result {
                case .success(let out) where out.code == 0:
                    alert.messageText = "The Terminal command was removed"
                    alert.informativeText = "claude-manager keeps working in this app and in Claude Code."
                case .success(let out):
                    alert.messageText = "Could not remove the Terminal command"
                    alert.informativeText = out.err.isEmpty ? out.out : out.err
                case .failure(let err):
                    alert.messageText = "Could not remove the Terminal command"
                    alert.informativeText = err.localizedDescription
                }
                alert.beginSheetModal(for: self.window)
            }
        }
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
        let output = try CLI.run(["open", "--start", "--print", "--json"])
        struct Reply: Decodable { let ok: Bool; let url: String?; let running: Bool?; let error: String? }
        guard let reply = CLI.decode(Reply.self, from: output) else {
            throw NSError(domain: "claude-manager", code: 2, userInfo: [NSLocalizedDescriptionKey: "claude-manager open exited \(output.code)\n\(output.err)"])
        }
        guard reply.ok, reply.running == true, let raw = reply.url, let url = URL(string: raw) else {
            throw NSError(domain: "claude-manager", code: 3, userInfo: [NSLocalizedDescriptionKey: reply.error ?? "the dashboard did not start\n\(output.err)"])
        }
        return url
    }

    // MARK: Links

    private static let loadableSchemes: Set<String> = ["http", "https", "about", "blob"]

    /// <input type=file>: the native panel, with multiple files and folders as the page asks.
    func webView(_ webView: WKWebView, runOpenPanelWith parameters: WKOpenPanelParameters, initiatedByFrame frame: WKFrameInfo, completionHandler: @escaping ([URL]?) -> Void) {
        WorkspaceBridge.runOpenPanel(parameters, in: window, completion: completionHandler)
    }

    func webView(_ webView: WKWebView, decidePolicyFor action: WKNavigationAction, decisionHandler: @escaping (WKNavigationActionPolicy) -> Void) {
        // A Finder file dropped outside a drop zone would navigate the window to file://; only web pages (and blob: views) load here.
        if let scheme = action.request.url?.scheme?.lowercased(), !Self.loadableSchemes.contains(scheme) { return decisionHandler(.cancel) }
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

    /// File > Open Folder…: the same flow as the page's button, then the Workspace selects the new folder.
    @objc func openFolder(_ sender: Any?) {
        showWindow(nil)
        bridge.openFolder { reply in
            switch reply {
            case .opened(let at):
                let id = at.addingPercentEncoding(withAllowedCharacters: .urlQueryAllowed) ?? at
                self.open("#/workspace?opened=\(id)")
            case .cancelled: break
            case .refused(let msg), .failed(let msg):
                let alert = NSAlert()
                alert.messageText = "Could not open the folder"
                alert.informativeText = msg
                alert.beginSheetModal(for: self.window)
            }
        }
    }

    @objc func reload(_ sender: Any?) { connect(route: webView.url?.fragment.map { "#\($0)" } ?? "") }

    /// Restarts the host and the dashboard service (`claude-manager host restart`), then reloads the page once the dashboard answers.
    @objc func restartEngine(_ sender: Any?) {
        showWindow(nil)
        let route = webView.url?.fragment.map { "#\($0)" } ?? ""
        countItem.title = "Restarting the engine…"
        webView.loadHTMLString("<html><body style=\"font:14px -apple-system;padding:2em;color-scheme:light dark\"><h2>Restarting the engine…</h2><p>The host and the dashboard are starting again. Open chats pause and pick up on their next message.</p></body></html>", baseURL: nil)
        DispatchQueue.global(qos: .userInitiated).async {
            let result = Result { () throws -> URL in
                let out = try CLI.run(["host", "restart", "--json"])
                guard out.code == 0 else {
                    throw NSError(domain: "claude-manager", code: 4, userInfo: [NSLocalizedDescriptionKey: "claude-manager host restart exited \(out.code)\n\(out.err)"])
                }
                return try Self.waitForDashboard()
            }
            DispatchQueue.main.async {
                switch result {
                case .success(let url):
                    self.base = url
                    self.webView.load(URLRequest(url: page(route, on: url)))
                    self.refreshCount()
                case .failure(let err):
                    self.countItem.title = "Dashboard not running"
                    self.showError("Could not restart the engine.\n\n\(err.localizedDescription)")
                }
            }
        }
    }

    /// Asks for the dashboard address until its API answers (a restarted service takes a moment to listen again).
    private static func waitForDashboard() throws -> URL {
        let deadline = Date().addingTimeInterval(restartWaitSeconds)
        var lastError: Error = NSError(domain: "claude-manager", code: 5, userInfo: [NSLocalizedDescriptionKey: "the dashboard did not answer within \(Int(restartWaitSeconds)) s"])
        while Date() < deadline {
            do {
                let url = try dashboardURL()
                if answers(url) { return url }
            } catch {
                lastError = error
            }
            Thread.sleep(forTimeInterval: restartPollSeconds)
        }
        throw lastError
    }

    /// True when GET /api/service on `base` answers 200 within the poll interval.
    private static func answers(_ base: URL) -> Bool {
        guard let url = URL(string: "/api/service", relativeTo: base) else { return false }
        var request = URLRequest(url: url)
        request.timeoutInterval = restartPollSeconds * 2
        let done = DispatchSemaphore(value: 0)
        var ok = false
        URLSession.shared.dataTask(with: request) { _, response, _ in
            ok = (response as? HTTPURLResponse)?.statusCode == 200
            done.signal()
        }.resume()
        done.wait()
        return ok
    }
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
            item("Set Up claude-manager…", #selector(showSetup(_:)), ""),
            item("Install Terminal Command…", #selector(showSetup(_:)), ""),
            item("Remove Terminal Command", #selector(removeTerminalCommand(_:)), ""),
            .separator(),
            item("Restart Engine", #selector(restartEngine(_:)), ""),
            .separator(),
            item("Hide claude-manager", #selector(NSApplication.hide(_:)), "h"),
            item("Hide Others", #selector(NSApplication.hideOtherApplications(_:)), "h", [.command, .option]),
            item("Show All", #selector(NSApplication.unhideAllApplications(_:)), ""),
            .separator(),
            item("Quit claude-manager", #selector(NSApplication.terminate(_:)), "q"),
        ])
        _ = sub("File", [item("Open Folder…", #selector(openFolder(_:)), "o")])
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
        menu.addItem(withTitle: "Restart Engine", action: #selector(restartEngine(_:)), keyEquivalent: "")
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
