// The hands: the only code that sends input. Every event is marked as ours, and before every one the brake is asked.
import AppKit

func mouseEvent(_ type: CGEventType, _ p: CGPoint, right: Bool = false, clicks: Int = 1, source: CGEventSource?) -> CGEvent? {
  let e = CGEvent(mouseEventSource: source, mouseType: type, mouseCursorPosition: p, mouseButton: right ? .right : .left)
  e?.setIntegerValueField(.eventSourceUserData, value: ourMark)
  if type != .mouseMoved { e?.setIntegerValueField(.mouseEventClickState, value: Int64(clicks)) }
  return e
}

/// What one or more key events carry: text, or a real key where text would not do.
enum Piece: Equatable { case text([UInt16], characters: Int), key(Int, characters: Int) }

/// Pieces of at most `limit` UTF-16 units (what one key event carries) that never cut a letter or an emoji.
/// Line breaks and tabs become their keys. `characters` counts Unicode code points, as the dashboard does.
func pieces(_ s: String, limit: Int = 20) -> [Piece] {
  var out: [Piece] = [], cur: [UInt16] = [], n = 0
  func flush() { if !cur.isEmpty { out.append(.text(cur, characters: n)); cur = []; n = 0 } }
  for ch in s {
    let scalars = ch.unicodeScalars
    if scalars.allSatisfy({ isLineBreak($0) }) { flush(); out.append(.key(36, characters: scalars.count)); continue } // "\r\n" is one
    if ch == "\t" { flush(); out.append(.key(48, characters: 1)); continue }
    if !cur.isEmpty && cur.count + ch.utf16.count > limit { flush() }
    if ch.utf16.count <= limit { cur += Array(ch.utf16); n += scalars.count; continue }
    // One letter with more marks on it than an event can carry: cut between its code points.
    for u in scalars { let units = Array(String(u).utf16); if cur.count + units.count > limit { flush() }; cur += units; n += 1 }
  }
  flush()
  return out
}

final class Hands {
  private let brake: Brake, held: Held, post: (CGEvent) -> Void
  /// Held while an event goes out, so a release from the tap can never fall between a check and the press after it.
  private let lock = NSRecursiveLock()
  private var pressed: (at: CGPoint, right: Bool)?
  private(set) var typed = 0
  private let source: CGEventSource? = {
    let s = CGEventSource(stateID: .combinedSessionState)
    // Without this macOS may ignore the owner's own mouse for a moment after each of our events.
    s?.localEventsSuppressionInterval = 0
    let all: CGEventFilterMask = [.permitLocalMouseEvents, .permitLocalKeyboardEvents, .permitSystemDefinedEvents]
    s?.setLocalEventsFilterDuringSuppressionState(all, state: .eventSuppressionStateSuppressionInterval)
    s?.setLocalEventsFilterDuringSuppressionState(all, state: .eventSuppressionStateRemoteMouseDrag)
    return s
  }()

  init(brake: Brake, held: Held, post: @escaping (CGEvent) -> Void) { self.brake = brake; self.held = held; self.post = post }

  /// Lets go of a held button, wherever the pointer is: always allowed, from any thread.
  func release() {
    lock.lock(); defer { lock.unlock() }
    guard let p = pressed else { return }
    if let e = mouseEvent(p.right ? .rightMouseUp : .leftMouseUp, p.at, right: p.right, source: source) { post(e) }
    pressed = nil
    held.clear()
  }

