// The brake: tells the owner's input from ours and stops everything the moment he moves.
import AppKit

/// Carried by every event we send, so the tap can tell it from the owner's.
let ourMark: Int64 = 0x434D_4454
let escKey: Int64 = 53
/// After the owner's last movement nothing may act for this long (QUIET_MS in desktop.types.ts).
let quietNs: UInt64 = 5_000_000_000

func nowNs() -> UInt64 { clock_gettime_nsec_np(CLOCK_UPTIME_RAW) }

/// One action's right to send input. It ends with the connection it came from, and at its deadline.
struct Run { let epoch: Int, deadlineNs: UInt64 }

final class Brake {
  /// A press as the tap saw it; the card asks for these, because only the tap reliably knows which program sent an event.
  struct Press { let type: CGEventType, at: CGPoint, ns: UInt64, pid: Int64, ours: Bool }

  private let lock = NSLock()
  private var stopped = false, locked = false, epoch = 0, lastOwner: UInt64 = 0, told: UInt64 = 0, presses: [Press] = []
  private var place: CGPoint?, screens: [CGRect] = [], jumpNs: UInt64 = 0, movers: [Int64: UInt64] = [:], ownMoves: (count: Int, at: CGPoint) = (0, .zero)
  /// Called on the tap's thread, so both must return at once.
  var onOwner: (_ tell: Bool) -> Void = { _ in }, onEsc: () -> Void = {}
  var reenable: () -> Void = {}

  private func sync<T>(_ f: () -> T) -> T { lock.lock(); defer { lock.unlock() }; return f() }

  var isStopped: Bool { sync { stopped } }
  func set(stopped v: Bool) { sync { stopped = v; if v { epoch += 1 } } }
  func set(locked v: Bool) { sync { locked = v; if v { epoch += 1 } } }
  /// Every action asked for until now ends, even when what ended it is over before the action looks: also done by Stop, a lock and the owner's hand.
  func newEpoch() { sync { epoch += 1 } }
  func run(ms: UInt64) -> Run { sync { Run(epoch: epoch, deadlineNs: nowNs() + ms * 1_000_000) } }

  func check(_ run: Run) throws {
    let now = nowNs()
    let why: Refused? = sync {
      if stopped { return Refused(.stopped, "The owner pressed Stop.") }
      if locked { return Refused(.locked, "The Mac is locked.") }
      if lastOwner != 0 && now - min(now, lastOwner) < quietNs { return Refused(.paused, "The owner has the mouse.") }
      if epoch != run.epoch { return Refused(.helper, "The action was ended.") }
      if now > run.deadlineNs { return Refused(.helper, "The action took too long and was ended.") }
      return nil
    }
    if let why { throw why }
  }

  /// Every event the tap sees comes through here.
  func handle(_ type: CGEventType, _ event: CGEvent) {
    if type == .tapDisabledByTimeout || type == .tapDisabledByUserInput { reenable(); return }
    let now = nowNs(), pid = event.getIntegerValueField(.eventSourceUnixProcessID)
    // Any program can write our mark, so the sender must be us too. macOS may report the modifiers of our own shortcut as an event of its own, without the mark.
    let ours = pid == Int64(getpid()) && (event.getIntegerValueField(.eventSourceUserData) == ourMark || type == .flagsChanged)
    if [.leftMouseDown, .leftMouseUp, .keyDown].contains(type) {
      sync { presses = presses.suffix(63) + [Press(type: type, at: event.location, ns: now, pid: pid, ours: ours)] }
    }
    let last = sync { place } // before `track` puts the new one there
    track(type, event, now, ours)
    if ours { return }
    // macOS sends moves of nothing by itself. Screen Sharing's may carry no delta either, but they get somewhere.
    if type == .mouseMoved && event.getIntegerValueField(.mouseEventDeltaX) == 0 && event.getIntegerValueField(.mouseEventDeltaY) == 0
      && last.map({ hypot(event.location.x - $0.x, event.location.y - $0.y) <= 1 }) ?? true { return }
    if type == .keyDown && event.getIntegerValueField(.keyboardEventKeycode) == escKey {
      sync { stopped = true; lastOwner = now; epoch += 1 }
      return onEsc()
    }
    let tell = sync { () -> Bool in
      lastOwner = now; epoch += 1
      if told != 0 && now - told < 250_000_000 { return false }
      told = now
      return true
    }
    onOwner(tell)
  }

  // MARK: the pointer's way

  /// Where the pointer is now; without it the first move after a rest of the tap would look like a jump.
  func seed(at p: CGPoint?, screens all: [CGRect]) { sync { place = p; screens = all; movers = [:] } }
  /// When the pointer last got somewhere without the owner's hand: by a jump, or moved there by another program's events. 0: never.
  func lastJump(by hand: (Int64) -> Bool = isOwnersHand) -> UInt64 {
    let (jump, others) = sync { (jumpNs, movers) }
    return others.filter { !hand($0.key) }.values.reduce(jump, max)
  }
  /// How many moves of ours the tap has seen, and where the last one went: the proof that it works.
  var seenMoves: (count: Int, at: CGPoint) { sync { ownMoves } }

