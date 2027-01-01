// What a step is to reach, and the one rule for when it is reached. Only for what can be read back: any other step is done once it went out, and the
// model judges by the look at the end of its list. No call to macOS in here.
import CoreGraphics
import Foundation

/// What a control is to show in the end, by the request alone. `inView`: what a scroll was to find.
enum Goal { case value(Setting), marked(Mark), rows([String]), edge(Edge), inView }

/// Where a scroll is to end.
enum Edge: String {
  case top, bottom, left, right
  var isVertical: Bool { self == .top || self == .bottom }
  /// What its scroll bar shows there.
  var place: Double { self == .bottom || self == .right ? 1 : 0 }
}

/// A date, a time, or both; nil is what was not asked for or is not shown.
struct Moment: Equatable {
  var year: Int?, month: Int?, day: Int?, hour: Int?, minute: Int?
  /// Whether everything asked for stands in the other one.
  func stands(in o: Moment) -> Bool { [(year, o.year), (month, o.month), (day, o.day), (hour, o.hour), (minute, o.minute)].allSatisfy { $0.0 == nil || $0.0 == $0.1 } }
}

enum Setting {
  case number(Double), percent(Double), moment(Moment)

  init?(_ s: String) {
    func fits(_ pattern: String) -> Bool { s.range(of: "^(?:\(pattern))$", options: .regularExpression) != nil && !s.contains("\n") }
    let max = 30 // NUMBER_MAX in src/desktop/desktop.controls.ts
    if fits("-?[0-9]+(?:\\.[0-9]+)?"), s.count <= max, let n = Double(s) { self = .number(n); return }
    if fits("[0-9]+(?:\\.[0-9]+)?%"), s.count <= max, let n = Double(s.dropLast()), n <= 100 { self = .percent(n / 100); return }
    let day = "[0-9]{4}-[0-9]{2}-[0-9]{2}", time = "(?:[01][0-9]|2[0-3]):[0-5][0-9]"
    guard fits("\(day)|\(time)|\(day) \(time)") else { return nil }
    let n = s.split(whereSeparator: { "-: ".contains($0) }).compactMap { Int($0) }
    var at = Moment()
    if n.count != 2 {
      (at.year, at.month, at.day) = (n[0], n[1], n[2])
      let leap = n[0] % 4 == 0 && (n[0] % 100 != 0 || n[0] % 400 == 0)
      guard (1...12).contains(n[1]), (1...[31, leap ? 29 : 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31][n[1] - 1]).contains(n[2]) else { return nil }
    }
    if n.count != 3 { (at.hour, at.minute) = (n[n.count - 2], n[n.count - 1]) }
    self = .moment(at)
  }

  /// The number that a control with this range is to show; nil for a percentage of an unknown range, and for a date.
  func number(min: Double?, max: Double?) -> Double? {
    switch self {
    case let .number(n): return n
    case let .percent(p): return min.flatMap { min in max.map { min + ($0 - min) * p } }
    case .moment: return nil
    }
  }
}

/// Two numbers a program would show alike.
func sameNumber(_ a: Double, _ b: Double) -> Bool { abs(a - b) <= 1e-6 * max(1, abs(b)) }

/// What to mark in a field, or where to put its caret. `end`: up to and with the first one after `text`.
struct Mark {
  enum Mode: String { case mark, before, after }
  enum Found: Equatable { case at(NSRange), none, several }
  var text: String, end: String?, nth: Int?, mode = Mode.mark

  /// In UTF-16 units, as macOS counts. Only whole characters count: "e" is not found in "é", nor one flag in the middle of two.
  func find(in all: String) -> Found {
    var edges: Set<Int> = [0], at = 0
    for c in all { at += c.utf16.count; edges.insert(at) }
    let whole = all as NSString
    func next(_ s: String, from: Int) -> NSRange? {
      var from = from
      while from <= whole.length {
        let hit = whole.range(of: s, options: .literal, range: NSRange(location: from, length: whole.length - from))
        guard hit.location != NSNotFound else { return nil }
        if edges.contains(hit.location), edges.contains(NSMaxRange(hit)) { return hit }
        from = hit.location + 1
      }
      return nil
    }
    var hits: [NSRange] = [], from = 0
    while hits.count < nth ?? 2, let hit = next(text, from: from) { hits.append(hit); from = NSMaxRange(hit) }
    guard nth != nil || hits.count < 2 else { return .several }
    guard hits.count == nth ?? 1, var hit = hits.last else { return .none }
    if let end {
      guard let last = next(end, from: NSMaxRange(hit)) else { return .none }
      hit.length = NSMaxRange(last) - hit.location
    }
    switch mode {
    case .mark: return .at(hit)
    case .before: return .at(NSRange(location: hit.location, length: 0))
    case .after: return .at(NSRange(location: NSMaxRange(hit), length: 0))
    }
  }
}

