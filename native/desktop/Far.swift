// Brings what is scrolled away into view. It presses nothing: what lies there then is looked for and judged anew.
import AppKit

/// The macOS calls it needs, so that a test can stand in for them.
struct FarCalls {
  var value: (AXUIElement, _ attribute: String) -> AnyObject?
  var frame: (AXUIElement) -> CGRect?
  var act: (AXUIElement, _ action: String) -> AXError
  var set: (AXUIElement, _ attribute: String, CFTypeRef) -> AXError
}
extension FarCalls {
  static let macOS = FarCalls(value: axValue, frame: axFrame, act: { AXUIElementPerformAction($0, $1 as CFString) }, set: { AXUIElementSetAttributeValue($0, $1 as CFString, $2) })
}

private let movesMax = 10, showsUs: UInt32 = 20_000, looksMax = 11

/// macOS's own "scroll to visible" first; the elements of AppKit and SwiftUI do not follow it, so there the scroll bars are moved. A long list
/// guesses its length, so each move is checked. `may` is the brake, asked before each thing that is done.
func bringIntoView(_ el: AXUIElement, _ calls: FarCalls = .macOS, may: () throws -> Void) throws {
  try may()
  if calls.act(el, "AXScrollToVisible") == .success {
    // SwiftUI says so too, and does nothing.
    for look in 0..<looksMax {
      if look > 0 { usleep(showsUs) }
      if liesInView(el, value: calls.value, frame: calls.frame) != false { return }
    }
  }
  var moves = 0, at = axElement(calls.value(el, kAXParentAttribute)), steps = 0
  while let area = at, steps < 200 {
    steps += 1
    if calls.value(area, kAXRoleAttribute) as? String == kAXScrollAreaRole {
      for vertical in [true, false] { try move(el, in: area, vertical: vertical, &moves, calls, may) }
    }
    at = axElement(calls.value(area, kAXParentAttribute))
  }
}

private typealias Span = (from: Double, to: Double)
private func along(_ f: CGRect, vertical: Bool) -> Span { vertical ? (f.minY, f.maxY) : (f.minX, f.maxX) }
/// One that is larger than the view is there with its middle.
private func shows(_ e: Span, in seen: Span) -> Bool {
  let middle = (e.from + e.to) / 2
  return e.from >= seen.from && e.to <= seen.to || (e.to - e.from > seen.to - seen.from && middle > seen.from && middle < seen.to)
}

/// Whether it lies in view in everything around it that can be scrolled, and in its window. Nil: it has no place, or the program did not say.
func liesInView(_ el: AXUIElement, value: (AXUIElement, _ attribute: String) -> AnyObject?, frame: (AXUIElement) -> CGRect?) -> Bool? {
  let late = Late.count
  guard var own = frame(el), !own.isEmpty else { return nil }
  var next = axElement(value(el, kAXParentAttribute)), isIn = true, steps = 0
  while let at = next, isIn, steps < 200 {
    steps += 1
    let role = value(at, kAXRoleAttribute) as? String
    if [kAXScrollAreaRole, "AXWebArea", kAXWindowRole].contains(role), let view = frame(at)?.insetBy(dx: -1, dy: -1) {
      isIn = [true, false].allSatisfy { shows(along(own, vertical: $0), in: along(view, vertical: $0)) }
      own = own.intersection(view) // a row wider than its list sticks out of the window, but only the part in the list is drawn
    }
    if role == kAXWindowRole { break }
    next = axElement(value(at, kAXParentAttribute))
  }
  return Late.count == late ? isIn : nil
}

/// Whether the end of `el` is the last thing seen in `outer`, which need not be known as something that scrolls: a page names its lists so, not their view.
func endShows(_ el: AXUIElement, of outer: AXUIElement, at edge: Edge, value: (AXUIElement, _ attribute: String) -> AnyObject?, frame: (AXUIElement) -> CGRect?) -> Bool? {
  guard let isIn = liesInView(el, value: value, frame: frame), let own = frame(el).map({ along($0, vertical: edge.isVertical) }), let view = frame(outer)?.insetBy(dx: -1, dy: -1) else { return nil }
  let seen = along(view, vertical: edge.isVertical), end = edge.place == 1 ? own.to : own.from
  return isIn && end >= seen.from && end <= seen.to
}

