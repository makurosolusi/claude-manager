// The hands: the only code that sends input. Every event is marked as ours, and before every one the brake is asked.
import AppKit

/// Marks an event as ours. A new one carries whatever modifier the owner happens to hold: only the wanted ones stay.
func stamp(_ e: CGEvent?, flags: CGEventFlags = []) -> CGEvent? {
  e?.setIntegerValueField(.eventSourceUserData, value: ourMark)
  e?.flags = flags
  return e
}
func mouseEvent(_ type: CGEventType, _ p: CGPoint, _ button: MouseButton = .left, clicks: Int = 1, flags: CGEventFlags = [], source: CGEventSource?) -> CGEvent? {
  let e = CGEvent(mouseEventSource: source, mouseType: type, mouseCursorPosition: p, mouseButton: button.number)
  if type != .mouseMoved {
    e?.setIntegerValueField(.mouseEventClickState, value: Int64(clicks))
    e?.setDoubleValueField(.mouseEventPressure, value: type == button.up ? 0 : 1) // as a real mouse does
  }
  return stamp(e, flags: flags)
}
/// `by`: how far it goes. Some programs read that instead of the place.
func dragEvent(_ p: CGPoint, by: (x: Int, y: Int), flags: CGEventFlags = [], source: CGEventSource?) -> CGEvent? {
  let e = mouseEvent(.leftMouseDragged, p, flags: flags, source: source)
  e?.setIntegerValueField(.mouseEventDeltaX, value: Int64(by.x)); e?.setIntegerValueField(.mouseEventDeltaY, value: Int64(by.y))
  return e
}
/// `again`: a repeat, as a held key makes them.
func keyEvent(_ code: CGKeyCode, down: Bool, again: Bool = false, flags: CGEventFlags = [], source: CGEventSource?) -> CGEvent? {
  let e = CGEvent(keyboardEventSource: source, virtualKey: code, keyDown: down)
  e?.setIntegerValueField(.keyboardEventAutorepeat, value: again ? 1 : 0)
  return stamp(e, flags: flags)
}

/// What a `fill` asks about its field.
struct Field {
  /// Whether it has the keyboard. Looks at passwords first, and throws when nothing may go on there.
  let ready: () throws -> Bool
}

/// The lines of a `draw`, in global points.
struct Pen {
  let lines: [[CGPoint]], gapMs: Int
  /// The look right before a press there: throws when a line may not start at this point.
  let start: (CGPoint) throws -> Void
}

/// Short sleeps that end on time. macOS puts those of `usleep` together to save power: 6 ms were measured to take 15.
private final class Nap {
  private let done = DispatchSemaphore(value: 0), timer = DispatchSource.makeTimerSource(flags: .strict, queue: .global(qos: .userInteractive))
  init() { timer.setEventHandler { [done] in done.signal() }; timer.resume() }
  func sleep(ns: UInt64) {
    #if CM_TRIAL
    if TrialClock.wait(ns) { return }
    #endif
    timer.schedule(deadline: .now() + .nanoseconds(Int(ns)), leeway: .nanoseconds(0)); done.wait()
  }
}

/// What one or more key events carry: text, or a real key where text would not do.
enum Piece: Equatable { case text([UInt16], characters: Int), key(Int, characters: Int) }

/// One letter or emoji each, as a keyboard sends them: Calculator and Chrome drop what else is in an event.
/// Line breaks and tabs become their keys. `characters` counts Unicode code points, as the dashboard does.
func pieces(_ s: String, limit: Int = 20) -> [Piece] {
  var out: [Piece] = []
  for ch in s {
    let scalars = ch.unicodeScalars
    if scalars.allSatisfy({ isLineBreak($0) }) { out.append(.key(36, characters: scalars.count)); continue } // "\r\n" is one
    if ch == "\t" { out.append(.key(48, characters: 1)); continue }
    var cur: [UInt16] = [], n = 0
    // With more marks on it than the `limit` UTF-16 units of an event, it is cut between its code points.
    for u in scalars { let units = Array(String(u).utf16); if cur.count + units.count > limit { out.append(.text(cur, characters: n)); cur = []; n = 0 }; cur += units; n += 1 }
    out.append(.text(cur, characters: n))
  }
  return out
}

/// Between two presses of the same key.
let timesGapMs = 30

