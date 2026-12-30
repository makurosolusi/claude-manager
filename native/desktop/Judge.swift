// The one rule for the result of a step: what is different after it, never what the program answered. Design: docs/plans/desktop-one-rule-t2081.md.
// The idea is that of agent-desktop (Apache-2.0, github.com/vercel-labs/agent-desktop), written anew. No call to macOS in here.
import CoreGraphics
import Foundation

/// `scroll`: which ways were asked for. `row`: a press that our engine turned into choosing the row, so only that tells. `mark`: a click twice or more, or
/// with Shift held: in a field it is to mark text, and the keys that come along with any click are not what it was for.
enum Want { case press, mark, row, menu, drag, hover, key, copy, fill(String), type(String), scroll(x: Bool, y: Bool), draw, goal(Goal) }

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

/// What a control shows, as far as it can be read. Of each chosen row all that it may be called, as `tidy` writes it.
enum Shown: Equatable { case number(Double, min: Double?, max: Double?), moment(Moment), marked(text: String, NSRange), rows([[String]]), inView(Bool) }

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
    case let (.rows(want), .rows(now)?):
      let want = want.map(tidy)
      return want.count == now.count && now.allSatisfy { $0.contains(where: want.contains) } && want.allSatisfy { name in now.contains { $0.contains(name) } }
    case let (.edge(edge), .number(now, _, _)?): return sameNumber(now, edge.place)
    case let (.inView, .inView(isThere)?): return isThere
    default: return nil
    }
  }
}
enum Verdict: Equatable { case done(Proof), sent, other, failed }

/// What told that a step is done. The first in this order is named; from `picture` on they are weak.
enum Proof: String, CaseIterable {
  case windowGone = "window-gone", targetGone = "target-gone", newWindow = "new-window"
  case state, keys, text, caret, clipboard, bar, moved, goal, arrived, picture, title, size, name
}

/// A change that can also come by itself, as of a clock. It counts only where that part of the window is known to stand still.
enum Weak: Hashable {
  case tile(Int), title, size, name
  var proof: Proof {
    switch self { case .tile: return .picture; case .title: return .title; case .size: return .size; case .name: return .name }
  }
}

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

  /// The squares that a place touches.
  struct Area {
    let columns: Range<Int>, rows: Range<Int>, across: Int
    var all: [Int] { rows.flatMap { y in columns.map { y * across + $0 } } }
    func has(_ part: Int) -> Bool { columns.contains(part % across) && rows.contains(part / across) }
  }
  /// `place` is in the same points as `window`. Nil when it lies outside.
  func under(_ place: CGRect, in window: CGRect) -> Area? {
    let cut = place.intersection(window)
    guard cut.width > 0, cut.height > 0 else { return nil }
    func span(_ from: CGFloat, _ to: CGFloat, _ whole: CGFloat, _ pixels: Int) -> Range<Int> {
      let part = whole / CGFloat(pixels) * CGFloat(Tiles.side)
      return Int(from / part)..<Int((to / part).rounded(.up))
    }
    return Area(columns: span(cut.minX - window.minX, cut.maxX - window.minX, window.width, width), rows: span(cut.minY - window.minY, cut.maxY - window.minY, window.height, height), across: Tiles.count(width))
  }
}