/// What lies farthest towards that edge in `el`. Something longer than the view would come into view with its middle, so there it is what lies farthest in
/// it, and so it is where that sticks out, as from a list in a frame. Nil: there is nothing in it, or only something too long. Of very many only both ends are read.
/// `across`: what lies wholly beside this, the other way, is left out.
func outermost(in el: AXUIElement, at edge: Edge, view: CGRect, across: ClosedRange<Double> = -.infinity ... .infinity, value: (AXUIElement, _ attribute: String) -> AnyObject?, frame: (AXUIElement) -> CGRect?) -> AXUIElement? {
  let seen = along(view, vertical: edge.isVertical)
  func beyond(_ a: Span, _ b: Span, by: Double = 0) -> Bool { edge.place == 1 ? a.to > b.to + by : a.from < b.from - by }
  var best: (el: AXUIElement, span: Span)?
  for _ in 0..<deepest {
    let all = axElements(value(best?.el ?? el, kAXChildrenAttribute)), ends = all.count > 2 * endsRead ? Array(all.prefix(endsRead) + all.suffix(endsRead)) : all
    var far: (el: AXUIElement, span: Span)?
    for kid in ends {
      // The columns of a table hold its cells once more, and nothing scrolls to them.
      guard let f = frame(kid), !f.isEmpty, value(kid, kAXRoleAttribute) as? String != kAXColumnRole else { continue }
      let span = along(f, vertical: edge.isVertical), side = along(f, vertical: !edge.isVertical)
      if side.to <= across.lowerBound || side.from >= across.upperBound { continue }
      if far.map({ beyond(span, $0.span) }) != false { far = (kid, span) }
    }
    if let best, best.span.to - best.span.from <= seen.to - seen.from, far.map({ beyond($0.span, best.span, by: 1) }) != true { return best.el }
    guard let far else { return nil }
    best = far
  }
  return nil
}
private let deepest = 50

private let endsRead = 100

/// How long what lies in a scroll area is, from the first edge to the last. A content view without a role of its own (stack views of AppKit and
/// SwiftUI) is not there: its lines are the children then. Of very many only both ends are read. Lines that all touch the view may be only the ones
/// that are drawn: they count as no longer than the view, or the last half line would pass for all that is left.
func contentLength(of area: AXUIElement, vertical: Bool, value: (AXUIElement, _ attribute: String) -> AnyObject?, frame: (AXUIElement) -> CGRect?) -> Double? {
  func length(_ attribute: String) -> Double? {
    let all = axElements(value(area, attribute)), ends = all.count > 2 * endsRead ? Array(all.prefix(endsRead) + all.suffix(endsRead)) : all
    let frames = ends.filter { value($0, kAXRoleAttribute) as? String != kAXScrollBarRole }.compactMap(frame).filter { !$0.isEmpty }
    guard let first = frames.first else { return nil }
    let whole = along(frames.reduce(first) { $0.union($1) }, vertical: vertical), long = whole.to - whole.from
    guard attribute == kAXChildrenAttribute, let view = frame(area).map({ along($0, vertical: vertical) }) else { return long }
    let onlyDrawn = frames.map { along($0, vertical: vertical) }.allSatisfy { $0.to > view.from && $0.from < view.to && $0.to - $0.from < view.to - view.from }
    return onlyDrawn ? min(long, view.to - view.from) : long
  }
  return length(kAXContentsAttribute) ?? length(kAXChildrenAttribute)
}

private func move(_ el: AXUIElement, in area: AXUIElement, vertical: Bool, _ moves: inout Int, _ calls: FarCalls, _ may: () throws -> Void) throws {
  func span(_ of: AXUIElement) -> Span? { calls.frame(of).map { along($0, vertical: vertical) } }
  var last: (value: Double, middle: Double)?
  guard let bar = axElement(calls.value(area, vertical ? kAXVerticalScrollBarAttribute : kAXHorizontalScrollBarAttribute)) else { return }
  while moves < movesMax, let e = span(el), let seen = span(area) {
    let middle = (e.from + e.to) / 2
    if shows(e, in: seen) { return }
    guard let old = calls.value(bar, kAXValueAttribute) as? Double else { return }
    let way = middle - (seen.from + seen.to) / 2
    var hidden = (contentLength(of: area, vertical: vertical, value: calls.value, frame: calls.frame) ?? 0) - (seen.to - seen.from)
    // The children do not tell how long it is: a first move as far as the element is away, then by what that one did.
    if hidden < 1 { hidden = last.map { $0.value == old ? 0 : abs(($0.middle - middle) / ($0.value - old)) } ?? abs(way) }
    guard hidden >= 1 else { return }
    let new = min(1, max(0, old + way / hidden))
    guard abs(new - old) * hidden >= 0.5 else { return } // at its end already
    try may()
    moves += 1; last = (old, middle)
    guard calls.set(bar, kAXValueAttribute, new as CFNumber) == .success else { return }
    usleep(showsUs)
  }
}