  /// Does the action. `again` looks at the whole target once more, `still` only at what can change while we work; both throw when it did.
  func perform(_ act: Act, at: CGPoint?, to: CGPoint?, run: Run, again: () throws -> Void, still: () throws -> Void) throws {
    typed = 0
    defer { release() }
    switch act.verb {
    case .click:
      guard let p = at else { throw Refused(.changed, "The target has no place on the screen.") }
      try mouse(.mouseMoved, p, run); try again()
      for n in 1...act.count { try press(p, right: act.right, clicks: n, run); try pause(20, run); try lift(p, clicks: n, run); if n < act.count { try pause(40, run) } }
    case .drag:
      guard let a = at, let b = to else { throw Refused(.changed, "The target has no place on the screen.") }
      try mouse(.mouseMoved, a, run); try again(); try press(a, right: false, clicks: 1, run)
      let steps = 25
      for i in 1...steps {
        let t = CGFloat(i) / CGFloat(steps)
        try pause(8, run)
        if i % 5 == 0 { try still() }
        try mouse(.leftMouseDragged, CGPoint(x: a.x + (b.x - a.x) * t, y: a.y + (b.y - a.y) * t), run)
      }
      try pause(20, run); try still(); try lift(b, clicks: 1, run)
    case .scroll:
      guard let p = at else { throw Refused(.changed, "The target has no place on the screen.") }
      try mouse(.mouseMoved, p, run); try again()
      // Positive numbers go down and right, as on a web page; macOS counts the other way.
      try send(run) { CGEvent(scrollWheelEvent2Source: source, units: .pixel, wheelCount: 2, wheel1: Int32(-act.dy), wheel2: Int32(-act.dx), wheel3: 0) }
    case .key:
      guard let c = act.chord else { throw bad("Unknown key.") }
      try key(c.code, c.flags, run)
    case .type: try type(act.text, run, still)
    }
  }

  private func type(_ text: String, _ run: Run, _ still: () throws -> Void) throws {
    let all = pieces(text), wait = max(1, min(10, 5_000 / max(1, all.count))) // 10 ms was measured to be safe; a long text must still end in time
    var looked = nowNs()
    for piece in all {
      if nowNs() - looked > 50_000_000 { try still(); looked = nowNs() }
      switch piece {
      case let .key(code, n):
        try key(CGKeyCode(code), [], run); typed += n
        looked = 0 // Tab or Enter may have moved us into a password field: look before the next letter
        if code == 48 { try pause(30, run) }
      case let .text(units, n): try key(0, [], run, text: units); typed += n
      }
      try pause(wait, run)
    }
  }

  // MARK: single events

  /// The brake is asked inside the lock: what it allows is sent before anything else can happen.
  private func send(_ run: Run, _ make: () -> CGEvent?) throws {
    lock.lock(); defer { lock.unlock() }
    try brake.check(run)
    guard let e = make() else { throw Refused(.helper, "macOS made no input event.") }
    e.setIntegerValueField(.eventSourceUserData, value: ourMark)
    post(e)
  }
  private func mouse(_ type: CGEventType, _ p: CGPoint, _ run: Run) throws {
    lock.lock(); defer { lock.unlock() }
    try send(run) { mouseEvent(type, p, source: source) }
    if pressed != nil { pressed?.at = p }
  }
  private func press(_ p: CGPoint, right: Bool, clicks: Int, _ run: Run) throws {
    lock.lock(); defer { lock.unlock() }
    try brake.check(run)
    // No note, no press: a button nobody would release is worse than a click that did not happen.
    do { try held.write(right: right, at: p) } catch { throw Refused(.helper, "held.json could not be written: \(error.localizedDescription)") }
    pressed = (p, right)
    try send(run) { mouseEvent(right ? .rightMouseDown : .leftMouseDown, p, right: right, clicks: clicks, source: source) }
  }
  private func lift(_ p: CGPoint, clicks: Int, _ run: Run) throws {
    lock.lock(); defer { lock.unlock() }
    guard let right = pressed?.right else { return }
    try send(run) { mouseEvent(right ? .rightMouseUp : .leftMouseUp, p, right: right, clicks: clicks, source: source) }
    pressed = nil
    held.clear()
  }
  /// Down and up belong together: nothing can stop us between them, so no key stays down.
  private func key(_ code: CGKeyCode, _ flags: CGEventFlags, _ run: Run, text: [UInt16]? = nil) throws {
    lock.lock(); defer { lock.unlock() }
    try brake.check(run)
    let both = [true, false].compactMap { CGEvent(keyboardEventSource: source, virtualKey: code, keyDown: $0) }
    guard both.count == 2 else { throw Refused(.helper, "macOS made no key event.") }
    for e in both {
      e.flags = flags // also clears a modifier the owner happens to hold
      e.setIntegerValueField(.eventSourceUserData, value: ourMark)
      if let text { e.keyboardSetUnicodeString(stringLength: text.count, unicodeString: text) }
      post(e)
    }
  }
  /// Waits, but notices a stop within a few milliseconds.
  private func pause(_ ms: Int, _ run: Run) throws {
    let end = nowNs() + UInt64(ms) * 1_000_000
    repeat { try brake.check(run); usleep(UInt32(min(ms, 2) * 1000)) } while nowNs() < end
  }
}
