// Looks on at a window after a `see` or a step, beside the work queue, so that the next step need not wait until something stood still.
import CoreGraphics
import Foundation

/// It asks only macOS itself, never the program, and keeps nothing but hashes and what `Witness` has of the window. `begin` and `end` wait for nothing.
final class Looker {
  private let windows: () -> [Win], tiles: (CGWindowID, Double) throws -> Tiles
  /// Serial: a new round waits for the last picture of the one before, so there are never two at once.
  private let queue = DispatchQueue(label: "looks", qos: .userInitiated), lock = NSLock()
  private var inbox = Inbox(), over = DispatchSemaphore(value: 0)

  init(windows: @escaping () -> [Win], tiles: @escaping (CGWindowID, Double) throws -> Tiles) { self.windows = windows; self.tiles = tiles }

  func begin(_ id: CGWindowID, _ pid: pid_t) {
    let ended = DispatchSemaphore(value: 0)
    let round = lock.withLock { () -> Int in over.signal(); over = ended; return inbox.begin() }
    queue.async { [self] in
      var pace = LookingOn()
      while isOn(round) {
        let began = nowNs(), seen = autoreleasepool { look(id, pid, round) }
        lock.withLock { inbox.put(Inbox.Look(ns: began, id: id, pid: pid, seen: seen), of: round) }
        guard let next = pace.next(after: seen, begun: began) else { return }
        _ = ended.wait(timeout: .now() + .nanoseconds(Int(next - min(next, nowNs()))))
      }
    }
  }
  /// No further look begins, and one under way counts for nothing.
  func end() { lock.withLock { inbox.end(); over.signal() } }
  func take() -> [Inbox.Look] { lock.withLock { inbox.take() } }

  private func isOn(_ round: Int) -> Bool { lock.withLock { inbox.isOn(round) } }
  private func look(_ id: CGWindowID, _ pid: pid_t, _ round: Int) -> Witness {
    var seen = Witness(windows(), id, pid)
    // Without a picture, for whatever reason, the rest still tells something.
    if seen.windowThere != false, isOn(round) { seen.tiles = try? tiles(id, pictureSeconds) }
    return seen
  }
}