/// What was read right before or after a step. nil: not read, and that is never a change.
struct Witness {
  var windowThere: Bool?, window: CGRect?, title: String?
  /// All windows of the program.
  var windows: Set<UInt32>?
  /// `target`: its place. For a drag it is that of the piece; a key or a scroll need not have one.
  var targetThere: Bool?, target: CGRect?, name: String?
  /// A check box or radio button: its state tells, so its press is never judged by the picture.
  var stateful = false
  /// A field in a window behind: its press only asks for the keys, so nothing but who has them then tells.
  var asksKeys = false
  /// Neither a control nor a field, as the window itself that has the keys: what changes on it after a key is no flash of its own.
  var holds = false
  /// An item of a menu that is open: a menu closes whatever its item does, so neither that nor what goes back with it tells. `on` is then whether the
  /// pop-up button that the menu belongs to shows the item. `noMenu`: the picture from before the menu opened, nil when there was none.
  var inMenu = false, noMenu: Tiles?
  /// After such a step: the control under the real pointer, which rests where the item was and lights up what lies there.
  var lit: CGRect?
  /// Whether a menu of the program was drawn.
  var menuOpen: Bool?
  var on: Int?, selected: Bool?, open: Bool?
  /// Of the target, whoever has the keys by now; for `mark` the caret is that of the field the target is or lies in. `count` is in UTF-16 units, as macOS counts.
  var text: String?, count: Int?, caret: NSRange?
  /// Who has the keys. That nobody has them is a value of its own, not nil. `keysFrame`: only of a field, for `mark` of anything.
  var keys: AnyHashable?, keysInField: Bool?, keysFrame: CGRect?
  /// Whether the target itself is a field and has them. For `mark`: whether a field that opened in the target has them, which was none before.
  var targetHasKeys: Bool?
  var barX: Double?, barY: Double?, clipboard: Int?
  var tiles: Tiles?
  /// Of a control that is to show something: what it shows, and how far it was seen to go at once.
  var shown: Shown?, step: Double?
  /// After a press on a row: whether that row alone is chosen.
  var alone: Bool?

  fileprivate var length: Int? { text?.utf16.count ?? count }
}

private func differs<T: Equatable>(_ old: T?, _ new: T?) -> Bool {
  guard let old, let new else { return false }
  return old != new
}

private extension Want {
  /// Each of these is enough alone.
  func strong(_ old: Witness) -> Set<Proof> {
    let press: Set<Proof> = [.windowGone, .targetGone, .newWindow, .state, .keys]
    switch self {
    case .press where old.inMenu: return [.windowGone, .newWindow, .state]
    case .press: return old.asksKeys ? press.subtracting([.state]) : press.union([.goal])
    case .mark: return press.union([.caret])
    case .key: return press.union([.text, .caret])
    case .menu, .hover: return [.newWindow]
    case .fill, .type: return [.text]
    case .copy: return [.clipboard]
    case .scroll: return [.bar]
    case .drag: return [.targetGone, .moved]
    case .draw: return []
    case .goal, .row: return [.goal]
    }
  }

  func shows(_ proof: Proof, _ old: Witness, _ new: Witness) -> Bool {
    switch proof {
    case .windowGone: return old.windowThere == true && new.windowThere == false
    case .targetGone: return old.targetThere == true && new.targetThere == false
    case .newWindow: return old.windows.flatMap { was in new.windows.map { !$0.isSubset(of: was) } } ?? false
    case .state: return differs(old.on, new.on) || differs(old.selected, new.selected) || differs(old.open, new.open)
    case .keys:
      if case .key = self { return differs(old.keys, new.keys) }
      if case .mark = self { return new.targetHasKeys == true && differs(old.keys, new.keys) }
      // A press on a field wants the keys there, and has them also when they were there before.
      return new.targetHasKeys == true || !old.asksKeys && differs(old.keys, new.keys) && new.keysInField == true
    case .text: return texts(old, new)
    case .caret:
      if case .mark = self, new.caret?.length == 0 { return false } // the caret goes wherever a field is clicked
      return differs(old.caret, new.caret)
    case .clipboard: return differs(old.clipboard, new.clipboard)
    case .bar:
      guard case let .scroll(x, y) = self, x || y else { return false }
      return (!x || differs(old.barX, new.barX)) && (!y || differs(old.barY, new.barY))
    case .moved: return differs(old.target, new.target)
    case .goal: return reached(old, new) == true
    case .arrived, .picture, .title, .size, .name: return false
    }
  }

  /// Nil: it could not be read, or nothing was to be reached.
  func reached(_ old: Witness, _ new: Witness) -> Bool? {
    switch self {
    case let .goal(goal): return goal.stands(in: new.shown, before: old.shown, step: new.step)
    case .row: return new.alone
    case .press: return new.alone == true ? true : nil // a program may do something else with a click on a row
    default: return nil
    }
  }

