// `settle`: waits until the window in front has stopped changing.
import AppKit

/// What is compared. `picture` is nil when macOS gives us none, then the other three decide.
struct Calm: Equatable {
  let windowId: CGWindowID, title: String, focus: AXUIElement?, picture: Tiles?

  static func == (a: Calm, b: Calm) -> Bool {
    guard a.windowId == b.windowId, a.title == b.title, a.focus == b.focus else { return false }
    guard let one = a.picture, let other = b.picture else { return a.picture == nil && b.picture == nil }
    return looksCalm(one, other)
  }
}

/// A strong square is off by more than this, a weak one only by more than `Tiles.shade`.
private let strongShade = 16
/// Nothing moves but a blinking caret, and the flicker of a page or a translucent window: weak squares, at most 2 % of all or 16.
/// `caret` false: of two looks at a window nothing strong may differ, since a letter is no bigger than a caret.
func looksCalm(_ a: Tiles, _ b: Tiles, caret: Bool = true) -> Bool {
  guard a.fits(b) else { return false }
  let columns = Tiles.count(a.width)
  var weak = 0, left = Int.max, right = 0, top = Int.max, bottom = 0
  for i in a.parts.indices {
    let off = withUnsafeBytes(of: a.parts[i]) { a in withUnsafeBytes(of: b.parts[i]) { b in a.indices.reduce(0) { max($0, abs(Int(a[$1]) - Int(b[$1]))) } } }
    if off <= Int(Tiles.shade) { continue }
    if off <= strongShade { weak += 1; continue }
    if !caret { return false }
    let (x, y) = (i % columns, i / columns)
    left = min(left, x); right = max(right, x); top = min(top, y); bottom = max(bottom, y)
    if right - left >= 2 || bottom - top >= 8 { return false }
  }
  return weak <= max(16, a.parts.count / 50)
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
