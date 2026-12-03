// First-run setup sheet: three steps with checks, plain words, one main button. Everything is pre-selected, so a click on
// "Set up" is all it takes. The work itself is `claude-manager setup apply` (src/setup); this file only asks and shows.
import AppKit

final class SetupSheet: NSObject {
    static let seenKey = "setupSeen"
    static let autoRepairKey = "keepWorkingAfterUpdates"
    private static let securityPane = "x-apple.systempreferences:com.apple.preference.security?Privacy"

    private let parent: NSWindow
    private let onClose: () -> Void
    private let sheet = NSWindow(contentRect: NSRect(x: 0, y: 0, width: 520, height: 400), styleMask: [.titled], backing: .buffered, defer: false)
    private var status: SetupStatus?

    private let terminalRow = StepRow(title: "Use claude-manager from Terminal", detail: "So you can type claude-manager in any Terminal window.")
    private let connectRow = StepRow(title: "Connect claude-manager to Claude Code", detail: "Adds your manager and its team to Claude Code.")
    private let claudeRow = StepRow(title: "Make sure Claude Code is installed", detail: "Claude Code is the assistant claude-manager works with.")
    private let repairBox = NSButton(checkboxWithTitle: "Keep everything working after updates", target: nil, action: nil)
    private let keepMine = NSButton(radioButtonWithTitle: "The one I already have", target: nil, action: nil)
    private let useApp = NSButton(radioButtonWithTitle: "The one from this app (recommended)", target: nil, action: nil)
    private let question = label("Another copy of claude-manager is already on this Mac. Which one should Terminal use?", bold: true)
    private let message = label("", bold: false)
    private let blockedHelp = label("macOS has stopped claude-manager because it does not know who made it. To allow it: open System Settings, choose Privacy & Security, scroll down, and click Open Anyway next to claude-manager.", bold: false)
    private let blockedButton = NSButton(title: "Open Privacy & Security", target: nil, action: nil)
    private let installClaude = NSButton(title: "Install Claude Code", target: nil, action: nil)
    private let detailsToggle = NSButton(title: "Show details", target: nil, action: nil)
    private let detailsView = NSTextView()
    private let detailsScroll = NSScrollView()
    private let later = NSButton(title: "Not now", target: nil, action: nil)
    private let primary = NSButton(title: "Set up", target: nil, action: nil)
    private var stack = NSStackView()
    private var logText = ""

    init(parent: NSWindow, onClose: @escaping () -> Void) {
        self.parent = parent
        self.onClose = onClose
        super.init()
        build()
    }

    // MARK: Layout

    private static func label(_ text: String, bold: Bool) -> NSTextField {
        let l = NSTextField(wrappingLabelWithString: text)
        l.font = bold ? .boldSystemFont(ofSize: 13) : .systemFont(ofSize: 13)
        l.preferredMaxLayoutWidth = 470
        return l
    }