  private func texts(_ old: Witness, _ new: Witness) -> Bool {
    switch self {
    case let .fill(text): return sameText(new.text, text) == true
    case let .type(text):
      // What the field held before proves nothing: it has to hold it once more than then, or nothing else.
      func times(_ s: String?) -> Int { text.isEmpty ? 0 : (s?.components(separatedBy: text).count ?? 1) - 1 }
      if differs(old.text, new.text), times(new.text) > times(old.text) || new.text == text { return true }
      guard !text.isEmpty, let was = old.length, let now = new.length else { return false }
      return now - was == text.utf16.count
    default: return differs(old.text, new.text) || differs(old.count, new.count)
    }
  }
}

/// How far a focus ring reaches out of its element, in points.
private let ringPt: CGFloat = 4

/// The tiles that changed, without those over the target and over the field with the keys, which are `hidden`: a press flash, a focus ring and a caret
/// prove nothing. Nor does the ring of a button or the grey of a list that lost the keys to a click that is to mark text, unless the click was inside of it.
/// Only a drawing shows on its target itself. The small picture smears each of them by up to one of its pixels.
/// An item of an open menu is drawn in the menu's own window, so nothing of it is in this picture; but what looks as it did before the menu opened, as
/// the ring around what was clicked for it, only went back. Nor does what then lights up under the real pointer tell anything.
/// Nil: the two could not be compared, for want of a picture or of who has the keys.
private func tilesChanged(_ want: Want, _ old: Witness, _ new: Witness) -> (shown: [Int], hidden: Int)? {
  guard let was = old.tiles, let now = new.tiles else { return nil }
  guard was.fits(now), let window = old.window, new.window?.size == window.size else { return ([], 0) }
  let reach = ringPt + window.width / CGFloat(now.width)
  var hidden: [Tiles.Area] = [], flashes = true
  let noMenu = old.noMenu.flatMap { $0.fits(now) ? $0 : nil }
  switch want {
  case .press where noMenu != nil: flashes = false
  case .draw: flashes = false
  case .key: flashes = !old.holds
  case .scroll: break
  default: guard old.target != nil else { return ([], 0) } // its flash could be anywhere
  }
  var keysMoved = false
  if case .mark = want { keysMoved = differs(old.keys, new.keys) }
  for look in [old, new] {
    guard let inField = look.keysInField, !inField || look.keysFrame != nil else { return nil } // so could the caret
    let isBeside = keysMoved && look.keysFrame.map { frame in old.target.map(frame.contains) == false } == true
    for place in [flashes ? look.target : nil, inField || isBeside ? look.keysFrame : nil, look.lit] {
      if let place, let window = look.window, let area = now.under(place.insetBy(dx: -reach, dy: -reach), in: window) { hidden.append(area) }
    }
  }
  let changed = now.parts.indices.filter { !Tiles.same(was.parts[$0], now.parts[$0]) }, shown = changed.filter { i in
    !hidden.contains { $0.has(i) } && noMenu.map { Tiles.same($0.parts[i], now.parts[i]) } != true
  }
  return (shown, changed.count - shown.count)
}

/// The weak changes that this kind of step could explain, the picture first.
func weakChanges(_ want: Want, _ old: Witness, _ new: Witness) -> [Weak] {
  func tiles() -> [Weak] { tilesChanged(want, old, new)?.shown.map { .tile($0) } ?? [] }
  switch want {
  case .menu, .copy, .fill, .type, .goal, .row: return []
  case .press where old.stateful || old.asksKeys, .mark where old.stateful: return []
  case .scroll(x: true, y: true): return [] // a picture does not tell whether it went both ways
  case .scroll, .draw: return tiles()
  case .press, .mark, .key, .hover, .drag:
    return tiles() + (differs(old.title, new.title) ? [.title] : [])
      + (differs(old.window?.size, new.window?.size) ? [.size] : []) + (differs(old.name, new.name) ? [.name] : [])
  }
}

