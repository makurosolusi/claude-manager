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
private let closeNs: UInt64 = 3_000_000_000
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

  /// The one rule for the numbers that a window is to hold. `old`: before anything went out.
  private func judged(_ want: [Double], from old: [Double], within: Double = offBy, _ held: () -> [Double]?) throws -> Verdict {
    try settled(from: old, now: nowNs, sleep: { try pause(30, check) }, wanted: { zip(want, $0).allSatisfy { abs($0 - $1) < within } }, look: held).verdict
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
    /// Only what was asked for: a program may move a window that it makes larger.
    func asked(_ f: CGRect) -> [Double] {
      switch op {
      case .move: return [f.minX, f.minY]
      case .size: return [f.width, f.height]
      default: return [f.minX, f.minY, f.width, f.height]
      }
    }
    var now: CGRect?
    let verdict = try judged(asked(to), from: asked(old)) { now = calls.frame(window); return now.map(asked) }
    return WindowResult(verdict: verdict, holds: now)
  }

  /// What it did is read afterwards, whatever the program answers.
  private func write(_ name: String, _ v: AnyObject?) throws {
    guard let v else { return }
    try check(); began = true
    _ = calls.set(window, name, v)
  }

  private func turn(_ name: String, _ cannot: String) throws -> WindowResult {
    func isOn() -> Double? { boolean(calls.value(window, name)).map { $0 ? 1 : 0 } }
    guard let was = isOn() else { throw Refused(.disabled, cannot) }
    if was == 0 { try write(name, kCFBooleanTrue) }
    return WindowResult(verdict: try judged([1], from: [was], within: 0.5) { isOn().map { [$0] } })
  }

  // MARK: close

  private func close() throws -> WindowResult {
    guard let button = axElement(calls.value(window, kAXCloseButtonAttribute)), boolean(calls.value(button, kAXEnabledAttribute)) != false else { throw Refused(.disabled, "This window cannot be closed.") }
    let before = questions()
    var old = Witness(), now = Witness() // another window of the program says nothing about this one
    func isThere() -> Bool? { calls.isThere(id, pid, window) { calls.names(window, pid) } }
    old.windowThere = isThere() ?? true // its button was just read, so without an answer it is there
    try check(); began = true
    _ = calls.press(button, kAXPressAction)
    let end = nowNs() + closeNs
    while true {
      now.windowThere = isThere() // the owner can have gone to another desktop meanwhile
      let verdict = judge(.press, old, now, left: true, proven: { _ in false })
      if verdict != .sent { return WindowResult(verdict: verdict) }
      if let new = questions().first(where: { q in !before.contains { CFEqual($0, q) } }), let asks = asked(new, pid, calls) { return WindowResult(verdict: .sent, asks: asks) }
      guard nowNs() < end else { return WindowResult(verdict: verdict) }
      try pause(50, check)
    }
  }
  private func questions() -> [AXUIElement] { questionsOf(window, pid, calls) }
}

// MARK: one window of several

extension Scene {
  /// The window that was chosen with its own sheets, menus, pop-ups and panels, without the program's other real windows and their sheets. The program is
  /// asked only when something of it lies there. From behind it must answer: a picture of two documents would be read as one. The window in front has no
  /// other real one over it, so there it stays as it is drawn.
  init(of front: Front, on display: CGRect, all: [Win], behind: Bool, _ calls: PlaceCalls = world.places) throws {
    func made(_ all: [Win]) -> Scene { Scene(front.id, frame: front.frame, display: display, all: all) }
    let seen = made(all)
    guard seen.windows.count > 1 else { self = seen; return }
    do {
      var others: [AXUIElement] = []
      let left = try withoutOthers(all, front.id, own: front.window, listed: {
        let named = axElements(calls.value(AXUIElementCreateApplication(front.host), kAXWindowsAttribute))
        others = named.filter { el in !CFEqual(el, front.window) && calls.frame(el).map { f in seen.windows.contains { near($0.frame, f) } } == true }
        return named.filter { CFEqual($0, front.window) } + others
      }, subrole: { calls.value($0, kAXSubroleAttribute) }, frame: calls.frame)
      let hung = try answered { others.flatMap { sheets(of: $0, calls) }.compactMap(calls.frame) }
      self = made(left.filter { w in w.id == front.id || !hung.contains { near($0, w.frame) } })
    } catch {
      if behind { throw error }
      self = seen
    }
  }
  /// Whether another window of the program, which the picture leaves out, lies over what it shows there: that one would get the press.
  func isCovered(_ p: CGPoint, in all: [Win]) -> Bool {
    guard let drawn = window(at: p) else { return false }
    return all.prefix { $0.id != drawn.id }.contains { $0.pid == drawn.pid && $0.frame.contains(p) }
  }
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