    private func build() {
        let title = Self.label("Let's get claude-manager ready", bold: true)
        title.font = .boldSystemFont(ofSize: 20)
        let subtitle = Self.label("One click does it all. It takes about a minute, and you can keep using your Mac meanwhile.", bold: false)
        subtitle.textColor = .secondaryLabelColor
        repairBox.state = UserDefaults.standard.bool(forKey: Self.autoRepairKey) ? .on : .off
        repairBox.target = self
        repairBox.action = #selector(repairToggled)
        useApp.state = .on // the recommended answer
        for radio in [useApp, keepMine] { radio.target = self; radio.action = #selector(pickRadio(_:)) }
        let choice = NSStackView(views: [question, useApp, keepMine])
        choice.orientation = .vertical
        choice.alignment = .leading
        choice.spacing = 6
        choice.isHidden = true
        choice.identifier = NSUserInterfaceItemIdentifier("choice")
        blockedButton.target = self
        blockedButton.action = #selector(openSecurity)
        installClaude.target = self
        installClaude.action = #selector(installClaudeCode)
        installClaude.bezelStyle = .rounded
        detailsToggle.isBordered = false
        detailsToggle.contentTintColor = .linkColor
        detailsToggle.target = self
        detailsToggle.action = #selector(toggleDetails)
        detailsToggle.setAccessibilityLabel("Show technical details")
        detailsView.isEditable = false
        detailsView.font = .monospacedSystemFont(ofSize: 11, weight: .regular)
        detailsScroll.documentView = detailsView
        detailsScroll.hasVerticalScroller = true
        detailsScroll.heightAnchor.constraint(equalToConstant: 110).isActive = true
        detailsScroll.isHidden = true
        later.target = self
        later.action = #selector(notNow)
        later.keyEquivalent = "\u{1b}"
        primary.target = self
        primary.action = #selector(primaryPressed)
        primary.keyEquivalent = "\r"
        primary.bezelStyle = .rounded
        let buttons = NSStackView(views: [detailsToggle, NSView(), later, primary])
        buttons.orientation = .horizontal
        message.isHidden = true
        blockedHelp.isHidden = true
        blockedButton.isHidden = true
        installClaude.isHidden = true
        stack = NSStackView(views: [title, subtitle, terminalRow.view, connectRow.view, claudeRow.view, repairBox, choice, message, blockedHelp, blockedButton, installClaude, detailsScroll, buttons])
        stack.orientation = .vertical
        stack.alignment = .leading
        stack.spacing = 12
        stack.edgeInsets = NSEdgeInsets(top: 24, left: 24, bottom: 20, right: 24)
        stack.setCustomSpacing(18, after: subtitle)
        stack.setCustomSpacing(18, after: repairBox)
        buttons.widthAnchor.constraint(equalToConstant: 472).isActive = true
        detailsScroll.widthAnchor.constraint(equalToConstant: 472).isActive = true
        stack.widthAnchor.constraint(equalToConstant: 520).isActive = true
        sheet.contentView = stack
        sheet.setContentSize(stack.fittingSize)
        sheet.defaultButtonCell = primary.cell as? NSButtonCell
    }

    private func relayout() { sheet.setContentSize(stack.fittingSize) }

    // MARK: Showing

    func present() {
        guard sheet.sheetParent == nil else { return }
        parent.beginSheet(sheet)
        primary.title = "Set up"
        primary.isEnabled = false
        message.isHidden = true
        refresh()
    }

    /// Reads `setup status` and shows what is already done; what is not stays checked.
    private func refresh() {
        DispatchQueue.global(qos: .userInitiated).async {
            let out = try? CLI.run(["setup", "status", "--json"])
            let status = out.flatMap { CLI.decode(SetupStatus.self, from: $0) }
            DispatchQueue.main.async {
                guard let status else { self.fail("We could not check this Mac.", details: out.map { $0.out + $0.err } ?? "claude-manager did not answer"); return }
                self.status = status
                self.show(status, afterRun: false)
                self.primary.isEnabled = true
            }
        }
    }

    private func show(_ s: SetupStatus, afterRun: Bool) {
        apply(row: terminalRow, ok: s.cli.state == "ok" || (afterRun && s.cli.state == "conflict"), doneText: s.cli.state == "conflict" ? "Keeping the copy you already have." : "Done.", pending: !afterRun)
        apply(row: connectRow, ok: s.claudeSetup.state == "ok", doneText: "Done.", pending: !afterRun)
        apply(row: claudeRow, ok: s.claude.found, doneText: "Claude Code is installed.", pending: !afterRun)
        (stack.views.first { $0.identifier?.rawValue == "choice" })?.isHidden = !(s.cli.state == "conflict" && !afterRun)
        installClaude.isHidden = !(afterRun && !s.claude.found)
        relayout()
    }

    /// A finished step shows a green check and is unchecked and disabled; an open one stays checked (nothing to decide).
    private func apply(row: StepRow, ok: Bool, doneText: String, pending: Bool) {
        row.set(mark: ok ? .done : (pending ? .idle : .attention))
        row.check.state = ok ? .off : .on
        row.check.isEnabled = !ok
        row.setDetail(ok ? doneText : row.defaultDetail)
    }

    // MARK: Actions

    @objc private func primaryPressed() {
        switch primary.title {
        case "Done": close()
        case "Check again": refreshAfterInstall()
        default: startSetup()
        }
    }

    private func startSetup() {
        UserDefaults.standard.set(true, forKey: Self.seenKey)
        let doCli = terminalRow.check.state == .on, doConnect = connectRow.check.state == .on
        let replace = useApp.state == .on
        var args = ["setup", "apply", "--json"]
        if doCli && !doConnect { args.append("--cli") }
        if doConnect && !doCli { args.append("--claude-setup") }
        if doCli && replace { args.append("--replace") }
        primary.isEnabled = false
        primary.title = "Setting up…"
        message.isHidden = true
        blockedHelp.isHidden = true
        blockedButton.isHidden = true
        if doCli { terminalRow.set(mark: .working) }
        if doConnect { connectRow.set(mark: .working) }
        let nothing = !doCli && !doConnect
        DispatchQueue.global(qos: .userInitiated).async {
            let out = nothing ? nil : (try? CLI.run(args))
            let reply = out.flatMap { CLI.decode(ApplyReply.self, from: $0) }
            let refreshed = nothing ? (try? CLI.run(["setup", "status", "--json"])).flatMap { CLI.decode(SetupStatus.self, from: $0) } : reply?.status
            DispatchQueue.main.async { self.finishRun(reply: reply, status: refreshed, raw: out) }
        }
    }

    private func finishRun(reply: ApplyReply?, status: SetupStatus?, raw: CLI.Output?) {
        logText = raw.map { $0.out + $0.err } ?? ""
        detailsView.string = logText
        guard let status else { return fail("Something did not work.", details: logText) }
        self.status = status
        show(status, afterRun: true)
        let errors = reply?.errors ?? [:]
        if !errors.isEmpty {
            if errors["cli"] != nil { terminalRow.set(mark: .failed) }
            if errors["claudeSetup"] != nil { connectRow.set(mark: .failed) }
            let text = errors.values.joined(separator: "\n")
            detailsView.string = text + "\n" + logText
            if looksBlocked(text) { blockedHelp.isHidden = false; blockedButton.isHidden = false }
            return fail("Something did not work. Please try again. If it keeps happening, open the details and send them to us.", details: nil)
        }
        if status.claude.found {
            say("All set. claude-manager is ready.")
            primary.title = "Done"
        } else {
            say("Claude Code is not on this Mac yet. It is the assistant claude-manager works with, so you will want it. The button below installs it for you in Terminal.")
            primary.title = "Check again"
        }
        primary.isEnabled = true
        relayout()
    }

    /// macOS killed or refused the program: its message names the check that failed.
    private func looksBlocked(_ text: String) -> Bool {
        ["exited 137", "exited -9", "Killed", "not verified", "damaged", "cannot be opened"].contains { text.contains($0) }
    }

    private func fail(_ text: String, details: String?) {
        if let details { detailsView.string = details }
        say(text)
        primary.title = "Try again"
        primary.isEnabled = true
        relayout()
    }

    private func say(_ text: String) {
        message.stringValue = text
        message.isHidden = false
    }

    @objc private func installClaudeCode() {
        guard let claude = status?.claude else { return }
        let file = URL(fileURLWithPath: NSTemporaryDirectory()).appendingPathComponent("install-claude-code.command")
        let script = "#!/bin/zsh\n\(claude.installCommand)\necho\necho \"All done. You can close this window and go back to claude-manager.\"\n"
        do {
            try script.write(to: file, atomically: true, encoding: .utf8)
            try FileManager.default.setAttributes([.posixPermissions: 0o755], ofItemAtPath: file.path)
            NSWorkspace.shared.open(file) // Terminal runs it; no permission prompt
            say("Terminal is installing Claude Code. When it says it is done, come back and press Check again.")
        } catch {
            detailsView.string = "Could not prepare the installer: \(error.localizedDescription)\nYou can paste this into Terminal yourself:\n\(claude.installCommand)"
            if let page = URL(string: claude.installPage) { NSWorkspace.shared.open(page) }
            say("We opened the Claude Code page in your browser. It shows how to install it.")
        }
        primary.title = "Check again"
        primary.isEnabled = true
    }

    private func refreshAfterInstall() {
        primary.isEnabled = false
        primary.title = "Checking…"
        DispatchQueue.global(qos: .userInitiated).async {
            let status = (try? CLI.run(["setup", "status", "--json"])).flatMap { CLI.decode(SetupStatus.self, from: $0) }
            DispatchQueue.main.async {
                if let status { self.status = status; self.show(status, afterRun: true) }
                let found = status?.claude.found == true
                self.say(found ? "All set. claude-manager is ready." : "Claude Code is still not found. Finish the install in Terminal, then press Check again.")
                self.primary.title = found ? "Done" : "Check again"
                self.primary.isEnabled = true
            }
        }
    }

    @objc private func openSecurity() { if let url = URL(string: Self.securityPane) { NSWorkspace.shared.open(url) } }
    @objc private func repairToggled() { UserDefaults.standard.set(repairBox.state == .on, forKey: Self.autoRepairKey) }
    @objc private func pickRadio(_ sender: NSButton) { useApp.state = sender === useApp ? .on : .off; keepMine.state = sender === keepMine ? .on : .off }
    @objc private func notNow() { UserDefaults.standard.set(true, forKey: Self.seenKey); close() }

    @objc private func toggleDetails() {
        detailsScroll.isHidden.toggle()
        detailsToggle.title = detailsScroll.isHidden ? "Show details" : "Hide details"
        relayout()
    }

    /// Saves a picture of the sheet (QA only, see AppDelegate.snapshotSetup).
    func snapshot(to path: String) {
        sheet.appearance = NSAppearance(named: .aqua) // a snapshot has no window behind it, so draw it in light colours
        sheet.backgroundColor = .windowBackgroundColor
        guard let view = sheet.contentView, let rep = view.bitmapImageRepForCachingDisplay(in: view.bounds) else { return }
        view.cacheDisplay(in: view.bounds, to: rep)
        // cacheDisplay leaves the background transparent: put the picture on the window colour.
        let flat = NSImage(size: view.bounds.size)
        flat.lockFocus()
        NSColor.windowBackgroundColor.setFill()
        NSRect(origin: .zero, size: view.bounds.size).fill()
        rep.draw(in: view.bounds)
        flat.unlockFocus()
        guard let tiff = flat.tiffRepresentation, let png = NSBitmapImageRep(data: tiff)?.representation(using: .png, properties: [:]) else { return }
        do { try png.write(to: URL(fileURLWithPath: path)) } catch { NSLog("claude-manager: could not save the snapshot: \(error.localizedDescription)") }
    }

    private func close() {
        parent.endSheet(sheet)
        sheet.orderOut(nil)
        onClose()
    }
}

private enum Mark { case idle, working, done, attention, failed }

/// One line of the sheet: a checkbox (the step's name), a gray detail line, and a mark on the right.
private final class StepRow {
    let check: NSButton
    let defaultDetail: String
    private let detail: NSTextField
    private let icon = NSImageView()
    private let spinner = NSProgressIndicator()
    let view: NSView

