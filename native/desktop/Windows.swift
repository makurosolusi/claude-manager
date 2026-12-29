// Moving, sizing, putting away and closing the window that was judged. Written through Accessibility, so no pointer moves, and read back.
import AppKit

private let moveMax = 20_000, sizes = 100...10_000 // MOVE_MAX, SIZE_MIN and SIZE_MAX in src/desktop/desktop.gate.ts

/// `badWindow` in the same file, with its sentences.
enum WindowOp: Equatable {
  case move(CGPoint), size(CGSize), fill, left, right, min, full, close

  init(_ v: Json) throws {
    let op = v["op"] as? String ?? "", simple: [String: WindowOp] = ["fill": .fill, "left": .left, "right": .right, "min": .min, "full": .full, "close": .close]
    guard op == "move" || op == "size" || simple[op] != nil else { throw bad("A window takes move, size, fill, left, right, min, full or close.") }
    guard (op == "move" || v["x"] == nil && v["y"] == nil) && (op == "size" || v["w"] == nil && v["h"] == nil) else { throw bad("Only move takes x,y and only size a width and height.") }
    if op == "move" {
      guard let x = integer(v["x"]), let y = integer(v["y"]), abs(x) <= moveMax, abs(y) <= moveMax else { throw bad("A window is moved to x,y from -\(moveMax) to \(moveMax): window move 0,40") }
      self = .move(CGPoint(x: x, y: y))
    } else if op == "size" {
      guard let w = integer(v["w"]), let h = integer(v["h"]), sizes.contains(w), sizes.contains(h) else { throw bad("A window is \(sizes.lowerBound) to \(sizes.upperBound) points wide and high: window size 900x700") }
      self = .size(CGSize(width: w, height: h))
    } else { self = simple[op]! }
  }
}

/// `Probe.target` of a window itself. The question to the owner shows its picture, so it has no name here.
func windowTarget(_ e: Element, _ title: String, secure: Bool) -> Json {
  ["role": e.role, "subrole": e.subrole, "name": "", "help": "", "row": [], "context": [title], "secure": secure, "trash": false]
}

/// `holds`: where the window lies in the end. `asks`: what its program wants to know before it closes the window; nothing there is pressed.
struct WindowResult { let verdict: Verdict; var holds: CGRect?, asks: Json? }

/// Programs round a frame, so two points off are the same. The rule asks for less than this.
private let offBy = 2.01
private let standsNs: UInt64 = 200_000_000, moveNs: UInt64 = 2_000_000_000, closeNs: UInt64 = 3_000_000_000
private let askWords = 500, askButtons = 8

final class WindowStep {
  private let window: AXUIElement, id: CGWindowID, pid: pid_t, calls: PlaceCalls, check: () throws -> Void
  /// Something went out to the program.
  private(set) var began = false
  init(_ window: AXUIElement, id: CGWindowID, pid: pid_t, _ calls: PlaceCalls, check: @escaping () throws -> Void) {
    self.window = window; self.id = id; self.pid = pid; self.calls = calls; self.check = check
  }

  func run(_ op: WindowOp) throws -> WindowResult {
    switch op {
    case .close: return try close()
    case .min: return try turn(kAXMinimizedAttribute, "This window cannot be minimised.")
    case .full: return try turn("AXFullScreen", "This window cannot fill the whole screen.")
    default: return try place(op)
    }
  }

  /// The one rule for a number that a window is to hold.
  private func judged(_ pairs: [(want: Double, held: Double?)], within: Double? = nil) -> Verdict {
    let all = pairs.map { want, held in
      var now = Witness()
      now.shown = held.map { .number($0, min: nil, max: nil) }; now.step = within
      return judge(.goal(.value(.number(want))), Witness(), now, left: true, proven: { _ in false })
    }
    return all.first { $0 == .other } ?? all.first { $0 == .sent } ?? .done(.goal)
  }

  private func place(_ op: WindowOp) throws -> WindowResult {
    guard let old = calls.frame(window) else { throw changed }
    var to = old
    switch op {
    case let .move(p): to.origin = p
    case let .size(s): to.size = s
    default:
      guard let display = Display.of(old, in: calls.displays()) else { throw Refused(.locked, "No display is on.") }
      to = calls.free(display)
      if op != .fill { to.size.width = (to.width / 2).rounded(.down) }
      if op == .right { to.origin.x += to.width }
    }
    var origin = to.origin, size = to.size
    let sized = AXValueCreate(.cgSize, &size), placed = AXValueCreate(.cgPoint, &origin)
    // A program keeps a window on its display, so a size can move it, and one that is too wide for the new place has to go there first.
    if op == .move(to.origin) { try write(kAXPositionAttribute, placed) } else {
      if to.origin != old.origin { try write(kAXPositionAttribute, placed) }
      try write(kAXSizeAttribute, sized)
      if case .size = op {} else { try write(kAXPositionAttribute, placed) }
    }
    let now = try stillFrame()
    var pairs: [(want: Double, held: Double?)] = []
    if case .size = op {} else { pairs += [(to.minX, now.map { $0.minX }), (to.minY, now.map { $0.minY })] }
    if case .move = op {} else { pairs += [(to.width, now.map { $0.width }), (to.height, now.map { $0.height })] }
    return WindowResult(verdict: judged(pairs, within: offBy), holds: now)
  }