/// `left`: false only when the step provably never went out. `proven`: whether that part stands still when nothing is done. `changed`: whether it is
/// different since the step also from what it stood at; the look right before may have been a shade off from that. `counts`: whether a proof that this look
/// shows still speaks for the step.
func judge(_ want: Want, _ before: Witness, _ after: Witness, left: Bool, counts: (Proof) -> Bool = { _ in true }, changed: (Weak) -> Bool = { _ in true }, proven: (Weak) -> Bool) -> Verdict {
  guard left else { return .failed }
  let strong = want.strong(before)
  if let proof = Proof.allCases.first(where: { strong.contains($0) && counts($0) && want.shows($0, before, after) }) { return .done(proof) }
  /// A name has no looks of its own before the step, so the tiles under it speak for it.
  func nameStood() -> Bool {
    guard let window = before.window, let target = before.target, let under = before.tiles?.under(target, in: window) else { return false }
    return under.all.allSatisfy { proven(.tile($0)) }
  }
  if let weak = weakChanges(want, before, after).first(where: { changed($0) && (proven($0) || ($0 == .name && nameStood())) }) { return .done(weak.proof) }
  if case let .fill(text) = want, sameText(after.text, text) == false { return .other }
  if want.reached(before, after) == false { return .other }
  return .sent
}

/// Which parts of one window stood still. It is shown every look that happens, also those right before and after a step.
struct Stillness {
  /// How long a part has to stand, and how long after a step a change is taken as its effect.
  static let stillNs: UInt64 = 1_100_000_000, effectNs: UInt64 = 400_000_000
  /// How far apart two looks may be for the time between them to count as standing: what blinks can look the same twice.
  static let gapNs: UInt64 = 450_000_000
  /// What is known of one part, whatever it is.
  private struct Stand {
    /// `changed`: when it was first seen as it is now. `since`: from when on it is known to have stood, `until`: when it was last seen.
    var changed: UInt64, since: UInt64, until: UInt64
    /// `due`: a step went out, and this part has not changed since. `atStep`: whether it was proven then.
    var proven = false, due = false, atStep = false
    init(_ ns: UInt64) { changed = ns; since = ns; until = ns }
    var stood: Bool { until - since >= stillNs }

    mutating func saw(_ same: Bool, at ns: UInt64, stepped: UInt64) {
      if same {
        if !proven, ns > until + gapNs { since = ns }
        until = max(until, ns)
        proven = proven || stood
      } else {
        // The first change right after a step is its effect. Any other came by itself.
        proven = proven && due && ns <= stepped + effectNs
        changed = ns; since = ns; until = ns; due = false
      }
    }
  }
  enum Standing { case no, notYet, stood }

  private var words: [Weak: (value: AnyHashable, stand: Stand)] = [:]
  /// Each square as it was first seen since it stands, not as in the last look: so a slow fade adds up to a change too.
  private var grid: Tiles?, squares: [Stand] = []
  private(set) var steppedNs: UInt64 = 0
  /// The last picture while no menu of the program was open.
  private(set) var noMenu: Tiles?

  mutating func see(at ns: UInt64, _ look: Witness) {
    guard ns >= steppedNs else { return } // begun before the step, arrived after it
    if let size = look.window?.size, let was = words[.size], was.value != AnyHashable(Size(size)) { grid = nil; noMenu = nil }
    if look.menuOpen == false, let tiles = look.tiles { noMenu = tiles }
    if let tiles = look.tiles {
      if grid?.fits(tiles) == true {
        for i in squares.indices {
          let same = Tiles.same(grid!.parts[i], tiles.parts[i])
          squares[i].saw(same, at: ns, stepped: steppedNs)
          if !same { grid!.parts[i] = tiles.parts[i] }
        }
      } else { grid = tiles; squares = tiles.parts.map { _ in Stand(ns) } }
    }
    if let title = look.title { note(.title, title, ns) }
    if let size = look.window?.size { note(.size, Size(size), ns) }
    if let name = look.name { note(.name, name, ns) }
  }

  /// A step went out; its first look comes next. Nothing is forgotten, so that a list that writes into one place again and again need not wait each time.
  mutating func step(at ns: UInt64) {
    func told(_ s: inout Stand) { s.due = true; s.atStep = s.proven }
    for i in squares.indices { told(&squares[i]) }
    for part in words.keys { told(&words[part]!.stand) }
    steppedNs = ns
  }

