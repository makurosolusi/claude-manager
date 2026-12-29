// A clock that only the waits themselves move, so that a busy Mac changes no result and a wait costs no time.
import Foundation

/// Off: the real one. On: for trials on one thread; a picture taken beside may read it.
enum TrialClock {
  private static let lock = NSLock()
  private static var ns: UInt64?, due: [(at: UInt64, f: () -> Void)] = []

  /// Goes on from the real time.
  static func start() { let from = clock_gettime_nsec_np(CLOCK_UPTIME_RAW); lock.withLock { ns = max(from, ns ?? 0) } }
  static func stop() { lock.withLock { ns = nil; due = [] } }

  /// Nil when it is off. Each look at it takes a moment, so a loop that only looks ends too.
  static func now() -> UInt64? { lock.withLock { ns = ns.map { $0 + 100 }; return ns } }
  /// `f` runs inside the wait in which its time comes.
  static func after(_ seconds: Double, _ f: @escaping () -> Void) { let at = now()! + UInt64(seconds * 1e9); lock.withLock { due.append((at, f)) } }

  /// False when it is off. `over` ends the wait early, as a semaphore would.
  static func wait(_ long: UInt64, over: () -> Bool = { false }) -> Bool {
    guard let from = now() else { return false }
    let end = from + long
    while !over() {
      let next = lock.withLock { () -> (() -> Void)? in
        let i = due.indices.filter { due[$0].at <= end }.min { due[$0].at < due[$1].at }
        ns = max(ns ?? 0, i.map { due[$0].at } ?? end)
        return i.map { due.remove(at: $0).f }
      }
      guard let next else { return true }
      next()
    }
    return true
  }
}

/// Stands before the one of macOS in the whole trial program.
@discardableResult func usleep(_ us: UInt32) -> Int32 { TrialClock.wait(UInt64(us) * 1_000) ? 0 : Darwin.usleep(us) }
