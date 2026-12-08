// The Workspace's bridge to the app: the folder panel behind "Open Folder" and the file panel of <input type=file>.
// The page asks with {type:"openFolder"} and learns only the outcome; the chosen path goes to the bundled CLI
// (`projects add`), never to or from the page. The one path the page may send back is one saveAgentFile returned this
// session (revealInFinder); where a file is saved is chosen by the user in the Save panel.
import AppKit
import UniformTypeIdentifiers
import WebKit

/// What the page (and the menu item) learns about an Open Folder attempt.
enum OpenFolderReply {
    case opened(String)
    case cancelled
    case refused(String)
    case failed(String)

    var payload: [String: Any] {
        switch self {
        case .opened(let at): return ["ok": true, "openedAt": at]
        case .cancelled: return ["ok": false, "reason": "cancelled"]
        case .refused(let msg): return ["ok": false, "reason": "refused", "message": msg]
        case .failed(let msg): return ["ok": false, "reason": "failed", "message": msg]
        }
    }
}

final class WorkspaceBridge: NSObject, WKScriptMessageHandlerWithReply {
    /// The handler name the page sees as `webkit.messageHandlers.cmWorkspace`.
    static let name = "cmWorkspace"

    private let window: () -> NSWindow?
    private let dashboardPort: () -> Int?
    private var panelOpen = false
    /// Paths this session's Save panel wrote; the only ones `revealInFinder` accepts.
    private var savedPaths = Set<String>()
    /// The `.agent` file type declared in Info.plist (AGENT_UTI in scripts/build.native.ts).
    private static let agentType = UTType("dev.makurosolusi.claude-manager.agent")

    init(window: @escaping () -> NSWindow?, dashboardPort: @escaping () -> Int?) {
        self.window = window
        self.dashboardPort = dashboardPort
    }

    func userContentController(_ controller: WKUserContentController, didReceive message: WKScriptMessage, replyHandler: @escaping (Any?, String?) -> Void) {
        guard trusted(message.frameInfo) else { return replyHandler(nil, "refused: not the dashboard") }
        guard let body = message.body as? [String: Any], let type = body["type"] as? String else { return replyHandler(nil, "unsupported message") }
        switch type {
        case "openFolder": openFolder { replyHandler($0.payload, nil) } // extra fields are ignored
        case "takeAgentFiles": replyHandler(["files": AgentFileQueue.take()], nil) // [{name, text}] opened from Finder; the queue is then empty
        case "saveAgentFile":
            guard let name = body["name"] as? String, let text = body["text"] as? String else { return replyHandler(nil, "saveAgentFile needs a name and text") }
            saveAgentFile(name: name, text: text, reply: replyHandler)
        case "revealInFinder":
            guard let path = body["path"] as? String, savedPaths.contains(path) else { return replyHandler(nil, "refused: not a file saved in this session") }
            NSWorkspace.shared.activateFileViewerSelecting([URL(fileURLWithPath: path)])
            replyHandler(["ok": true], nil)
        default: replyHandler(nil, "unsupported message")
        }
    }

    /// Save panel (Downloads, `<name>.agent`), then an atomic write. Replies `{path, shown}`, `{cancelled:true}` or an error string.
    private func saveAgentFile(name: String, text: String, reply: @escaping (Any?, String?) -> Void) {
        guard !panelOpen else { return reply(["cancelled": true], nil) } // a sheet is already showing: no error toast on top of it
        guard let window = window() else { return reply(nil, "the window is not available") }
        panelOpen = true
        let panel = NSSavePanel()
        panel.directoryURL = FileManager.default.urls(for: .downloadsDirectory, in: .userDomainMask).first
        if let type = Self.agentType { panel.allowedContentTypes = [type] }
        panel.nameFieldStringValue = name.hasSuffix(".agent") ? name : "\(name).agent"
        panel.canCreateDirectories = true
        NSApp.activate(ignoringOtherApps: true)
        panel.beginSheetModal(for: window) { response in
            self.panelOpen = false
            guard response == .OK, let url = panel.url else { return reply(["cancelled": true], nil) }
            do {
                try text.write(to: url, atomically: true, encoding: .utf8)
                self.savedPaths.insert(url.path)
                reply(["path": url.path, "shown": (url.path as NSString).abbreviatingWithTildeInPath], nil)
            } catch {
                reply(nil, "could not write \(url.lastPathComponent): \(error.localizedDescription)")
            }
        }
    }

    /// Only the main frame, on the dashboard's own loopback origin and port.
    private func trusted(_ frame: WKFrameInfo) -> Bool {
        let origin = frame.securityOrigin
        guard frame.isMainFrame, localHosts.contains(origin.host), let port = dashboardPort() else { return false }
        return origin.port == port
    }

    /// Runs the folder panel, then `claude-manager projects add <path> --json`; one panel at a time. `done` runs on the main thread.
    func openFolder(done: @escaping (OpenFolderReply) -> Void) {
        guard !panelOpen else { return done(.refused("a folder panel is already open")) }
        guard let window = window() else { return done(.failed("the window is not available")) }
        panelOpen = true
        let finish: (OpenFolderReply) -> Void = { reply in
            self.panelOpen = false
            done(reply)
        }
        let panel = NSOpenPanel()
        panel.canChooseDirectories = true
        panel.canChooseFiles = false
        panel.allowsMultipleSelection = false
        panel.prompt = "Open"
        panel.message = "Choose a folder to work in"
        NSApp.activate(ignoringOtherApps: true)
        panel.beginSheetModal(for: window) { response in
            guard response == .OK, let url = panel.url else { return finish(.cancelled) }
            DispatchQueue.global(qos: .userInitiated).async {
                let reply = Self.add(url.path)
                DispatchQueue.main.async { finish(reply) }
            }
        }
    }

    /// `projects add` answers `{ok:true,path,openedAt}` or `{ok:false,error}` with a non-zero exit.
    private static func add(_ path: String) -> OpenFolderReply {
        struct Added: Decodable { let ok: Bool; let openedAt: String?; let error: String? }
        do {
            let out = try CLI.run(["projects", "add", path, "--json"])
            guard let added = CLI.decode(Added.self, from: out) else {
                return .failed("projects add exited \(out.code) without an answer\n\(out.err)")
            }
            if added.ok, let at = added.openedAt { return .opened(at) }
            return .refused(added.error ?? "the folder was refused")
        } catch {
            return .failed(error.localizedDescription)
        }
    }

    /// `<input type=file>`: the native panel with the page's own choices (multiple files, folders only when allowed).
    static func runOpenPanel(_ params: WKOpenPanelParameters, in window: NSWindow, completion: @escaping ([URL]?) -> Void) {
        let panel = NSOpenPanel()
        panel.allowsMultipleSelection = params.allowsMultipleSelection
        panel.canChooseDirectories = params.allowsDirectories
        panel.canChooseFiles = true
        panel.beginSheetModal(for: window) { completion($0 == .OK ? panel.urls : nil) }
    }
}