/// What a control shows, as far as it can be read.
enum Shown: Equatable { case number(Double, min: Double?, max: Double?), moment(Moment), marked(text: String, NSRange) }

extension Goal {
  /// Nil: what is shown does not tell. `step`: how far the control was seen to go at once; nearer than that it cannot get.
  func stands(in now: Shown?, before: Shown?, step: Double?) -> Bool? {
    switch (self, now) {
    case let (.value(.moment(want)), .moment(now)?): return want.stands(in: now)
    case let (.value(want), .number(now, min, max)?):
      guard let want = want.number(min: min, max: max) else { return nil }
      return sameNumber(now, want) || step.map { abs(now - want) < $0 } == true
    case let (.marked(mark), .marked(text, at)?):
      guard case let .marked(was, _)? = before else { return nil }
      return text == was && mark.find(in: text) == .at(at)
    default: return nil
    }
  }
}

/// What a read of the wanted state came to. `sent`: it could not be read.
enum Verdict: Equatable { case done(Proof), sent, other }
enum Proof: String { case windowGone = "window-gone", targetGone = "target-gone", goal, text }

/// A small picture of the whole window, only ever kept in memory. `width` and `height` are its pixels; `parts` are its squares of 4 x 4 pixels, row by row.
struct Tiles {
  static let side = 4
  /// How far, of 255, a colour may be off and still be the same to an eye: macOS tints whole windows a little by itself.
  static let shade: UInt8 = 4
  /// The 16 pixels of a square, 4 bytes each. Past the edge of the picture they are zero.
  typealias Part = SIMD64<UInt8>
  let width: Int, height: Int
  var parts: [Part]

  static func count(_ pixels: Int) -> Int { (pixels + side - 1) / side }
  /// How wide the picture of a window is: a line of text has squares of its own, and a very wide window still costs little.
  static func wide(_ points: CGFloat) -> CGFloat { min(400, max(160, points / 4)) }
  /// Byte by byte: Swift's own operations on a `Part` are 25 times slower in a build for size.
  static func same(_ a: Part, _ b: Part) -> Bool {
    withUnsafeBytes(of: a) { a in withUnsafeBytes(of: b) { b in
      for i in 0..<a.count where abs(Int(a[i]) - Int(b[i])) > shade { return false }
      return true
    } }
  }

  func fits(_ other: Tiles) -> Bool { width == other.width && height == other.height }
  func same(as other: Tiles) -> Bool { fits(other) && parts.indices.allSatisfy { Tiles.same(parts[$0], other.parts[$0]) } }
}

// MARK: what has to be reached

/// The one rule for whatever a step has to reach. A program can show the wanted state for a moment and put the old one back, or take it late: so the wanted
/// one counts once it is seen on two looks this far apart and nothing else between them, and the old one never counts as another.
struct Reach<State: Equatable> {
  private let old: State?, already: Bool
  private var last: State?, wanted = false, since: UInt64 = 0
  /// `old`: before the step; nil when that was not read, and then no other state can be told from it. `already`: the first look that shows it is enough.
  init(from old: State?, already: Bool) { self.old = old; self.already = already }

  /// Until when to look on, since what was seen last may be the answer then. Nil: it is not.
  var dueNs: UInt64? { last != nil && (wanted || old != nil && last != old) ? since + reachNs : nil }
  /// One look, and whether it shows what is wanted. Nil: no answer yet. What could not be read says nothing.
  mutating func saw(_ now: State?, wanted isIt: Bool?, from began: UInt64, to over: UInt64) -> Verdict? {
    guard let now, let isIt else { return nil }
    if isIt, already { return .done(.goal) }
    if last == nil || isIt != wanted || !isIt && now != last { since = over }
    last = now; wanted = isIt
    return dueNs.map { began >= $0 } == true ? isIt ? .done(.goal) : .other : nil
  }
}
let reachNs: UInt64 = 250_000_000
/// How long an unchanged state is waited for: there are programs that move their window only after 700 ms.
let reachMostNs: UInt64 = 2_000_000_000

/// Looks until the state is reached or another one stands. What is not as wanted in the end is `other`; `sent` is only what could not be read then.
func settled<State: Equatable>(
  from old: State?, already: Bool, most: UInt64 = reachMostNs, now: () -> UInt64, sleep: () throws -> Void, wanted: (State) -> Bool, look: () -> State?
) rethrows -> Verdict {
  var rule = Reach(from: old, already: already)
  let end = now() + most
  while true {
    let began = now(), seen = look()
    if let verdict = rule.saw(seen, wanted: seen.map(wanted), from: began, to: now()) { return verdict }
    guard began < max(end, rule.dueNs ?? 0) else { return seen == nil ? .sent : .other }
    try sleep()
  }
}