  /// What it did is read afterwards, whatever the program answers.
  private func write(_ name: String, _ v: AnyObject?) throws {
    guard let v else { return }
    try check(); began = true
    _ = calls.set(window, name, v)
  }

  /// Its frame once it does not change any more; nil when it cannot be read, or never stands.
  private func stillFrame() throws -> CGRect? {
    let end = nowNs() + moveNs
    var last = calls.frame(window), since = nowNs()
    while nowNs() < end {
      try pause(30, check)
      let now = calls.frame(window)
      if now != last { last = now; since = nowNs() } else if nowNs() - since >= standsNs { return now }
    }
    return nil
  }

  private func turn(_ name: String, _ cannot: String) throws -> WindowResult {
    func isOn() -> Bool? { boolean(calls.value(window, name)) }
    guard let was = isOn() else { throw Refused(.disabled, cannot) }
    if !was { try write(name, kCFBooleanTrue) }
    let end = nowNs() + moveNs
    while isOn() != true, nowNs() < end { try pause(30, check) }
    return WindowResult(verdict: judged([(1, isOn().map { $0 ? 1 : 0 })]))
  }

  // MARK: close

  private func close() throws -> WindowResult {
    guard let button = axElement(calls.value(window, kAXCloseButtonAttribute)), boolean(calls.value(button, kAXEnabledAttribute)) != false else { throw Refused(.disabled, "This window cannot be closed.") }
    let before = questions(), old = Witness(calls.drawn(), id, pid)
    try check(); began = true
    _ = calls.press(button, kAXPressAction)
    let end = nowNs() + closeNs
    while true {
      var now = Witness(calls.drawn(), id, pid)
      now.windows = nil // another window of the program says nothing about this one
      let verdict = judge(.press, old, now, left: true, proven: { _ in false })
      if verdict != .sent { return WindowResult(verdict: verdict) }
      if let new = questions().first(where: { q in !before.contains { CFEqual($0, q) } }), let asks = asked(new, pid, calls) { return WindowResult(verdict: .sent, asks: asks) }
      guard nowNs() < end else { return WindowResult(verdict: verdict) }
      try pause(50, check)
    }
  }
  private func questions() -> [AXUIElement] { questionsOf(window, pid, calls) }
}

// MARK: what a program asks

func sheets(of window: AXUIElement, _ calls: PlaceCalls) -> [AXUIElement] {
  axElements(calls.value(window, kAXChildrenAttribute)).filter { calls.value($0, kAXRoleAttribute) as? String == kAXSheetRole }
}
/// The sheets of this window, and the dialogs of its program.
func questionsOf(_ window: AXUIElement, _ pid: pid_t, _ calls: PlaceCalls) -> [AXUIElement] {
  let dialogs = axElements(calls.value(AXUIElementCreateApplication(pid), kAXWindowsAttribute)).filter {
    boolean(calls.value($0, kAXModalAttribute)) == true || [kAXDialogSubrole, kAXSystemDialogSubrole].contains(calls.value($0, kAXSubroleAttribute) as? String ?? "")
  }
  return sheets(of: window, calls) + dialogs
}
/// Its words and buttons. Nil while nothing can be read in it yet, and for one that agents may not touch.
func asked(_ question: AXUIElement, _ pid: pid_t, _ calls: PlaceCalls) -> Json? {
  if calls.never(pid, "", [calls.value(question, kAXTitleAttribute) as? String ?? ""]) { return nil }
  var words: [String] = [], buttons: [String] = []
  walk([question], limit: 300, ms: 400, listing: Listing(.inView, calls.tree)) { e in
    let name = e.role == kAXButtonRole ? e.name() : e.isText ? clean(calls.value(e.el, kAXValueAttribute) as? String ?? "") : ""
    if !name.isEmpty { if e.role == kAXButtonRole { buttons.append(name) } else { words.append(name) } }
    return true
  }
  return buttons.isEmpty ? nil : ["text": clean(words.joined(separator: " "), max: askWords), "buttons": Array(buttons.prefix(askButtons))]
}

/// What the menu bar and the Dock leave free of a display. AppKit counts from the bottom of the first one.
func freeArea(_ display: Display) -> CGRect {
  onMain {
    let all = NSScreen.screens
    guard let screen = all.first(where: { ($0.deviceDescription[NSDeviceDescriptionKey("NSScreenNumber")] as? NSNumber)?.uint32Value == display.id }), let first = all.first else { return display.frame }
    let f = screen.visibleFrame
    return CGRect(x: f.minX, y: first.frame.maxY - f.maxY, width: f.width, height: f.height)
  }
}
