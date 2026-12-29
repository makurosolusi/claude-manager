// `settle`: waits until the window in front has stopped changing.
import AppKit

/// What is compared. `picture` is nil when macOS gives us none, then the other three decide.
struct Calm: Equatable {
  let windowId: CGWindowID, title: String, focus: AXUIElement?, picture: Tiles?

  static func == (a: Calm, b: Calm) -> Bool {
    guard a.windowId == b.windowId, a.title == b.title, a.focus == b.focus else { return false }
    guard let one = a.picture, let other = b.picture else { return a.picture == nil && b.picture == nil }
    return one.same(as: other)
  }
}

/// Milliseconds between two looks, from the start of one to the start of the next.
private let betweenMs: UInt64 = 80
let settleMaxMs = 1000

/// Ends when two looks in a row are the same, or after `ms`. `look` gets the seconds that are left; nil from it is never the same.
func settled(ms: Int, _ look: (Double) -> Calm?, check: () throws -> Void) throws {
  let end = nowNs() + UInt64(ms) * 1_000_000
  var last: Calm?
  while true {
    try check()
    let began = nowNs()
    guard began < end else { return }
    let now = look(Double(end - began) / 1e9)
    if let now, now == last { return }
    last = now
    let next = min(end, began + betweenMs * 1_000_000)
    while nowNs() < next { usleep(5_000); try check() }
  }
}
