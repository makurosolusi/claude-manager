import AppKit

/// Runs the pill and tells the host whether it can really be seen: without that the host opens no microphone.
final class Sign {
  private enum Kind: String { case on, note, off }

  private let view = PillView()
  private lazy var panel: PillPanel = {
    let panel = PillPanel(view: view)
    NotificationCenter.default.addObserver(forName: NSWindow.didChangeOcclusionStateNotification, object: panel, queue: .main) { [unowned self] _ in report() }
    NotificationCenter.default.addObserver(forName: NSApplication.didChangeScreenParametersNotification, object: nil, queue: .main) { [unowned self] _ in place() }
    return panel
  }()
  private var kind = Kind.off
  private var text = ""
  private var since: Date?
  private var clock: Timer?
  private var screen: NSNumber?
  private var owed = 0  // on/note lines not yet answered
  private var told = false  // the last answer sent
  var locked = false { didSet { report() } }

  init() {
    view.click = { [unowned self] in
      if kind == .on { say("{\"ev\":\"stop\"}") } else if kind == .note { say("{\"ev\":\"open\"}") }
    }
  }

  func apply(_ line: [String: Any]) {
    guard let next = (line["kind"] as? String).flatMap(Kind.init) else { return }
    let shown = kind != .off
    kind = next
    text = line["text"] as? String ?? ""
    since = next == .on ? since ?? Date() : nil
    tick()
    if next == .on && clock == nil {
      let timer = Timer(timeInterval: 0.2, repeats: true) { [unowned self] _ in tick() }
      RunLoop.main.add(timer, forMode: .common)
      clock = timer
    } else if next != .on {
      clock?.invalidate()
      clock = nil
    }
    if next == .off { panel.orderOut(nil); owed = 0; told = false; return }
    if !shown { screen = number(of: underMouse()) }
    place()
    panel.orderFrontRegardless()
    owed += 1
    report()
  }

  private func tick() {
    let time = since.map { start -> String in
      let all = max(0, Int(Date().timeIntervalSince(start))), h = all / 3600, m = all / 60 % 60, s = all % 60
      return h > 0 ? String(format: "%d:%02d:%02d", h, m, s) : String(format: "%d:%02d", m, s)
    }
    view.show(text: text, time: time)
    if kind != .off && panel.frame.width != view.width { place() }
  }

  private func report() {
    if kind == .off { return }
    if !locked && panel.occlusionState.contains(.visible) {
      if owed == 0 && !told { owed = 1 }  // back in sight
      for _ in 0..<owed { say("{\"ev\":\"sign\",\"on\":true}") }
      if owed > 0 { told = true; owed = 0 }
    } else if told {
      told = false
      say("{\"ev\":\"sign\",\"on\":false}")
    }
  }

  private func number(of screen: NSScreen?) -> NSNumber? { screen?.deviceDescription[NSDeviceDescriptionKey("NSScreenNumber")] as? NSNumber }
  private func underMouse() -> NSScreen? { NSScreen.screens.first { NSMouseInRect(NSEvent.mouseLocation, $0.frame, false) } ?? NSScreen.main }

  /// Top centre of its screen, under the menu bar and the notch.
  private func place() {
    if kind == .off { return }
    var found = NSScreen.screens.first { number(of: $0) == screen }
    if found == nil { found = underMouse(); screen = number(of: found) }
    guard let found else { return }
    let top = min(found.visibleFrame.maxY, found.frame.maxY - found.safeAreaInsets.top) - 8
    let width = view.width
    panel.setFrame(NSRect(x: (found.frame.midX - width / 2).rounded(), y: top - PillView.height, width: width, height: PillView.height), display: true)
  }
}
