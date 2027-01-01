// Reads back what a fill, a set, a select and a check were to reach, and whether a window is there. Every other step is done once it went out.
import AppKit

/// How long a field is given for its text. A control has `reachMostNs`.
private let fillMostNs: UInt64 = 400_000_000

extension PlaceCalls {
  /// Whether a window that is not drawn may be there still, only on another desktop, hidden or minimised: that is not closed. So is one of which nobody
  /// says. `isNamed`: whether its program names it still, nil when that does not answer. A program that closes a window and keeps it does not, but neither
  /// does it name one on another desktop: so it is asked only where macOS answers for other windows that this one has no desktop.
  func isAway(_ id: CGWindowID, _ pid: pid_t, _ window: AXUIElement?, isNamed: () -> Bool?) -> Bool {
    let all = all()
    guard !all.isEmpty else { return true } // no answer: there is always some window
    guard all.contains(where: { $0.id == id && $0.pid == pid }) else { return false }
    // One that its program closed and holds on to has its desktop still. Only when that is shown now and macOS knows the window's element no more was it closed.
    let isClosed = !keeps(id) || isHere(id) && window.map(isOver) == true
    return !isClosed || !tellsDesktops() || isNamed() != false
  }
  /// Whether macOS answers at all which windows have a desktop.
  func tellsDesktops() -> Bool { drawn().contains { keeps($0.id) } }
  /// Nil when the program does not answer.
  func names(_ window: AXUIElement, _ pid: pid_t) -> Bool? {
    value(AXUIElementCreateApplication(pid), kAXWindowsAttribute).map { axElements($0).contains { CFEqual($0, window) } }
  }
  /// Nil while nobody says, and while it is away.
  func isThere(_ id: CGWindowID, _ pid: pid_t, _ window: AXUIElement, isNamed: () -> Bool?) -> Bool? {
    let drawn = drawn()
    if drawn.contains(where: { $0.id == id && $0.pid == pid }) { return true }
    return drawn.isEmpty || isAway(id, pid, window, isNamed: isNamed) ? nil : false
  }
}

/// `.invalidUIElement` once the element is gone.
func askRole(_ el: AXUIElement) -> (AXError, String?) {
  #if CM_TRIAL
  if let madeUp { let role = madeUp.value(el, kAXRoleAttribute) as? String; return (role == nil ? .invalidUIElement : .success, role) }
  #endif
  var v: CFTypeRef?
  let e = AXUIElementCopyAttributeValue(el, kAXRoleAttribute as CFString, &v)
  Late.note(e)
  return (e, v as? String)
}

/// One step with a value to reach. What it reads of texts is only compared and goes nowhere.
final class ReadBack {
  enum Want { case text(String), goal(Goal), on(Bool) }
  private enum Seen: Equatable { case shown(Shown), fits(Bool) }
  private let want: Want, el: AXUIElement?, read: (AXUIElement, _ attribute: String) -> AnyObject?, fresh: () -> Void
  private var before: Seen?
  /// How far the control was seen to go at once, and whether its time surely has seconds, as the engine tells after the step.
  var step: Double?, hasSeconds = false

  /// Made right before the step. `fresh`: has a program behind others tell its newest state.
  init(_ want: Want, of el: AXUIElement?, read: @escaping (AXUIElement, _ attribute: String) -> AnyObject? = axValue, fresh: @escaping () -> Void = {}) {
    self.want = want; self.el = el; self.read = read; self.fresh = fresh
    switch want {
    case .text: break // only what it shows afterwards counts
    case .goal: before = look()
    case .on: before = .fits(false) // the dashboard sends no click for a box that is right already
    }
  }

  /// `once`: the first look that shows the text is enough, since `stillFilled` takes the second one.
  func verdict(once: Bool = false, check: () throws -> Void) throws -> Verdict {
    var isText = false
    switch want {
    case .text: isText = true
    case .on: if let el, askRole(el).0 == .invalidUIElement { return .done(.targetGone) }
    case .goal: break
    }
    let verdict = try settled(from: before, already: once || before.map(isIt) == true, most: isText ? fillMostNs : reachMostNs, now: nowNs, sleep: { try pause(40, check) }, wanted: isIt) { fresh(); return look() }
    return verdict == .done(.goal) && isText ? .done(.text) : verdict
  }
  func isIn(_ other: ReadBack) -> Bool { el.flatMap { el in other.el.map { CFEqual($0, el) } } == true }
  /// The second look at a field that showed its text at `since`. One that is gone or gives no text is `sent`.
  func stillFilled(since: UInt64, check: () throws -> Void) throws -> Verdict {
    while nowNs() < since + reachNs { try pause(5, check) }
    fresh()
    return look().map(isIt).map { $0 ? .done(.text) : .other } ?? .sent
  }

  private func isIt(_ seen: Seen) -> Bool {
    switch (seen, want) {
    case let (.fits(isIt), _): return isIt
    case let (.shown(now), .goal(goal)): return stands(goal, now) == true
    default: return false
    }
  }
  private func stands(_ goal: Goal, _ now: Shown) -> Bool? {
    if case let .shown(old)? = before { return goal.stands(in: now, before: old, step: step) }
    return goal.stands(in: now, before: now, step: step)
  }
  /// Nil: it cannot be read, or does not tell.
  private func look() -> Seen? {
    guard let el else { return nil }
    switch want {
    case let .text(text):
      // Asked each time: a field can turn into one for passwords.
      guard read(el, kAXSubroleAttribute) as? String != kAXSecureTextFieldSubrole as String else { return nil }
      return sameText(read(el, kAXValueAttribute) as? String, text).map(Seen.fits)
    case let .on(on): return [0: false, 1: true][integer(read(el, kAXValueAttribute)) ?? -1].map { .fits($0 == on) }
    case let .goal(goal):
      guard let now = Control(el: el, read: read, hasSeconds: hasSeconds).shown(for: goal), stands(goal, now) != nil else { return nil }
      return .shown(now)
    }
  }
}