final class Hands {
  private let brake: Brake, held: Held, renew: () -> Bool, post: (CGEvent) -> Void
  /// Held while an event goes out, so a release from the tap can never fall between a check and the press after it.
  private let lock = NSRecursiveLock()
  private var pressed: Down?
  /// Of the held button: where it is now, and how far that is from its start in whole pixels, as a mouse reports them.
  private var lies = CGPoint.zero, moved = (x: 0, y: 0)
  /// Of the last action: how much text or how many presses of a key went out, and whether a button or key did.
  private(set) var typed = 0, began = false
  private let source: CGEventSource? = {
    let s = CGEventSource(stateID: .combinedSessionState)
    // Without this macOS may ignore the owner's own mouse for a moment after each of our events.
    s?.localEventsSuppressionInterval = 0
    let all: CGEventFilterMask = [.permitLocalMouseEvents, .permitLocalKeyboardEvents, .permitSystemDefinedEvents]
    s?.setLocalEventsFilterDuringSuppressionState(all, state: .eventSuppressionStateSuppressionInterval)
    s?.setLocalEventsFilterDuringSuppressionState(all, state: .eventSuppressionStateRemoteMouseDrag)
    return s
  }()

  /// `renew` makes the event tap anew; false when macOS gives none.
  init(brake: Brake, held: Held, renew: @escaping () -> Bool, post: @escaping (CGEvent) -> Void) { self.brake = brake; self.held = held; self.renew = renew; self.post = post }

  /// Lets go of what is held: always allowed, from any thread. A drag goes back first, so nothing is dropped on what lies on its way.
  func release() {
    lock.lock(); defer { lock.unlock() }
    guard let down = pressed else { return }
    if case let .button(button, start, drag, _) = down, drag {
      if let e = dragged(to: start, flags: []) { post(e) }
      // Without the held keys: with Alt, a file dropped at its own place would become a copy.
      if let e = mouseEvent(button.up, start, button, source: source) { post(e) }
    } else if let e = up(down) { post(e) }
    pressed = nil
    held.clear()
  }
  private func up(_ down: Down, clicks: Int = 1) -> CGEvent? {
    switch down {
    case let .button(button, _, _, flags): return mouseEvent(button.up, lies, button, clicks: clicks, flags: flags, source: source)
    case let .key(code, flags): return keyEvent(code, down: false, flags: flags, source: source)
    }
  }
  /// The held button goes on to `p`. What is left over from whole pixels goes into the next event. Under the lock.
  private func dragged(to p: CGPoint, flags: CGEventFlags) -> CGEvent? {
    guard case let .button(_, start, _, _)? = pressed else { return nil }
    let whole = (x: Int((p.x - start.x).rounded()), y: Int((p.y - start.y).rounded())), by = (x: whole.x - moved.x, y: whole.y - moved.y)
    lies = p; moved = whole
    return dragEvent(p, by: by, flags: flags, source: source)
  }

  /// Does the action. `again` looks at the whole target once more, which is slow; `still` is the quick look right before a press or
  /// a key, and with true while a drag is under way; `waits` looks at the end of a drag that pauses over it. All throw when something changed.
  /// `restMs`: how long a drag stays over its end in any case. `comes`: for a target without a point, how its place comes out.
  func perform(_ act: Act, at: CGPoint?, to: CGPoint?, run: Run, again: () throws -> Void, still: (_ dragging: Bool) throws -> Void, waits: () throws -> Void = {}, restMs: Int = 0, field: Field? = nil, pen: Pen? = nil,
               comes: (at: Comes?, to: Comes?) = (nil, nil)) throws {
    typed = 0; began = false
    defer { release() }
    switch act.verb {
    case .hover:
      let p = try at ?? out(comes.at, run) { try prove($0, run) }
      try prove(p, run); try again()
    case .click, .fill:
      let p = try at ?? out(comes.at, run) { try prove($0, run) }
      try prove(p, run); try again()
      for n in 1...act.count {
        try still(false); try press(.button(act.button, at: p, drag: false, flags: act.hold), clicks: n, run)
        try pause(act.ms ?? 20, run); try lift(clicks: n, run)
        if n < act.count { try pause(40, run) }
      }
      if act.verb == .fill, let field { try fill(act.text, field, run) }
    case .drag:
      guard let first = to ?? comes.to?.edge else { throw noPlace }
      let a = try at ?? out(comes.at, run) { try prove($0, run) }
      try prove(a, run); try again(); try still(false); try press(.button(.left, at: a, drag: true, flags: act.hold), run)
      func go(_ a: CGPoint, _ b: CGPoint, steps: Int) throws {
        for i in 1...steps {
          let t = CGFloat(i) / CGFloat(steps)
          try pause(8, run)
          if i % 5 == 0 { try still(true) }
          try send(run) { dragged(to: CGPoint(x: a.x + (b.x - a.x) * t, y: a.y + (b.y - a.y) * t), flags: act.hold) }
        }
      }
      try go(a, first, steps: 25)
      if to == nil {
        let b = try out(comes.to, run) { p in try still(true); try send(run) { dragged(to: p, flags: act.hold) } }
        try go(first, b, steps: 10)
      }
      if act.pauseMs != nil || restMs > 0 {
        let ms = (act.pauseMs ?? 0) + restMs, over = nowNs() + UInt64(ms) * 1_000_000
        while nowNs() < over { try still(true); try waits(); try pause(min(40, ms), run) }
        try waits()
      }
      try pause(20, run); try still(true); try lift(run)
    case .draw:
      guard let pen else { throw Refused(.helper, "The drawing has no pen.") }
      for (n, line) in pen.lines.enumerated() {
        try prove(line[0], run)
        if n == 0 { try again() }
        try pen.start(line[0])
        try press(.button(.left, at: line[0], drag: false, flags: []), run); try pause(45, run)
        try draw(sentPoints(line), gapMs: pen.gapMs, still, run)
        try pause(35, run); try lift(run)
      }
    case .scroll:
      guard let p = at else { throw Refused(.changed, "The target has no place on the screen.") }
      try prove(p, run); try again(); try still(false)
      // Positive numbers go down and right, as on a web page; macOS counts the other way.
      try send(run) { stamp(CGEvent(scrollWheelEvent2Source: source, units: .pixel, wheelCount: 2, wheel1: Int32(-act.dy), wheel2: Int32(-act.dx), wheel3: 0), flags: act.hold) }
    case .key:
      guard let c = act.chord else { throw bad("Unknown key.") }
      try proveInPlace(run)
      if let ms = act.ms { try still(false); try hold(c, ms, run); return }
      for n in 0..<act.times {
        if n > 0 { try pause(timesGapMs, run) }
        try still(n > 0); try key(c.code, c.flags, run); typed += 1
      }
    case .type: try proveInPlace(run); try type(act.text, run, still)
    case .set, .select, .pick, .choose, .window, .file, .clear: throw Refused(.helper, "The engine does this, not the pointer.")
    }
  }