  /// Whether it changes by steps only. For the time of the last step: as it was known then.
  func proven(_ part: Weak, at ns: UInt64) -> Bool {
    guard part != .name, let s = stand(part) else { return false } // the looks before may have been at another target
    return ns <= steppedNs ? s.atStep : s.proven
  }
  /// Whether it changed since the last step.
  func changed(_ part: Weak) -> Bool { stand(part).map { $0.changed >= steppedNs } == true }

  /// For a change that is not proven: whether the last one came after the step, but not after `last`, and has stood since then.
  func standing(_ part: Weak, last: UInt64) -> Standing {
    guard let s = stand(part), s.changed >= steppedNs, s.changed <= last else { return .no }
    return s.stood ? .stood : .notYet
  }

  private struct Size: Hashable { let w: CGFloat, h: CGFloat; init(_ s: CGSize) { w = s.width; h = s.height } }
  private func stand(_ part: Weak) -> Stand? {
    guard case let .tile(i) = part else { return words[part]?.stand }
    return grid != nil && squares.indices.contains(i) ? squares[i] : nil
  }
  private mutating func note(_ part: Weak, _ value: AnyHashable, _ ns: UInt64) {
    guard var now = words[part] else { words[part] = (value, Stand(ns)); return }
    now.stand.saw(now.value == value, at: ns, stepped: steppedNs)
    now.value = value
    words[part] = now
  }
}

/// When to look on after a `see` or a step, so that the next step finds a ledger that knows what stands still.
struct LookingOn {
  static let everyNs: UInt64 = 150_000_000, quietNs: UInt64 = 1_200_000_000, mostNs: UInt64 = 3_000_000_000
  private var last = Witness(), startNs: UInt64?, changedNs: UInt64 = 0

  /// `begun`: when this look began. The time of the next one, or nil when nothing changed for long enough, the time is over or the window is gone.
  mutating func next(after look: Witness, begun ns: UInt64) -> UInt64? {
    guard look.windowThere != false else { return nil }
    let start = startNs ?? ns
    startNs = start
    if isNew(last.window, look.window) || isNew(last.windows, look.windows) || isNew(last.title, look.title) { changedNs = ns }
    // The picture is compared with the first one since the last change, as in the ledger.
    if let tiles = look.tiles, last.tiles?.same(as: tiles) != true { changedNs = ns; last.tiles = tiles }
    // What could not be read this time is not forgotten.
    last.window = look.window ?? last.window; last.windows = look.windows ?? last.windows; last.title = look.title ?? last.title
    return ns >= changedNs + Self.quietNs || ns >= start + Self.mostNs ? nil : ns + Self.everyNs
  }
  private func isNew<T: Equatable>(_ old: T?, _ now: T?) -> Bool { now != nil && now != old }
}

/// The looks from off the work queue wait here until it asks for them. One round of looking at a time: a look counts only while its round is on.
struct Inbox {
  struct Look { let ns: UInt64, id: CGWindowID, pid: pid_t, seen: Witness }
  private var round = 0, looks: [Look] = []

  mutating func begin() -> Int { round += 1; return round }
  mutating func end() { round += 1 }
  func isOn(_ it: Int) -> Bool { it == round }
  mutating func put(_ look: Look, of it: Int) { if isOn(it) { looks.append(look) } }
  /// Oldest first, each only once.
  mutating func take() -> [Look] { defer { looks = [] }; return looks.sorted { $0.ns < $1.ns } }
}

private let betweenNs: UInt64 = 40_000_000
/// How long a wait for a change to stand may last, counted from the end of `effectNs`. Only pictures that keep coming late reach it.
private let waitMostNs = 3 * Stillness.stillNs
/// "Nothing changed" is told after so many looks, however long each takes, or once `waitMostNs` has gone by since the step.
private let looksLeast = 3

