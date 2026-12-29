// The one rule for the result of a step: what is different after it, never what the program answered. Design: docs/plans/desktop-one-rule-t2081.md.
// The idea is that of agent-desktop (Apache-2.0, github.com/vercel-labs/agent-desktop), written anew. No call to macOS in here.
import CoreGraphics
import Foundation

/// `scroll`: which ways were asked for.
enum Want { case press, menu, drag, hover, key, copy, fill(String), type(String), scroll(x: Bool, y: Bool), draw }
enum Verdict: Equatable { case done(Proof), sent, other, failed }

/// What told that a step is done. The first in this order is named; from `picture` on they are weak.
enum Proof: String, CaseIterable {
  case windowGone = "window-gone", targetGone = "target-gone", newWindow = "new-window"
  case state, keys, text, caret, clipboard, bar, moved, picture, title, size, name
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
  var on: Int?, selected: Bool?, open: Bool?
  /// Of the target, whoever has the keys by now. `count` is in UTF-16 units, as macOS counts.
  var text: String?, count: Int?, caret: NSRange?
  /// Who has the keys. That nobody has them is a value of its own, not nil. `keysFrame`: only of a field.
  var keys: AnyHashable?, keysInField: Bool?, keysFrame: CGRect?
  /// Whether the target itself is a field and has them.
  var targetHasKeys: Bool?
  var barX: Double?, barY: Double?, clipboard: Int?
  var tiles: Tiles?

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
    case .press: return old.asksKeys ? press.subtracting([.state]) : press
    case .key: return press.union([.text, .caret])
    case .menu, .hover: return [.newWindow]
    case .fill, .type: return [.text]
    case .copy: return [.clipboard]
    case .scroll: return [.bar]
    case .drag: return [.targetGone, .moved]
    case .draw: return []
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
      // A press on a field wants the keys there, and has them also when they were there before.
      return new.targetHasKeys == true || !old.asksKeys && differs(old.keys, new.keys) && new.keysInField == true
    case .text: return texts(old, new)
    case .caret: return differs(old.caret, new.caret)
    case .clipboard: return differs(old.clipboard, new.clipboard)
    case .bar:
      guard case let .scroll(x, y) = self, x || y else { return false }
      return (!x || differs(old.barX, new.barX)) && (!y || differs(old.barY, new.barY))
    case .moved: return differs(old.target, new.target)
    case .picture, .title, .size, .name: return false
    }
  }

  private func texts(_ old: Witness, _ new: Witness) -> Bool {
    switch self {
    case let .fill(text): return sameText(new.text, text) == true
    case let .type(text):
      if differs(old.text, new.text), new.text?.contains(text) == true { return true }
      guard !text.isEmpty, let was = old.length, let now = new.length else { return false }
      return now - was == text.utf16.count
    default: return differs(old.text, new.text) || differs(old.count, new.count)
    }
  }
}

/// How far a focus ring reaches out of its element, in points.
private let ringPt: CGFloat = 4

/// The tiles that changed, without those over the target and over the field with the keys: a press flash, a focus ring and a caret prove nothing.
/// Only a drawing shows on its target itself. The small picture smears each of them by up to one of its pixels.
private func tilesChanged(_ want: Want, _ old: Witness, _ new: Witness) -> [Int] {
  guard let was = old.tiles, let now = new.tiles, was.fits(now), let window = old.window, new.window?.size == window.size else { return [] }
  let reach = ringPt + window.width / CGFloat(now.width)
  var hidden: [Tiles.Area] = [], flashes = true
  switch want {
  case .draw: flashes = false
  case .key, .scroll: break
  default: guard old.target != nil else { return [] } // its flash could be anywhere
  }
  for look in [old, new] {
    guard let inField = look.keysInField, !inField || look.keysFrame != nil else { return [] } // so could the caret
    for place in [flashes ? look.target : nil, inField ? look.keysFrame : nil] {
      if let place, let window = look.window, let area = now.under(place.insetBy(dx: -reach, dy: -reach), in: window) { hidden.append(area) }
    }
  }
  return now.parts.indices.filter { i in !Tiles.same(was.parts[i], now.parts[i]) && !hidden.contains { $0.has(i) } }
}

/// The weak changes that this kind of step could explain, the picture first.
func weakChanges(_ want: Want, _ old: Witness, _ new: Witness) -> [Weak] {
  switch want {
  case .menu, .copy, .fill, .type: return []
  case .press where old.stateful || old.asksKeys: return []
  case .scroll(x: true, y: true): return [] // a picture does not tell whether it went both ways
  case .scroll, .draw: return tilesChanged(want, old, new).map { .tile($0) }
  case .press, .key, .hover, .drag:
    return tilesChanged(want, old, new).map { .tile($0) } + (differs(old.title, new.title) ? [.title] : [])
      + (differs(old.window?.size, new.window?.size) ? [.size] : []) + (differs(old.name, new.name) ? [.name] : [])
  }
}

/// `left`: false only when the step provably never went out. `proven`: whether that part stands still when nothing is done. `changed`: whether it is
/// different since the step also from what it stood at; the look right before may have been a shade off from that.
func judge(_ want: Want, _ before: Witness, _ after: Witness, left: Bool, changed: (Weak) -> Bool = { _ in true }, proven: (Weak) -> Bool) -> Verdict {
  guard left else { return .failed }
  let strong = want.strong(before)
  if let proof = Proof.allCases.first(where: { strong.contains($0) && want.shows($0, before, after) }) { return .done(proof) }
  /// A name has no looks of its own before the step, so the tiles under it speak for it.
  func nameStood() -> Bool {
    guard let window = before.window, let target = before.target, let under = before.tiles?.under(target, in: window) else { return false }
    return under.all.allSatisfy { proven(.tile($0)) }
  }
  if let weak = weakChanges(want, before, after).first(where: { changed($0) && (proven($0) || ($0 == .name && nameStood())) }) { return .done(weak.proof) }
  if case let .fill(text) = want, sameText(after.text, text) == false { return .other }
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

  mutating func see(at ns: UInt64, _ look: Witness) {
    guard ns >= steppedNs else { return } // begun before the step, arrived after it
    if let size = look.window?.size, let was = words[.size], was.value != AnyHashable(Size(size)) { grid = nil }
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

/// Looks at once and then again until the first proof, for `effectNs` at most; longer only while a change that is not proven may still come to stand.
/// The ledger must have seen `before` and been told of the step.
func watched(_ want: Want, _ before: Witness, left: Bool, _ ledger: inout Stillness, now: () -> UInt64, sleep: (UInt64) throws -> Void, look: () throws -> Witness) rethrows -> Verdict {
  guard left else { return .failed }
  let end = now() + Stillness.effectNs
  while true {
    let began = now(), after = try look()
    ledger.see(at: began, after)
    let verdict = judge(want, before, after, left: left, changed: ledger.changed) { ledger.proven($0, at: ledger.steppedNs) || ledger.standing($0, last: end) == .stood }
    if case .done = verdict { return verdict }
    let waits = weakChanges(want, before, after).contains { ledger.standing($0, last: end) == .notYet }, over = now()
    guard waits || over < end else { return verdict }
    let next = waits ? began + betweenNs : min(end, began + betweenNs)
    if next > over { try sleep(next - over) }
  }
}
