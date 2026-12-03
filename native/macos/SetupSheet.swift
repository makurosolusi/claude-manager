// First-run setup sheet: three steps with checks, plain words, one main button. Everything is pre-selected, so a click on
// "Set up" is all it takes. The work itself is `claude-manager setup apply` (src/setup); this file only asks and shows.
import AppKit

/// Claude Code's official macOS installer and the page that documents it (https://code.claude.com/docs/en/setup).
/// Fixed here on purpose: the app never runs a command it was handed by another program.
private let claudeInstallCommand = "curl -fsSL https://claude.ai/install.sh | bash"
private let claudeInstallPage = "https://code.claude.com/docs/en/setup"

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
    private let keepMine = NSButton(radioButtonWithTitle: "The one I already have (recommended)", target: nil, action: nil)
    private let useApp = NSButton(radioButtonWithTitle: "The one from this app", target: nil, action: nil)
    private let choice = NSStackView()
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
    private var lastNotes: [String] = []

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
        keepMine.state = .on // the safe answer: an existing copy stays as it is
        for radio in [keepMine, useApp] { radio.target = self; radio.action = #selector(pickRadio(_:)) }
        let question = Self.label("Another copy of claude-manager is already on this Mac. Which one should Terminal use?", bold: true)
        for v in [question, keepMine, useApp] { choice.addArrangedSubview(v) }
        choice.orientation = .vertical
        choice.alignment = .leading
        choice.spacing = 6
        choice.isHidden = true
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
        for v in [message, blockedHelp, blockedButton, installClaude] { v.isHidden = true }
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
                self.show(status, notes: [], afterRun: false)
                self.primary.isEnabled = true
            }
        }
    }

    /// Row state comes only from what `setup` reported: its status, and (after a run) the notes of that run.
    private func show(_ s: SetupStatus, notes: [String], afterRun: Bool) {
        let kept = notes.contains { $0.contains("left alone") }
        switch s.cli.state {
        case "ok": terminalRow.showResult(.done, "Done.")
        case "conflict" where afterRun && kept: terminalRow.showResult(.done, "Keeping the copy you already have.")
        case "blocked": terminalRow.showResult(.attention, "Something else on your Mac already uses that name, so we left it alone.")
        default: if afterRun { terminalRow.showResult(.attention, "This did not finish. You can try again.") } else { terminalRow.showPending() }
        }
        if s.claudeSetup.state == "ok" { connectRow.showResult(.done, "Done.") } else if afterRun { connectRow.showResult(.attention, "This did not finish. You can try again.") } else { connectRow.showPending() }
        if s.claude.found { claudeRow.showResult(.done, "Claude Code is installed.") } else if afterRun { claudeRow.showResult(.attention, "Claude Code was not found on this Mac yet.") } else { claudeRow.showPending() }
        choice.isHidden = !(s.cli.state == "conflict" && !afterRun)
        installClaude.isHidden = !(afterRun && !s.claude.found)
        relayout()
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
        let doCli = terminalRow.wantsRun, doConnect = connectRow.wantsRun
        var args = ["setup", "apply", "--json"]
        if doCli && !doConnect { args.append("--cli") }
        if doConnect && !doCli { args.append("--claude-setup") }
        if doCli && useApp.state == .on && !choice.isHidden { args.append("--replace") }
        primary.isEnabled = false
        primary.title = "Setting up…"
        for v in [message, blockedHelp, blockedButton] { v.isHidden = true }
        choice.isHidden = true
        if doCli { terminalRow.showWorking() }
        if doConnect { connectRow.showWorking() }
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
        lastNotes = reply?.notes ?? []
        show(status, notes: lastNotes, afterRun: true)
        let errors = reply?.errors ?? [:]
        if !errors.isEmpty {
            if errors["cli"] != nil { terminalRow.showResult(.failed, "That did not work.") }
            if errors["claudeSetup"] != nil { connectRow.showResult(.failed, "That did not work.") }
            let text = errors.values.joined(separator: "\n")
            detailsView.string = text + "\n" + logText
            if looksBlocked(text) { blockedHelp.isHidden = false; blockedButton.isHidden = false }
            return fail("Something did not work. Please try again. If it keeps happening, open the details and send them to us.", details: nil)
        }
        if status.claude.found {
            say("All set. claude-manager is ready.")
            primary.title = "Done"
        } else if claudeRow.offeredInstall {
            say("Claude Code is not on this Mac yet. It is the assistant claude-manager works with, so you will want it. The button below installs it for you in Terminal.")
            primary.title = "Check again"
        } else {
            installClaude.isHidden = true
            say("All set. You can install Claude Code later from the claude-manager menu.")
            primary.title = "Done"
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
        let file = URL(fileURLWithPath: NSTemporaryDirectory()).appendingPathComponent("install-claude-code.command")
        let script = "#!/bin/zsh\n\(claudeInstallCommand)\necho\necho \"All done. You can close this window and go back to claude-manager.\"\n"
        do {
            try script.write(to: file, atomically: true, encoding: .utf8)
            try FileManager.default.setAttributes([.posixPermissions: 0o755], ofItemAtPath: file.path)
            NSWorkspace.shared.open(file) // Terminal runs it; no permission prompt
            say("Terminal is installing Claude Code. When it says it is done, come back and press Check again.")
        } catch {
            detailsView.string = "Could not prepare the installer: \(error.localizedDescription)\nYou can paste this into Terminal yourself:\n\(claudeInstallCommand)"
            if let page = URL(string: claudeInstallPage) { NSWorkspace.shared.open(page) }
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
                if let status { self.status = status; self.show(status, notes: self.lastNotes, afterRun: true) }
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

    #if CM_DEBUG_SNAPSHOT
    /// Saves a picture of the sheet (debug builds only: `bun run build:native --debug-snapshot`, see AppDelegate.snapshotSetup).
    func snapshot(to path: String) {
        sheet.appearance = NSAppearance(named: .aqua) // a snapshot has no window behind it, so draw it in light colours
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
    #endif

    private func close() {
        parent.endSheet(sheet)
        sheet.orderOut(nil)
        onClose()
    }
}

private enum Mark { case done, attention, failed }

/// One line of the sheet with one control: a checkbox while the step is still to do (disabled while it runs), a mark
/// (check, warning or cross) once it is decided. A gray detail line sits under the title.
private final class StepRow {
    private let check = NSButton(checkboxWithTitle: "", target: nil, action: nil)
    private let icon = NSImageView()
    private let title: NSTextField
    private let detail: NSTextField
    private let spinner = NSProgressIndicator()
    private let defaultDetail: String
    private let name: String
    private var mark: Mark?
    let view: NSView

    init(title text: String, detail detailText: String) {
        name = text
        defaultDetail = detailText
        title = NSTextField(labelWithString: text)
        title.font = .systemFont(ofSize: 14, weight: .medium)
        detail = NSTextField(wrappingLabelWithString: detailText)
        detail.textColor = .secondaryLabelColor
        detail.font = .systemFont(ofSize: 12)
        detail.preferredMaxLayoutWidth = 420
        check.state = .on
        check.setAccessibilityLabel(text)
        spinner.style = .spinning
        spinner.controlSize = .small
        spinner.isDisplayedWhenStopped = false
        let lead = NSStackView(views: [check, icon])
        lead.orientation = .vertical
        lead.widthAnchor.constraint(equalToConstant: 22).isActive = true
        icon.widthAnchor.constraint(equalToConstant: 22).isActive = true
        icon.heightAnchor.constraint(equalToConstant: 22).isActive = true
        let titleLine = NSStackView(views: [title, spinner])
        titleLine.spacing = 8
        let words = NSStackView(views: [titleLine, detail])
        words.orientation = .vertical
        words.alignment = .leading
        words.spacing = 2
        let row = NSStackView(views: [lead, words])
        row.alignment = .top
        row.spacing = 10
        view = row
        // Clicking the title toggles the checkbox, like a checkbox with its own title.
        title.addGestureRecognizer(NSClickGestureRecognizer(target: self, action: #selector(toggle)))
        showPending()
    }

    @objc private func toggle() { if !check.isHidden && check.isEnabled { check.state = check.state == .on ? .off : .on } }

    /// Still to do: the checkbox, on.
    func showPending() {
        mark = nil
        check.isHidden = false
        check.isEnabled = true
        icon.isHidden = true
        spinner.stopAnimation(nil)
        detail.stringValue = defaultDetail
        view.setAccessibilityLabel(name)
    }

    /// Running: the checkbox stays but cannot be changed.
    func showWorking() {
        check.isEnabled = false
        spinner.startAnimation(nil)
    }

    func showResult(_ result: Mark, _ text: String) {
        mark = result
        spinner.stopAnimation(nil)
        check.isHidden = true
        icon.isHidden = false
        let (symbol, color, words): (String, NSColor, String)
        switch result {
        case .done: (symbol, color, words) = ("checkmark.circle.fill", .systemGreen, "Done")
        case .attention: (symbol, color, words) = ("exclamationmark.triangle.fill", .systemOrange, "Needs your attention")
        case .failed: (symbol, color, words) = ("xmark.circle.fill", .systemRed, "Did not work")
        }
        icon.image = NSImage(systemSymbolName: symbol, accessibilityDescription: words)
        icon.contentTintColor = color
        detail.stringValue = text
        view.setAccessibilityLabel("\(name): \(words). \(text)")
    }

    /// The step should run now: still checked, or it failed last time and the person pressed Try again.
    var wantsRun: Bool { (!check.isHidden && check.state == .on) || mark == .failed }

    /// The person left "make sure Claude Code is installed" checked, so a missing Claude Code gets the install button.
    var offeredInstall: Bool { check.state == .on }
}
