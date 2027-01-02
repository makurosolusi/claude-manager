// Steps in one window that need not be in front. Everything that judges a step is the same as for the window in front; only what
// sends it is another one (BehindEngine.swift).
import AppKit

/// BEHIND_ONLY in src/desktop/desktop.gate.ts, which says it before the first step.
let frontOnly = bad("This works only in the window in front. Leave out --behind.")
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
  /// Only for a window in front: the pointer, for a control that ignores what is written into it.
  var hand: ((Hand) throws -> Void)?
  /// The menus its program has open now, front to back.
  var menus: () -> [AXUIElement] = { [] }
}

/// `scroll` is in points; down and right are positive. The last three are the same for a window in front.
enum Deed {
  case press, menu, fill(String), type(String), key(Chord, times: Int), scroll(dx: Double, dy: Double), goal(Goal), until(Named), choose([String])

  init(_ act: Act, front: Bool = false) throws {
    if case .px? = act.at, !front { throw frontOnly }
    guard act.count == 1, act.ms == nil, act.button != .middle, act.hold.isEmpty || front else { throw frontOnly }
    switch act.verb {
    case .click: self = act.button == .right ? .menu : .press
    case .fill: self = .fill(act.text)
    case .type: self = .type(act.text)
    case .key:
      guard let c = act.chord else { throw bad("Unknown key.") }
      if clipboardKeys.contains(c.key), c.flags.contains(.maskCommand) { throw clipboardOnly }
      self = .key(c, times: act.times)
    case .scroll: self = act.until.map(Deed.until) ?? act.goal.map(Deed.goal) ?? .scroll(dx: act.dx, dy: act.dy)
    case .set, .select, .pick:
      guard let goal = act.goal else { throw bad("The action has no goal.") }
      self = .goal(goal)
    case .choose: self = .choose(act.path)
    case .drag, .hover, .draw, .window, .file: throw frontOnly // a window is changed in Windows.swift
    case .clear: throw bad("Notifications are cleared in Clear.swift.")
    }
  }
}

/// Sends single steps to a window that need not be in front. `send` belongs to the work queue, `cancel` to any thread. The tests have a stand-in.
protocol Background: AnyObject {
  /// Final: nothing goes out once this has returned, and a `send` under way ends.
  func cancel()
  /// Once and never again; the step is over when this returns. `still` looks whether the target is what was judged: before each part, and every 40 ms
  /// while text goes out. `may` asks the brake, right before every single thing that goes out. False: the element was gone already, so the step
  /// itself never went out. Whether a value was reached is not said here (`ReadBack`).
  func send(_ deed: Deed, to aim: Aim, still: () throws -> Void, may: @escaping () throws -> Void, deadlineNs: UInt64) throws -> Bool
  /// Whether anything of the last step went out.
  var began: Bool { get }
  /// How many presses of a repeated key, or letters, surely went out in the last step. All of them only when `send` said true.
  var typed: Int { get }
  /// Whether the program answered the last step with an error, so that nobody knows what it did.
  var wasDoubted: Bool { get }
  /// How far the last control was seen to go at once.
  var step: Double? { get }
  /// Whether the seconds of the time that the last step set were seen to be filled.
  var hasSeconds: Bool { get }
}

private func appsNamed(_ name: String) -> [NSRunningApplication] {
  let want = plainName(name)
  return runningApps().filter { plainName($0.localizedName ?? "") == want || $0.bundleIdentifier?.lowercased() == want }
}
/// The window of a running program that a list is to work in. Opens and raises nothing.
func windowOf(program name: String) throws -> Pin {
  let all = appsNamed(name)
  let shown = clean(name, max: 100)
  guard !all.isEmpty else { throw bad("\"\(shown)\" is not running.") }
  guard all.allSatisfy({ !isNever(pid: $0.processIdentifier, owner: $0.localizedName ?? "", title: "") }) else { throw neverTouch }
  let open = windows(), pins = try answered { all.compactMap { app -> Pin? in
    let pid = app.processIdentifier, root = AXUIElementCreateApplication(pid)
    guard let w = axElement(axValue(root, kAXMainWindowAttribute)) ?? axElement(axValue(root, kAXFocusedWindowAttribute)) else {
      // A program that is not active names neither once its window was put away and came back.
      let named = axElements(axValue(root, kAXWindowsAttribute)).compactMap { w in axFrame(w).map { (frame: $0, title: axValue(w, kAXTitleAttribute) as? String ?? "") } }
      return frontmost(of: pid, drawn: open, named: named).map { Pin(pid: pid, windowId: $0.id) }
    }
    guard let f = axFrame(w) else { return nil }
    // Two can lie on the same place: then the title tells, and else nothing does.
    let there = open.filter { $0.pid == pid && near($0.frame, f) }, title = axValue(w, kAXTitleAttribute) as? String ?? ""
    return (there.count < 2 ? there.first : only(there) { $0.title == title }).map { Pin(pid: pid, windowId: $0.id) }
  } }
  guard let pin = pins.first else {
    let every = allWindows()
    let away = all.first { hasOnlyPutAway($0.processIdentifier, drawn: open, all: every, named: namedFrames($0.processIdentifier)) }
    if let away { throw putAway(away.localizedName ?? shown) }
    throw bad("\"\(shown)\" has no window on the screen.")
  }
  guard pins.count == 1 else { throw bad("More than one \"\(shown)\" is running.") }
  return pin
}

