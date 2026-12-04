// Check for Updates…: the bundled CLI checks and stages the new app (`claude-manager setup update-check|update-stage
// --json`: download, checksum, bundle id, version, signature); this file shows the dialog and progress, then quits and
// lets app.swap.sh move the new app into place and open it. At the next launch `setup repair` makes the new CLI live and
// restarts the host and the dashboard service, as `claude-manager update` does. Menus: AppDelegate.swift. docs/native.md.
import AppKit

/// UserDefaults: automatic checks on (the dialog's "Check automatically"), the version "Skip This Version" chose, and
/// when the last check answered (so "once a day" holds across launches).
private let autoCheckKey = "autoCheckUpdates"
private let skippedKey = "skippedUpdateVersion"
private let lastCheckKey = "lastUpdateCheck"
/// The first look waits for launch repair and the dashboard; then the app looks every hour whether a day has passed.
private let firstCheckDelay: TimeInterval = 60
private let checkEverySeconds: TimeInterval = 24 * 60 * 60
private let duePollSeconds: TimeInterval = 60 * 60
private let notesSize = NSSize(width: 460, height: 220)

private protocol CLIReply: Decodable { var ok: Bool { get }; var error: String? { get } }

/// `claude-manager setup update-check --json`.
private struct UpdateCheck: CLIReply {
    struct Asset: Decodable { let size: Int? }
    let ok: Bool; let error: String?
    let current: String?; let latest: String?; let newer: Bool?; let notes: String?; let asset: Asset?
}

/// `claude-manager setup update-stage --json`.
private struct UpdateStage: CLIReply { let ok: Bool; let error: String?; let version: String?; let staged: String? }

final class AppUpdater {
    private let base: () -> URL?
    private var timer: Timer?
    private var busy = false
    private var progress: NSPanel?

    /// `base`: the dashboard's address, to count working chats before the app quits.
    init(base: @escaping () -> URL?) { self.base = base }

    func startAutomaticChecks() {
        UserDefaults.standard.register(defaults: [autoCheckKey: true])
        DispatchQueue.main.asyncAfter(deadline: .now() + firstCheckDelay) { [weak self] in self?.checkIfDue() }
        timer = Timer.scheduledTimer(withTimeInterval: duePollSeconds, repeats: true) { [weak self] _ in self?.checkIfDue() }
    }

    /// An automatic check, when the last answered check is a day old or there was none.
    private func checkIfDue() {
        let last = UserDefaults.standard.object(forKey: lastCheckKey) as? Date ?? .distantPast
        if Date().timeIntervalSince(last) >= checkEverySeconds { check(manual: false) }
    }

    /// Manual: every answer is shown. Automatic: only a newer version that was not skipped, and only when turned on.
    func check(manual: Bool) {
        guard !busy, manual || UserDefaults.standard.bool(forKey: autoCheckKey) else { return }
        busy = true
        DispatchQueue.global(qos: .utility).async {
            let result = Result { try Self.cli(UpdateCheck.self, ["setup", "update-check", "--json"]) }
            DispatchQueue.main.async {
                self.busy = false
                if case .success = result { UserDefaults.standard.set(Date(), forKey: lastCheckKey) }
                switch result {
                case .success(let c) where c.newer == true:
                    if manual || UserDefaults.standard.string(forKey: skippedKey) != c.latest { self.offer(c) }
                case .success(let c):
                    if manual { Self.tell("You're up to date", "claude-manager \(c.current ?? "") is the latest version.") }
                case .failure(let err):
                    if manual { Self.tell("Could not check for updates", err.localizedDescription) }
                    else { NSLog("claude-manager: automatic update check failed: \(err.localizedDescription)") }
                }
            }
        }
    }

    private func offer(_ c: UpdateCheck) {
        let latest = c.latest ?? "", current = c.current ?? ""
        let alert = NSAlert()
        alert.messageText = "claude-manager \(latest) is available (you have \(current))"
        // No .app.zip for this Mac's architecture in the release (Intel today): no Install button.
        let size = c.asset?.size
        alert.informativeText = size.map { "Download size: \(ByteCountFormatter.string(fromByteCount: Int64($0), countStyle: .file)). Your data in ~/.claude-manager stays as it is." } ?? "No build for this Mac yet."
        alert.accessoryView = Self.notesView(c.notes ?? "")
        if size != nil { alert.addButton(withTitle: "Install and Relaunch") }
        alert.addButton(withTitle: "Later")
        alert.addButton(withTitle: "Skip This Version")
        alert.showsSuppressionButton = true
        alert.suppressionButton?.title = "Check automatically"
        alert.suppressionButton?.state = UserDefaults.standard.bool(forKey: autoCheckKey) ? .on : .off
        NSApp.activate(ignoringOtherApps: true)
        let answer = alert.runModal()
        UserDefaults.standard.set(alert.suppressionButton?.state == .on, forKey: autoCheckKey)
        switch (answer, size != nil) {
        case (.alertFirstButtonReturn, true): install(latest)
        case (.alertThirdButtonReturn, true), (.alertSecondButtonReturn, false): UserDefaults.standard.set(latest, forKey: skippedKey)
        default: break
        }
    }