    init(title: String, detail text: String) {
        check = NSButton(checkboxWithTitle: title, target: nil, action: nil)
        check.state = .on
        check.font = .systemFont(ofSize: 14, weight: .medium)
        defaultDetail = text
        detail = NSTextField(wrappingLabelWithString: text)
        detail.textColor = .secondaryLabelColor
        detail.font = .systemFont(ofSize: 12)
        detail.preferredMaxLayoutWidth = 420
        spinner.style = .spinning
        spinner.controlSize = .small
        spinner.isDisplayedWhenStopped = false
        icon.widthAnchor.constraint(equalToConstant: 22).isActive = true
        icon.heightAnchor.constraint(equalToConstant: 22).isActive = true
        spinner.widthAnchor.constraint(equalToConstant: 22).isActive = true
        let text = NSStackView(views: [check, detail])
        text.orientation = .vertical
        text.alignment = .leading
        text.spacing = 2
        let marks = NSStackView(views: [icon, spinner])
        marks.orientation = .vertical
        let row = NSStackView(views: [marks, text])
        row.orientation = .horizontal
        row.alignment = .top
        row.spacing = 10
        view = row
        set(mark: .idle)
    }

    func setDetail(_ text: String) { detail.stringValue = text }

    func set(mark: Mark) {
        spinner.stopAnimation(nil)
        let (name, color, words): (String, NSColor, String)
        switch mark {
        case .idle: (name, color, words) = ("circle", .tertiaryLabelColor, "Not done yet")
        case .working: (name, color, words) = ("circle", .tertiaryLabelColor, "In progress")
        case .done: (name, color, words) = ("checkmark.circle.fill", .systemGreen, "Done")
        case .attention: (name, color, words) = ("exclamationmark.triangle.fill", .systemOrange, "Needs your attention")
        case .failed: (name, color, words) = ("xmark.circle.fill", .systemRed, "Did not work")
        }
        icon.image = NSImage(systemSymbolName: name, accessibilityDescription: words)
        icon.contentTintColor = color
        icon.isHidden = mark == .working
        if mark == .working { spinner.startAnimation(nil) }
        view.setAccessibilityLabel("\(check.title): \(words)")
    }
}
