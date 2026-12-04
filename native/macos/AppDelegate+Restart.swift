// Restart Engine: `claude-manager host restart --json` (the host, then the dashboard service), then the page reloads once
// the dashboard answers again. Menus: the app menu and the menu-bar item (AppDelegate.swift). docs/native.md.
import AppKit

/// How long the last known dashboard gets to answer before the app asks `open --start` (once) for one.
private let restartQuietSeconds: TimeInterval = 10
/// The whole wait for the dashboard after a restart, and how often it is asked.
private let restartWaitSeconds: TimeInterval = 60
private let restartPollSeconds: TimeInterval = 1

extension AppDelegate {
    @objc func restartEngine(_ sender: Any?) {
        guard !isRestarting else { return }
        isRestarting = true
        showWindow(nil)
        let route = webView.url?.fragment.map { "#\($0)" } ?? ""
        let known = base
        DispatchQueue.global(qos: .userInitiated).async {
            let busy = known.map(Self.workingChats(on:)) ?? 0
            DispatchQueue.main.async {
                guard busy == 0 || self.confirmRestart(busy: busy) else { self.isRestarting = false; return }
                self.runRestart(route: route, known: known)
            }
        }
    }

    /// "N chats are working": Restart or Cancel. True to go ahead.
    private func confirmRestart(busy: Int) -> Bool {
        let alert = NSAlert()
        alert.messageText = "\(busy) chat\(busy == 1 ? " is" : "s are") working"
        alert.informativeText = "Restarting stops \(busy == 1 ? "it" : "them"). Each chat picks up again on its next message."
        alert.addButton(withTitle: "Restart")
        alert.addButton(withTitle: "Cancel")
        return alert.runModal() == .alertFirstButtonReturn
    }

    private func runRestart(route: String, known: URL?) {
        countItem.title = "Restarting the engine…"
        webView.loadHTMLString("<html><body style=\"font:14px -apple-system;padding:2em;color-scheme:light dark\"><h2>Restarting the engine…</h2><p>The host and the dashboard are starting again. Open chats pause and pick up on their next message.</p></body></html>", baseURL: nil)
        DispatchQueue.global(qos: .userInitiated).async {
            let result = Result { () throws -> URL in
                let out = try CLI.run(["host", "restart", "--json"])
                guard out.code == 0 else {
                    throw NSError(domain: "claude-manager", code: 4, userInfo: [NSLocalizedDescriptionKey: "claude-manager host restart exited \(out.code)\n\(out.err)\(out.out)"])
                }
                return try Self.waitForDashboard(known: known)
            }
            DispatchQueue.main.async {
                self.isRestarting = false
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

    /// Polls the last known dashboard first; only when it stays down for `restartQuietSeconds` is `open --start` asked, once.
    private static func waitForDashboard(known: URL?) throws -> URL {
        let start = Date()
        var target = known
        var asked = false
        while Date().timeIntervalSince(start) < restartWaitSeconds {
            if let target, answers(target) { return target }
            if !asked, target == nil || Date().timeIntervalSince(start) >= restartQuietSeconds {
                asked = true
                target = try dashboardURL()
                continue
            }
            Thread.sleep(forTimeInterval: restartPollSeconds)
        }
        throw NSError(domain: "claude-manager", code: 5, userInfo: [NSLocalizedDescriptionKey: "the dashboard did not answer within \(Int(restartWaitSeconds)) s"])
    }

    /// True when GET /api/service answers 200 within two poll intervals.
    private static func answers(_ base: URL) -> Bool {
        guard let url = URL(string: "/api/service", relativeTo: base) else { return false }
        return get(url).status == 200
    }

    /// Chats whose status is "working" (GET /api/managers); 0 when the dashboard does not answer.
    private static func workingChats(on base: URL) -> Int {
        guard let url = URL(string: "/api/managers", relativeTo: base) else { return 0 }
        struct List: Decodable { struct Row: Decodable { let status: String }; let managers: [Row] }
        guard let data = get(url).data, let list = try? JSONDecoder().decode(List.self, from: data) else { return 0 }
        return list.managers.filter { $0.status == "working" }.count
    }

    private static func get(_ url: URL) -> (status: Int, data: Data?) {
        var request = URLRequest(url: url)
        request.timeoutInterval = restartPollSeconds * 2
        let done = DispatchSemaphore(value: 0)
        var result: (Int, Data?) = (0, nil)
        URLSession.shared.dataTask(with: request) { data, response, _ in
            result = ((response as? HTTPURLResponse)?.statusCode ?? 0, data)
            done.signal()
        }.resume()
        done.wait()
        return result
    }
}