  private var noPlace: Refused { Refused(.changed, "The target has no place on the screen.") }
  /// Holds the pointer at the edge, as a hand does, until the place that hides there is out. Answers where the target lies then.
  private func out(_ comes: Comes?, _ run: Run, _ go: (CGPoint) throws -> Void) throws -> CGPoint {
    guard let comes else { throw noPlace }
    let end = nowNs() + UInt64(comesMs) * 1_000_000
    repeat {
      try go(comes.edge)
      if let p = try comes.now() { return p }
      try pause(20, run)
    } while nowNs() < end
    throw comes.late
  }

  /// Moves the pointer to `p`, and goes on only when the tap saw it: a dead tap would mean that the owner's hand stops nothing.
  private func prove(_ p: CGPoint, _ run: Run) throws {
    for first in [true, false] where first || renew() {
      let before = brake.seenMoves.count, end = nowNs() + 100_000_000
      try send(run) { mouseEvent(.mouseMoved, p, source: source) }
      repeat {
        let seen = brake.seenMoves
        if seen.count > before && hypot(seen.at.x - p.x, seen.at.y - p.y) <= 2 { return }
        try pause(1, run)
      } while nowNs() < end
    }
    throw Refused(.permission, "The brake does not see our events, so nothing may act.")
  }
  /// The same without going anywhere: for keys, and for steps behind other windows.
  func proveInPlace(_ run: Run) throws {
    guard let p = CGEvent(source: nil)?.location else { throw Refused(.helper, "macOS did not say where the pointer is.") }
    try prove(p, run)
  }

  /// One line with the button down. A point goes out `gapMs` or more after the one before it was sent, and after a wait the line goes on at
  /// that pace. It never catches up: points sent close together reach the program in front as one jump, straight across what lay between.
  /// After the last copy of a start or corner the next point waits for a look that began after that copy. The program answers it only once it
  /// is free again, so a busy one cannot merge the corner away.
  private func draw(_ points: [CGPoint], gapMs: Int, _ still: (Bool) throws -> Void, _ run: Run) throws {
    let gap = UInt64(gapMs) * 1_000_000, nap = Nap()
    var last = nowNs(), looked: UInt64 = 0
    for (i, p) in points.enumerated() {
      try pause(until: last + gap, nap, run)
      let corner = i >= 2 && points[i - 1] == points[i - 2] && points[i - 1] != p
      // Every 40 ms; the next chance comes only a gap later.
      if corner || nowNs() - looked > 40_000_000 - gap { try still(true); looked = nowNs() }
      try send(run) { dragged(to: p, flags: []) } // a stop lets go here
      last = nowNs()
    }
  }

  /// After the click: the field must have the keyboard before each key, and is asked again after every wait.
  private func fill(_ text: String, _ field: Field, _ run: Run) throws {
    let lost = Refused(.changed, "The click did not leave the keyboard in this field.")
    func check() throws { guard try field.ready() else { throw lost } }
    guard let all = parseChord("cmd+a") else { throw Refused(.helper, "This keyboard has no key for Select all.") }
    let end = nowNs() + 300_000_000
    while !(try field.ready()) { guard nowNs() < end else { throw lost }; try pause(10, run) }
    try pause(30, run) // a page that moves the focus on does it right after the click
    try check(); try key(all.code, all.flags, run); try pause(20, run)
    if text.isEmpty { try check(); try key(51, [], run); try pause(20, run) } else { try type(text, run) { _ in try check() } }
  }