    private func install(_ version: String) {
        let target = Bundle.main.bundleURL
        let parent = target.deletingLastPathComponent().path
        // A disk image or App Translocation copy is read-only and gone after a relaunch: there is nothing to replace.
        guard FileManager.default.isWritableFile(atPath: parent), !target.path.hasPrefix("/Volumes/"), !target.path.contains("/AppTranslocation/") else {
            return Self.tell("Can't update claude-manager in this folder", "The app runs from \(parent), which it can't change. Download the new version from the releases page and drag it into Applications.")
        }
        busy = true
        showProgress("Downloading claude-manager \(version)…")
        let known = base()
        DispatchQueue.global(qos: .userInitiated).async {
            let result = Result { () throws -> String in
                let s = try Self.cli(UpdateStage.self, ["setup", "update-stage", "--json", "--app", target.path])
                guard let staged = s.staged else { throw Self.failure("claude-manager setup update-stage did not say where it put the new app") }
                return staged
            }
            let working = known.map(AppDelegate.workingChats(on:)) ?? 0
            DispatchQueue.main.async {
                self.busy = false
                self.hideProgress()
                switch result {
                case .success(let staged):
                    guard working == 0 || Self.confirmQuit(busy: working) else { return }
                    do { try Self.swapAndQuit(staged: staged, target: target) } catch { Self.tell("Could not install the update", error.localizedDescription) }
                case .failure(let err):
                    Self.tell("Could not install the update", err.localizedDescription)
                }
            }
        }
    }

    /// Starts app.swap.sh detached (it waits for this app to quit), then quits. The script is copied out of the bundle it replaces.
    private static func swapAndQuit(staged: String, target: URL) throws {
        guard let script = Bundle.main.url(forResource: "app.swap", withExtension: "sh") else { throw failure("app.swap.sh is missing from the app") }
        let dir = URL(fileURLWithPath: staged).deletingLastPathComponent().deletingLastPathComponent()
        let copy = dir.appendingPathComponent("app.swap.sh"), log = dir.appendingPathComponent("swap.log")
        try? FileManager.default.removeItem(at: copy)
        try FileManager.default.copyItem(at: script, to: copy)
        guard FileManager.default.createFile(atPath: log.path, contents: nil) else { throw failure("could not create \(log.path)") }
        let out = try FileHandle(forWritingTo: log)
        let task = Process()
        task.executableURL = URL(fileURLWithPath: "/usr/bin/nohup")
        task.arguments = ["/bin/sh", copy.path, String(ProcessInfo.processInfo.processIdentifier), target.path, staged, dir.appendingPathComponent("previous.app").path]
        task.standardInput = FileHandle.nullDevice
        task.standardOutput = out
        task.standardError = out
        try task.run()
        NSApp.terminate(nil)
    }

    /// "N chats are working": Install or Cancel, as Restart Engine asks.
    private static func confirmQuit(busy: Int) -> Bool {
        let alert = NSAlert()
        alert.messageText = "\(busy) chat\(busy == 1 ? " is" : "s are") working"
        alert.informativeText = "Installing restarts the engine, which stops \(busy == 1 ? "it" : "them"). Each chat picks up again on its next message."
        alert.addButton(withTitle: "Install")
        alert.addButton(withTitle: "Cancel")
        return alert.runModal() == .alertFirstButtonReturn
    }

    // MARK: Pieces

    private static func cli<T: CLIReply>(_ type: T.Type, _ args: [String]) throws -> T {
        let out = try CLI.run(args)
        guard let reply = CLI.decode(type, from: out) else {
            throw failure("claude-manager \(args.prefix(2).joined(separator: " ")) exited \(out.code)\n\(out.err)")
        }
        guard reply.ok else { throw failure(reply.error ?? "claude-manager \(args.prefix(2).joined(separator: " ")) failed") }
        return reply
    }

    private static func failure(_ text: String) -> NSError {
        NSError(domain: "claude-manager", code: 6, userInfo: [NSLocalizedDescriptionKey: text])
    }

    private static func tell(_ title: String, _ text: String) {
        let alert = NSAlert()
        alert.messageText = title
        alert.informativeText = text
        NSApp.activate(ignoringOtherApps: true)
        alert.runModal()
    }

    /// The release notes (Markdown, shown as plain text), scrollable.
    private static func notesView(_ notes: String) -> NSView {
        let scroll = NSTextView.scrollableTextView()
        scroll.frame = NSRect(origin: .zero, size: notesSize)
        scroll.borderType = .bezelBorder
        guard let text = scroll.documentView as? NSTextView else { return scroll }
        text.isEditable = false
        text.string = notes.isEmpty ? "No release notes." : notes
        text.font = .systemFont(ofSize: NSFont.smallSystemFontSize)
        text.textColor = .labelColor
        return scroll
    }

    private func showProgress(_ text: String) {
        let panel = NSPanel(contentRect: NSRect(x: 0, y: 0, width: 360, height: 90), styleMask: [.titled], backing: .buffered, defer: false)
        panel.title = "Updating claude-manager"
        let spinner = NSProgressIndicator(frame: NSRect(x: 20, y: 35, width: 20, height: 20))
        spinner.style = .spinning
        spinner.startAnimation(nil)
        let label = NSTextField(labelWithString: text)
        label.frame = NSRect(x: 52, y: 36, width: 290, height: 18)
        panel.contentView?.addSubview(spinner)
        panel.contentView?.addSubview(label)
        panel.center()
        panel.makeKeyAndOrderFront(nil)
        progress = panel
    }

    private func hideProgress() {
        progress?.orderOut(nil)
        progress = nil
    }
}
