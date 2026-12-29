// Chrome and what is built like it (Electron too) say little of their pages until they are asked for all of it: the elements are there, but not which
// of them can be pressed. We ask once for each running program, and take it back when the agent lets go, since it makes the program slower.
import AppKit

/// How long after it was asked for its whole tree such a program may take to have it. It gives itself 2 seconds.
private let wholeTreeNs: UInt64 = 2_600_000_000

/// Looks, and looks again while a page `lacks` something that may come with its whole tree. `asked`: when that was asked for; nil: it is no such page,
/// or something was pressed or typed already, so what is there now is the answer. The only place that waits for it.
func untilWhole<T>(asked: (T) -> UInt64?, pause: () throws -> Void, _ look: () throws -> T, lacks: (T) -> Bool) rethrows -> T {
  var got = try look()
  while lacks(got), let since = asked(got), nowNs() < since + wholeTreeNs { try pause(); got = try look() }
  return got
}

private let flags = ["AXManualAccessibility", "AXEnhancedUserInterface"] // the first one is Electron's; Chrome does not know it

/// The macOS calls it needs, so that a test can stand in for them.
struct WholeTreeCalls {
  /// When the program was started, since a pid is used again; nil: it does not run.
  var started: (pid_t) -> UInt64?
  var chromeLike: (pid_t) -> Bool
  var isOn: (pid_t, _ flag: String) -> Bool
  var set: (pid_t, _ flag: String, Bool) -> AXError
}

final class WholeTree {
  /// `asked`: when; nil: it cannot be asked. `flag`: what we switched on, and so have to switch off.
  private struct Program { let started: UInt64, chromeLike: Bool, asked: UInt64?, flag: String? }
  private let calls: WholeTreeCalls
  /// Held while a flag is set, so that nothing is switched on after the last switching off.
  private let lock = NSLock()
  private var programs: [pid_t: Program] = [:], over = false
  init(calls: WholeTreeCalls = .macOS) { self.calls = calls }

  /// Asks a Chrome-like program once and waits for nothing: it takes about two seconds, and asking again would start them anew.
  /// `may` is the brake, asked right before the flag is set.
  func ask(_ pid: pid_t, may: () throws -> Void) throws {
    lock.lock(); defer { lock.unlock() }
    guard !over, let started = calls.started(pid), programs[pid]?.started != started else { return }
    func keep(_ like: Bool, _ asked: UInt64?, _ flag: String? = nil) { programs[pid] = Program(started: started, chromeLike: like, asked: asked, flag: flag) }
    guard calls.chromeLike(pid) else { return keep(false, nil) }
    // Somebody else wanted it: it stays on, also after us.
    if flags.contains(where: { calls.isOn(pid, $0) }) { return keep(true, nowNs()) }
    for flag in flags {
      try may()
      // Any other answer says nothing: Chrome says "not implemented", and does it.
      if calls.set(pid, flag, true) != .attributeUnsupported { return keep(true, nowNs(), flag) }
    }
    keep(true, nil)
  }
  func isChromeLike(_ pid: pid_t) -> Bool { chromeLike(pid) == true }
  /// Nil: the work has not looked at this program since we started or let go, so its tree may not be whole.
  func chromeLike(_ pid: pid_t) -> Bool? { lock.withLock { programs[pid]?.chromeLike } }
  func asked(_ pid: pid_t) -> UInt64? { lock.withLock { programs[pid]?.asked } }

  /// Switches off what we switched on. It asks no brake: it also has to happen after a Stop. `forGood`: nothing is switched on any more.
  func letGo(forGood: Bool = false) {
    lock.lock(); defer { lock.unlock() }
    if forGood { over = true }
    for (pid, p) in programs { if let flag = p.flag, calls.started(pid) == p.started { _ = calls.set(pid, flag, false) } }
    programs = [:]
  }
}

extension WholeTreeCalls {
  static let macOS = WholeTreeCalls(
    started: { pid in
      var info = proc_bsdinfo()
      let size = Int32(MemoryLayout<proc_bsdinfo>.size)
      return proc_pidinfo(pid, PROC_PIDTBSDINFO, 0, &info, size) == size ? info.pbi_start_tvsec * 1_000_000 + info.pbi_start_tvusec : nil
    },
    chromeLike: { pid in
      guard let bundle = NSRunningApplication(processIdentifier: pid)?.bundleURL else { return false }
      let frameworks = bundle.appendingPathComponent("Contents/Frameworks")
      return ((try? FileManager.default.contentsOfDirectory(atPath: frameworks.path)) ?? []).contains {
        $0.hasSuffix(".framework") && FileManager.default.fileExists(atPath: frameworks.appendingPathComponent("\($0)/Resources/icudtl.dat").path)
      }
    },
    isOn: { boolean(axValue(AXUIElementCreateApplication($0), $1)) == true || integer(axValue(AXUIElementCreateApplication($0), $1)) == 1 },
    set: { AXUIElementSetAttributeValue(AXUIElementCreateApplication($0), $1 as CFString, $2 ? kCFBooleanTrue : kCFBooleanFalse) })
}

/// A page of a wholly covered window tells its changes only when it is asked what lies at a point. That does nothing to the page.
func refresh(_ pid: pid_t, window: CGRect) { _ = axHit(pid, CGPoint(x: window.midX, y: window.midY)) }
func axHit(_ pid: pid_t, _ p: CGPoint) -> AXUIElement? {
  var hit: AXUIElement?
  return AXUIElementCopyElementAtPosition(AXUIElementCreateApplication(pid), Float(p.x), Float(p.y), &hit) == .success ? hit : nil
}