/// Why a step is not called done, in numbers and fixed words only: never a text, title or name.
struct Why {
  enum Ended: String { case time, proof = "proof-missing", brake, picture = "no-picture" }
  /// Whether this kind of step is told by a picture at all.
  let pictured: Bool
  /// Looks after the step, and those of them without a picture. `gapNs`: the longest time from the start of one to that of the next.
  private(set) var looks = 0, blind = 0, longestNs: UInt64 = 0, gapNs: UInt64 = 0
  /// Whether the look before the step had a picture.
  fileprivate(set) var before = false
  /// Of the last picture that could be compared: tiles that changed, those that did so where it proves nothing, and those that had not stood long enough.
  fileprivate(set) var changed = 0, hidden = 0, standing = 0
  /// The brake, unless the watch comes to an end by itself.
  fileprivate(set) var ended = Ended.brake
  private var beganNs: UInt64?

  init(pictured: Bool) { self.pictured = pictured }
  fileprivate mutating func looked(from began: UInt64, to over: UInt64, picture: Bool) {
    looks += 1
    if pictured, !picture { blind += 1 }
    longestNs = max(longestNs, over - began); gapNs = max(gapNs, beganNs.map { began - $0 } ?? 0); beganNs = began
  }
  var json: Json {
    ["looks": looks, "blind": blind, "longestMs": Int(longestNs / 1_000_000), "gapMs": Int(gapNs / 1_000_000), "before": before,
     "changed": changed, "hidden": hidden, "standing": standing, "ended": ended.rawValue]
  }
}

// MARK: what has to be reached

