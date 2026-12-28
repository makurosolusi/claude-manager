// Steps in one window that need not be in front. Everything that judges a step is the same as for the window in front; only what
// sends it is another one (BehindEngine.swift).
import AppKit

/// BEHIND_ONLY in src/desktop/desktop.gate.ts, which says it before the first step.
private let frontOnly = bad("This works only in the window in front. Leave out --behind.")
/// CLIPBOARD_BEHIND in the same file.
let clipboardOnly = bad("The clipboard is the owner's. From behind, put text in with fill or type, and read with see.")
let clipboardKeys: Set<String> = ["c", "x", "v"]

/// The one window a list works in.
struct Pin { let pid: pid_t, windowId: CGWindowID }

/// The menu item of a shortcut. `ofMacOS`: it stands in the Apple menu, which is the same in every program.
struct Command { let el: AXUIElement, title: String, enabled: Bool, ofMacOS: Bool }

/// The element that was judged. `web`: it surely lies in a web page. `command`: what a shortcut was judged by.
struct Aim {
  let pid: pid_t, window: CGWindowID, role: String, web: Bool, el: AXUIElement
  var command: Command?
}

/// `scroll` is in points; down and right are positive.
enum Deed {
  case press, menu, fill(String), type(String), key(Chord), scroll(dx: Double, dy: Double)

  init(_ act: Act) throws {
    if case .px? = act.at { throw frontOnly }
    guard act.count == 1, act.hold.isEmpty else { throw frontOnly }
    switch act.verb {
    case .click: self = act.right ? .menu : .press
    case .fill: self = .fill(act.text)
    case .type: self = .type(act.text)
    case .key:
      guard let c = act.chord else { throw bad("Unknown key.") }
      if clipboardKeys.contains(c.key), c.flags.contains(.maskCommand) { throw clipboardOnly }
      self = .key(c)
    case .scroll: self = .scroll(dx: act.dx, dy: act.dy)
    case .drag, .hover, .draw: throw frontOnly
    }
  }
}

/// Sends single steps to a window that need not be in front. `send` belongs to the work queue, `cancel` to any thread. The tests have a stand-in.
protocol Background: AnyObject {
  /// Final: nothing goes out once this has returned, and a `send` under way ends.
  func cancel()
  /// Once and never again; the step is over when this returns. `still` looks whether the target is what was judged: before each part, and every 40 ms
  /// while text goes out. `may` asks the brake, right before every single thing that goes out. False: it went out, but the program did not confirm it.
  func send(_ deed: Deed, to aim: Aim, still: () throws -> Void, may: @escaping () throws -> Void, deadlineNs: UInt64) throws -> Bool
}

/// The window of a running program that a list is to work in. Opens and raises nothing.
func windowOf(program name: String) throws -> Pin {
  let want = plainName(name), all = runningApps().filter { plainName($0.localizedName ?? "") == want || $0.bundleIdentifier?.lowercased() == want }
  let shown = clean(name, max: 100)
  guard !all.isEmpty else { throw bad("\"\(shown)\" is not running.") }
  guard all.allSatisfy({ !isNever(pid: $0.processIdentifier, owner: $0.localizedName ?? "", title: "") }) else { throw neverTouch }
  let open = windows(), pins = try answered { all.compactMap { app -> Pin? in
    let pid = app.processIdentifier, root = AXUIElementCreateApplication(pid)
    guard let w = axElement(axValue(root, kAXMainWindowAttribute)) ?? axElement(axValue(root, kAXFocusedWindowAttribute)), let f = axFrame(w) else { return nil }
    // Two can lie on the same place: then the title tells, and else nothing does.
    let there = open.filter { $0.pid == pid && near($0.frame, f) }, title = axValue(w, kAXTitleAttribute) as? String ?? ""
    return (there.count < 2 ? there.first : only(there) { $0.title == title }).map { Pin(pid: pid, windowId: $0.id) }
  } }
  guard let pin = pins.first else { throw bad("\"\(shown)\" has no window on the screen.") }
  guard pins.count == 1 else { throw bad("More than one \"\(shown)\" is running.") }
  return pin
}