  private func type(_ text: String, _ run: Run, _ still: (Bool) throws -> Void) throws {
    let all = pieces(text), wait = max(1, min(10, 5_000 / max(1, all.count))) // 10 ms was measured to be safe; a long text must still end in time
    let nap = Nap()
    var looked: UInt64 = 0
    for piece in all {
      if nowNs() - looked > 40_000_000 { try still(false); looked = nowNs() } // with the wait after a letter: every 50 ms
      switch piece {
      case let .key(code, n):
        try key(CGKeyCode(code), [], run); typed += n
        looked = 0 // Tab or Enter may have moved us into another field: look before the next letter
        if code == 48 { try pause(30, run) }
      case let .text(units, n): try key(0, [], run, text: units); typed += n
      }
      try pause(until: nowNs() + UInt64(wait) * 1_000_000, nap, run)
    }
  }

  // MARK: single events

  /// The brake is asked inside the lock: what it allows is sent before anything else can happen.
  private func send(_ run: Run, _ make: () -> CGEvent?) throws {
    lock.lock(); defer { lock.unlock() }
    try brake.check(run)
    guard let e = make() else { throw Refused(.helper, "macOS made no input event.") }
    post(e)
  }
  private func press(_ down: Down, clicks: Int = 1, _ run: Run) throws {
    lock.lock(); defer { lock.unlock() }
    try brake.check(run)
    // No note, no press: what nobody would let go of is worse than a step that did not happen.
    do { try held.write(down) } catch { throw Refused(.helper, "held.json could not be written: \(error.localizedDescription)") }
    pressed = down
    // No down went out (a stop landed while the note was written): forget it, or `release` would send an up for nothing.
    do {
      switch down {
      case let .button(button, p, _, flags):
        lies = p; moved = (0, 0)
        try send(run) { mouseEvent(button.down, p, button, clicks: clicks, flags: flags, source: source) }
      case let .key(code, flags): try send(run) { keyEvent(code, down: true, flags: flags, source: source) }
      }
    } catch { pressed = nil; held.clear(); throw error }
    began = true
  }
  private func lift(clicks: Int = 1, _ run: Run) throws {
    lock.lock(); defer { lock.unlock() }
    try brake.check(run) // let go by `release` a moment ago: a drag is back at its start, not done
    guard let down = pressed else { return }
    try send(run) { up(down, clicks: clicks) }
    pressed = nil
    held.clear()
  }
  /// As a finger does it: one press, then the repeats of a keyboard, at the pace the owner has set.
  private func hold(_ c: Chord, _ ms: Int, _ run: Run) throws {
    func ns(_ seconds: TimeInterval) -> UInt64 { UInt64(min(max(seconds, 0.01), 60) * 1e9) } // with repeats switched off it is a very long time
    let end = nowNs() + UInt64(ms) * 1_000_000
    try press(.key(c.code, flags: c.flags), run)
    var next = nowNs() + ns(NSEvent.keyRepeatDelay)
    while nowNs() < end {
      try pause(1, run)
      guard nowNs() >= next, nowNs() < end else { continue }
      try send(run) { keyEvent(c.code, down: true, again: true, flags: c.flags, source: source) }
      next = nowNs() + ns(NSEvent.keyRepeatInterval)
    }
    try lift(run)
  }
  /// Down and up belong together: nothing can stop us between them, so no key stays down.
  private func key(_ code: CGKeyCode, _ flags: CGEventFlags, _ run: Run, text: [UInt16]? = nil) throws {
    lock.lock(); defer { lock.unlock() }
    try brake.check(run)
    let both = [true, false].compactMap { keyEvent(code, down: $0, flags: flags, source: source) }
    guard both.count == 2 else { throw Refused(.helper, "macOS made no key event.") }
    began = true
    for e in both {
      if let text { e.keyboardSetUnicodeString(stringLength: text.count, unicodeString: text) }
      post(e)
    }
  }
  /// Waits, but notices a stop within a few milliseconds.
  private func pause(_ ms: Int, _ run: Run) throws {
    let end = nowNs() + UInt64(ms) * 1_000_000
    repeat { try brake.check(run); usleep(UInt32(min(ms, 2) * 1000)) } while nowNs() < end
  }
  /// The same to the moment, for waits that come by the hundred.
  private func pause(until end: UInt64, _ nap: Nap, _ run: Run) throws {
    while true {
      try brake.check(run)
      let now = nowNs()
      if now >= end { return }
      nap.sleep(ns: min(2_000_000, end - now))
    }
  }
}