// MARK: a window that is put away

/// Minimised, hidden with its program, or on another desktop: the owner's choice, so the agent waits and nothing here brings it back.
func putAway(_ app: String) -> Refused {
  var no = Refused(.away, "The window is minimised, hidden or on another desktop.")
  no.app = app
  return no
}

private typealias Connection = @convention(c) () -> Int32
private typealias DesktopsOf = @convention(c) (Int32, Int32, CFArray) -> Unmanaged<CFArray>?
private func symbol<T>(_ name: String, _ type: T.Type) -> T? { dlsym(UnsafeMutableRawPointer(bitPattern: -2), name).map { unsafeBitCast($0, to: type) } } // -2: RTLD_DEFAULT
private let connection = symbol("CGSMainConnectionID", Connection.self), desktopsOf = symbol("CGSCopySpacesForWindows", DesktopsOf.self)
/// Whether macOS keeps a place for this window on any desktop. It does for one that is put away, and not for one that was closed: both can stay in the
/// list of windows. One that its program only took off the screen and holds on to, as AppKit does with an Open window, has its place still.
/// No public call tells. On a macOS without this one nothing counts as put away.
func hasDesktop(_ id: CGWindowID) -> Bool { isOnDesktop(id, 7) } // the ones shown now, the others, and those of programs in full screen
/// Whether that place is on a desktop that is shown now.
func isOnShownDesktop(_ id: CGWindowID) -> Bool { isOnDesktop(id, 5) }
private func isOnDesktop(_ id: CGWindowID, _ kinds: Int32) -> Bool {
  guard let connection, let desktopsOf else { return false }
  return ((desktopsOf(connection(), kinds, [NSNumber(value: id)] as CFArray)?.takeRetainedValue() as? [AnyObject]) ?? []).isEmpty == false
}

/// Whether a pinned window that is not drawn still exists. `all`: every window macOS lists.
func isPutAway(_ pin: Pin, all: [Win], hasDesktop: (CGWindowID) -> Bool = hasDesktop) -> Bool { all.contains { $0.id == pin.windowId && $0.pid == pin.pid } && hasDesktop(pin.windowId) }

/// What a request is about: the window, or the program while no window of it was found.
enum Pinned { case window(Pin), program(String) }

/// The name of the program when that window, or every window it has, is put away. Only macOS is asked: the program may be the one that does not answer.
func nameWhenPutAway(_ what: Pinned) -> String? {
  let drawn = windows(), all = allWindows()
  switch what {
  case .window(let pin):
    guard !drawn.contains(where: { $0.id == pin.windowId && $0.pid == pin.pid }), isPutAway(pin, all: all) else { return nil }
    return NSRunningApplication(processIdentifier: pin.pid)?.localizedName ?? ""
  case .program(let name):
    return appsNamed(name).first { hasOnlyPutAway($0.processIdentifier, drawn: drawn, all: all, named: []) }.map { $0.localizedName ?? clean(name, max: 100) }
  }
}

/// A program is busy while its window shrinks into the Dock, and macOS calls the window drawn until that has ended.
private let shrinkNs: UInt64 = 1_200_000_000, shrinkLookUs: UInt32 = 50_000
/// The refusal of a request about a window behind: `away` when that window went meanwhile, with what had been done until then.
func orPutAway(_ e: Refused, _ what: Pinned, isOver: () -> Bool) -> Refused {
  let silent = e.code == noAnswer.code && e.message == noAnswer.message
  guard silent || e.code == .changed else { return e }
  let end = nowNs() + shrinkNs
  while !isOver() {
    if let app = world.awayName(what) {
      var no = putAway(app)
      no.typed = e.typed; no.began = e.began
      return no
    }
    guard silent, nowNs() < end else { break }
    usleep(shrinkLookUs)
  }
  return e
}

/// Smaller ones are strips and hints that programs keep, not windows to work in.
let windowMin: CGFloat = 100
/// Whether nothing of this program is drawn, but a window of it is put away. `named`: the windows it tells of itself; it names none on another desktop.
func hasOnlyPutAway(_ pid: pid_t, drawn: [Win], all: [Win], named: [CGRect], hasDesktop: (CGWindowID) -> Bool = hasDesktop) -> Bool {
  guard ownWindows(pid, in: drawn).isEmpty else { return false }
  return ownWindows(pid, in: all).contains { w in (named.isEmpty || named.contains { near($0, w.frame) }) && hasDesktop(w.id) }
}
private func ownWindows(_ pid: pid_t, in list: [Win]) -> [Win] { list.filter { $0.pid == pid && $0.layer == 0 && min($0.frame.width, $0.frame.height) >= windowMin } }
/// The frontmost drawn window that the program names too. Of two it names on the same place, the title tells, as in Front.
func frontmost(of pid: pid_t, drawn: [Win], named: [(frame: CGRect, title: String)]) -> Win? {
  ownWindows(pid, in: drawn).first { w in
    let there = named.filter { near($0.frame, w.frame) }
    return there.count < 2 ? !there.isEmpty : only(there) { $0.title == w.title } != nil
  }
}
private func namedFrames(_ pid: pid_t) -> [CGRect] { axElements(axValue(AXUIElementCreateApplication(pid), kAXWindowsAttribute)).compactMap(axFrame) }