  /// A program can put the pointer somewhere else without any event. The next event then does not continue from the last place.
  private func track(_ type: CGEventType, _ event: CGEvent, _ now: UInt64, _ ours: Bool) {
    let moves: [CGEventType] = [.mouseMoved, .leftMouseDragged, .rightMouseDragged, .otherMouseDragged], moved = moves.contains(type)
    guard moved || [.leftMouseDown, .leftMouseUp, .rightMouseDown, .rightMouseUp, .otherMouseDown, .otherMouseUp].contains(type) else { return }
    let p = event.location, pid = event.getIntegerValueField(.eventSourceUnixProcessID)
    let dx = moved ? event.getDoubleValueField(.mouseEventDeltaX) : 0, dy = moved ? event.getDoubleValueField(.mouseEventDeltaY) : 0
    sync {
      if ours && type == .mouseMoved { ownMoves = (ownMoves.count + 1, p) }
      if !ours && pid != 0 { movers[pid] = now } // a press puts the pointer there too
      if pid == 0, let from = place { // only the hardware's moves are relative; Screen Sharing's just name the new place
        /// Straight on, or stopped by the edge of a screen on the way.
        func continues(_ from: CGFloat, _ to: CGFloat, _ delta: CGFloat, _ edges: [CGFloat]) -> Bool {
          abs(to - delta - from) <= 3 || (edges.contains { abs($0 - to) <= 1.5 } && to >= min(from, from + delta) - 3 && to <= max(from, from + delta) + 3)
        }
        if !continues(from.x, p.x, dx, screens.flatMap { [$0.minX, $0.maxX] }) || !continues(from.y, p.y, dy, screens.flatMap { [$0.minY, $0.maxY] }) { jumpNs = now }
      }
      place = p
    }
  }

  /// Presses of this kind within the last second, newest last.
  func recent(_ type: CGEventType) -> [Press] { let now = nowNs(); return sync { presses.filter { $0.type == type && now - min(now, $0.ns) < 1_000_000_000 } } }
}

/// How long an action keeps the tap: longer than the two minutes after which the dashboard frees an unused lock.
let actionSeconds = 130.0

/// The event tap, on its own thread so a busy helper never delays the owner's mouse. Needs Accessibility only.
final class Tap {
  let brake: Brake
  private var port: CFMachPort?, off: DispatchWorkItem?, offAt = DispatchTime.now(), turn = 0
  private let lock = NSLock()
  init(_ brake: Brake) { self.brake = brake; brake.reenable = { [weak self] in self?.again() } }

  /// macOS switched it off. Not when its time is over: that was us.
  private func again() {
    lock.lock(); defer { lock.unlock() }
    if let port, .now() < offAt { CGEvent.tapEnable(tap: port, enable: true) }
  }
  private func switchOff(_ mine: Int) {
    lock.lock(); defer { lock.unlock() }
    guard mine == turn, let port else { return }
    CGEvent.tapEnable(tap: port, enable: false)
    brake.seed(at: nil, screens: []) // the pointer goes on unseen: the old place would make macOS's own move of nothing look like the owner
  }
  /// In place of one that sees nothing any more, as after Accessibility was turned off and on.
  func renew(seconds: Double) -> Bool {
    lock.lock()
    if let port { CFMachPortInvalidate(port) } // its thread ends with it
    port = nil
    lock.unlock()
    return keep(seconds: seconds)
  }

  /// Watching from now on, for at least this long. False: no working brake, so nothing may act.
  func keep(seconds: Double) -> Bool {
    lock.lock(); defer { lock.unlock() }
    guard AXIsProcessTrusted() else { return false } // asking for a tap without it could make macOS show a question
    if port == nil { make() }
    guard let port else { return false }
    if !CGEvent.tapIsEnabled(tap: port) { CGEvent.tapEnable(tap: port, enable: true) }
    off?.cancel(); turn += 1 // one that already waits for the lock finds a newer turn
    let work = DispatchWorkItem { [weak self, turn] in self?.switchOff(turn) } // the owner's own work costs us nothing then
    off = work
    offAt = max(offAt, .now() + seconds) // a waiting question keeps it on longer than the next look at the screen would
    DispatchQueue.global().asyncAfter(deadline: offAt, execute: work)
    return CGEvent.tapIsEnabled(tap: port)
  }

  private func make() {
    let types: [CGEventType] = [.mouseMoved, .leftMouseDown, .leftMouseUp, .leftMouseDragged, .rightMouseDown, .rightMouseUp, .rightMouseDragged,
                                .otherMouseDown, .otherMouseUp, .otherMouseDragged, .scrollWheel, .keyDown, .keyUp, .flagsChanged]
    let mask = types.reduce(CGEventMask(0)) { $0 | (1 << $1.rawValue) }
    // Listening only needs Input Monitoring, which we never ask for; Accessibility alone gives a full tap, which changes nothing.
    let options: CGEventTapOptions = CGPreflightListenEventAccess() ? .listenOnly : .defaultTap
    guard let p = CGEvent.tapCreate(tap: .cgSessionEventTap, place: .headInsertEventTap, options: options, eventsOfInterest: mask, callback: { _, type, event, ref in
      Unmanaged<Brake>.fromOpaque(ref!).takeUnretainedValue().handle(type, event)
      return Unmanaged.passUnretained(event)
    }, userInfo: Unmanaged.passUnretained(brake).toOpaque()) else { return log("macOS gave no event tap") }
    port = p
    let ready = DispatchSemaphore(value: 0)
    let t = Thread { CFRunLoopAddSource(CFRunLoopGetCurrent(), CFMachPortCreateRunLoopSource(nil, p, 0), .commonModes); ready.signal(); CFRunLoopRun() }
    t.qualityOfService = .userInteractive
    t.start()
    ready.wait() // the brake works before anything may act
  }
}
