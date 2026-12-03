// claude-manager.app entry point; the app itself is in AppDelegate.swift, the first-run setup in SetupSheet.swift.
import AppKit

let app = NSApplication.shared
let delegate = AppDelegate()
app.delegate = delegate
app.setActivationPolicy(.regular)
app.run()