/// The one rule for whatever a step has to reach. A program can show the wanted state for a moment and put the old one back, or take it late: so the wanted
/// one counts once it is seen on two looks this far apart and nothing else between them, and the old one never counts as another.
struct Reach<State: Equatable> {
  private let old: State?, already: Bool
  private var last: State?, wanted = false, since: UInt64 = 0
  /// `old`: before the step; nil when that was not read, and then no other state can be told from it. `already`: it was right before the step.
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

/// Looks until the state is reached or another one stands; an unchanged one is `sent` in the end. `last`: as it was seen then.
func settled<State: Equatable>(from old: State?, now: () -> UInt64, sleep: () throws -> Void, wanted: (State) -> Bool, look: () -> State?) rethrows -> (verdict: Verdict, last: State?) {
  var rule = Reach(from: old, already: old.map(wanted) == true)
  let end = now() + reachMostNs
  while true {
    let began = now(), seen = look()
    if let verdict = rule.saw(seen, wanted: seen.map(wanted), from: began, to: now()) { return (verdict, seen) }
    guard began < max(end, rule.dueNs ?? 0) else { return (.sent, seen) }
    try sleep()
  }
}

/// What of a look the rule above is about.
private enum StateSeen: Equatable { case shown(Shown), alone(Bool), text(String), marks(on: Int?, selected: Bool?, open: Bool?, alone: Bool?) }
private extension Want {
  /// Nil: nothing was read of it, or the step has nothing to reach. A scroll is over when it is there.
  func held(_ look: Witness) -> StateSeen? {
    switch self {
    case .goal(.edge), .goal(.inView): return nil
    case .goal: return look.shown.map(StateSeen.shown)
    case .row: return look.alone.map(StateSeen.alone)
    case .fill: return look.text.map(StateSeen.text)
    case .press, .mark, .key: return .marks(on: look.on, selected: look.selected, open: look.open, alone: look.alone)
    default: return nil
    }
  }
  /// Whether the step names the state itself; a press only wants another one than before.
  var namesState: Bool { switch self { case .goal, .row: return true; default: return false } }
  var isFill: Bool { if case .fill = self { return true } else { return false } }
  /// Whether a window that comes or goes proves it.
  var opensWindows: Bool { switch self { case .press, .mark, .key: return true; default: return false } }
}

/// Looks at once and then again until the first proof, for `effectNs` at most; longer only while a change that is not proven may still come to stand, or
/// what has to be reached is not. A look without a picture ends no such wait. When none of them had one, there is one more look. The ledger must have seen
/// `before` and been told of the step. `late`: only the windows. A program can open one after the time in which anything else counts, so a step that can do
/// that and has shown nothing at all is given until `stillNs` for it. On a slow Mac, where `effectNs` is over before `looksLeast` looks, both go on for longer.
/// But a change first seen in one of those longer looks came by itself: only a window, or a state or the text of a fill that the step names, still tells there.
/// `once`: the first look that shows the text of a fill is enough, since somebody else takes the second one.
/// A menu blinks and closes before its item does anything. So for an item all of these times begin with the first look that finds no menu, or at `stillNs`
/// while one stays open.
func watched(_ want: Want, _ before: Witness, left: Bool, once: Bool = false, _ ledger: inout Stillness, _ why: inout Why, now: () -> UInt64, sleep: (UInt64) throws -> Void, look: () throws -> Witness, late: () throws -> Witness) rethrows -> Verdict {
  guard left else { return .failed }
  let stepped = now()
  var end = stepped + Stillness.effectNs, isOpen = before.inMenu
  /// The time was over before there were enough looks.
  var isSlow = false
  /// The changed tiles of the last picture that could be compared. Nil: there was none yet.
  var seen: [Weak]?, extra = false
  /// Something changed in one of the looks, though it may have gone back since.
  var hasMoved = false
  var rule = Reach(from: want.namesState ? want.held(before) : nil, already: want.namesState && want.reached(before, before) == true)
  /// The last time at which a change has to be seen to count: that of the second look where only one began in time.
  var seenBy = end
  /// The state that proves the step was seen in time and in every look since, so a later one may confirm it.
  var isHeld = false
  why.before = before.tiles != nil
  while true {
    let began = now()
    if why.looks == 1, began > end { seenBy = began }
    let after = try look()
    ledger.see(at: began, after)
    if isOpen, began < stepped + Stillness.stillNs {
      isOpen = after.menuOpen == true
      end = began + Stillness.effectNs
      seenBy = max(seenBy, end)
    }
    func counts(_ proof: Proof) -> Bool {
      if began <= seenBy || want.namesState { return true }
      switch proof {
      case .windowGone, .newWindow: return true
      case .state, .goal: return isHeld
      case .text: return want.isFill
      default: return false
      }
    }
    var verdict = judge(want, before, after, left: left, counts: counts, changed: { ledger.standing($0, last: seenBy) != .no }) {
      if ledger.standing($0, last: seenBy) == .stood { return true }
      // What goes back as a menu closes may fade, and looks new on its way.
      if case .tile = $0, before.noMenu != nil, ledger.changed($0) { return false }
      return ledger.proven($0, at: ledger.steppedNs)
    }
    let over = now()
    why.looked(from: began, to: over, picture: after.tiles != nil)
    let held = want.held(after)
    if let held {
      let there = verdict == .done(.state) || verdict == .done(.goal) || want.isFill && verdict == .done(.text)
      isHeld = there
      let told = rule.saw(held, wanted: want.namesState ? want.reached(before, after) : there, from: began, to: over)
      if there, want.isFill, once { return verdict }
      // What the field held before was not read, so another text of a fill is told by the time alone.
      if there || verdict == .other && !want.isFill { verdict = told == nil ? .sent : told == .other ? .other : verdict }
      if verdict == .other, over >= end { return .other }
    }
    if case .done = verdict { return verdict }
    /// The next look may be the one that tells.
    let due = held == nil ? 0 : rule.dueNs ?? 0
    let weak = weakChanges(want, before, after)
    if let tiles = tilesChanged(want, before, after) {
      seen = weak.filter { $0.proof == .picture }
      why.changed = tiles.shown.count; why.hidden = tiles.hidden
    }
    let isQuiet = weak.isEmpty && seen?.isEmpty != false
    if !isQuiet, began < end { hasMoved = true }
    func notYet(_ part: Weak) -> Bool { ledger.standing(part, last: seenBy) == .notYet }
    why.standing = seen?.filter(notYet).count ?? 0
    let waits = why.standing > 0 || weak.contains(where: notYet)
    let most = want.namesState && held != nil && want.reached(before, after) != nil ? stepped + reachMostNs : waits ? end + waitMostNs : end
    let tooFew = verdict == .sent && !hasMoved && why.looks < looksLeast && over < stepped + waitMostNs
    if tooFew, over >= end { isSlow = true }
    // A state that was seen in time is given the look that confirms it, however long the looks take.
    guard over < most || began < (isHeld ? due : min(due, most + reachNs)) || tooFew else {
      if !extra, why.before, why.blind == why.looks { extra = true; continue }
      if verdict == .sent, !hasMoved, want.opensWindows {
        let last = isSlow ? min(over + Stillness.stillNs - Stillness.effectNs, stepped + waitMostNs) : end + Stillness.stillNs - Stillness.effectNs
        while true {
          let began = now(), after = try late()
          if let proof = [Proof.windowGone, .newWindow].first(where: { want.shows($0, before, after) }) { return .done(proof) }
          guard began < last else { break }
          let next = min(last, began + betweenNs), over = now()
          if next > over { try sleep(next - over) }
        }
      }
      why.ended = why.pictured && seen == nil ? .picture : isQuiet ? .time : .proof
      return verdict
    }
    var next = waits || over >= end ? began + betweenNs : min(end, began + betweenNs)
    if want.isFill, due > over { next = min(next, due) } // a form waits no longer than it has to
    if next > over { try sleep(next - over) }
  }
}

// MARK: a drag from one window into another

/// What was read of both windows. nil: not read, and that is never a change.
struct Crossing {
  struct Kind: Hashable { let role: String, name: String }
  /// Of what is dragged.
  var startThere: Bool?, start: CGRect?
  /// How many of each the end's window holds.
  var holds: [Kind: Int]?
  /// It shows a question or a message of its own, which may as well say that it takes nothing.
  var asks = false
  /// The length of the text it was let go on.
  var count: Int?
  var window: CGRect?, tiles: Tiles?
}

/// The picture of the start tells nothing, since a refused thing flies back there. `marked`: where the pointer itself lights something up.
/// `stood`: whether that square changed by the step and stands since.
func judge(_ old: Crossing, _ new: Crossing, marked: [CGRect], stood: (Int) -> Bool) -> Verdict {
  if old.startThere == true && new.startThere == false { return .done(.targetGone) }
  if differs(old.start, new.start) { return .done(.moved) }
  if new.asks { return .sent }
  if let was = old.count, let now = new.count, now > was { return .done(.text) }
  if let was = old.holds, let now = new.holds {
    // A clock shows another text in the same place: only one more of its role has arrived.
    func all(_ role: String, _ of: [Crossing.Kind: Int]) -> Int { of.reduce(0) { $0 + ($1.key.role == role ? $1.value : 0) } }
    if now.contains(where: { $0.value > was[$0.key] ?? 0 && all($0.key.role, now) > all($0.key.role, was) }) { return .done(.arrived) }
  }
  guard let was = old.tiles, let now = new.tiles, was.fits(now), let window = old.window, new.window?.size == window.size else { return .sent }
  let reach = ringPt + window.width / CGFloat(now.width), hidden = marked.compactMap { now.under($0.insetBy(dx: -reach, dy: -reach), in: window) }
  return now.parts.indices.contains { i in !Tiles.same(was.parts[i], now.parts[i]) && !hidden.contains { $0.has(i) } && stood(i) } ? .done(.picture) : .sent
}

/// Decides only once nothing can be flying any more, by what stands then. The ledger is that of the end's window, and was told of the release.
/// `whole`: before that only the picture is needed.
func crossed(_ before: Crossing, marked: [CGRect], _ ledger: inout Stillness, now: () -> UInt64, sleep: (UInt64) throws -> Void, look: (_ whole: Bool) throws -> Crossing) rethrows -> Verdict {
  let out = now(), settled = out + Stillness.stillNs, last = settled + Stillness.effectNs
  while true {
    let began = now(), after = try look(began >= settled)
    ledger.see(at: began, Witness(window: after.window, tiles: after.tiles))
    if began >= settled {
      let verdict = judge(before, after, marked: marked) { ledger.proven(.tile($0), at: .max) || ledger.standing(.tile($0), last: out + Stillness.effectNs) == .stood }
      if verdict != .sent || began >= last { return verdict }
    }
    let next = began + LookingOn.everyNs, over = now()
    if next > over { try sleep(next - over) }
  }
}
