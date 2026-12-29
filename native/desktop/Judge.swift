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

/// A small picture of the whole window as one hash for each tile, row by row. `width` and `height` are its pixels.
struct Tiles: Equatable {
  static let side = 8
  let width: Int, height: Int, hashes: [UInt64]

  func fits(_ other: Tiles) -> Bool { width == other.width && height == other.height && hashes.count == other.hashes.count }
  /// The tiles that a place, in the same points as `window`, touches.
  func under(_ place: CGRect, in window: CGRect) -> Set<Int> {
    let cut = place.intersection(window)
    guard cut.width > 0, cut.height > 0 else { return [] }
    func span(_ from: CGFloat, _ to: CGFloat, _ whole: CGFloat, _ pixels: Int) -> Range<Int> {
      let tile = whole / CGFloat(pixels) * CGFloat(Tiles.side)
      return Int(from / tile)..<Int((to / tile).rounded(.up))
    }
    let across = (width + Tiles.side - 1) / Tiles.side
    let columns = span(cut.minX - window.minX, cut.maxX - window.minX, window.width, width), rows = span(cut.minY - window.minY, cut.maxY - window.minY, window.height, height)
    return Set(rows.flatMap { y in columns.map { y * across + $0 } })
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
  var strong: Set<Proof> {
    let press: Set<Proof> = [.windowGone, .targetGone, .newWindow, .state, .keys]
    switch self {
    case .press: return press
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
      return new.targetHasKeys == true || differs(old.keys, new.keys) && new.keysInField == true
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
/// Only a drawing shows on its target itself.
private func tilesChanged(_ want: Want, _ old: Witness, _ new: Witness) -> [Int] {
  guard let was = old.tiles, let now = new.tiles, was.fits(now), let window = old.window, new.window?.size == window.size else { return [] }
  var hidden: Set<Int> = [], flashes = true
  switch want {
  case .draw: flashes = false
  case .key, .scroll: break
  default: guard old.target != nil else { return [] } // its flash could be anywhere
  }
  for look in [old, new] {
    guard let inField = look.keysInField, !inField || look.keysFrame != nil else { return [] } // so could the caret
    for place in [flashes ? look.target : nil, inField ? look.keysFrame : nil] {
      if let place, let window = look.window { hidden.formUnion(now.under(place.insetBy(dx: -ringPt, dy: -ringPt), in: window)) }
    }
  }
  return now.hashes.indices.filter { was.hashes[$0] != now.hashes[$0] && !hidden.contains($0) }
}

/// The weak changes that this kind of step could explain, the picture first.
func weakChanges(_ want: Want, _ old: Witness, _ new: Witness) -> [Weak] {
  switch want {
  case .menu, .copy, .fill, .type: return []
  case .press where old.stateful: return []
  case .scroll(x: true, y: true): return [] // a picture does not tell whether it went both ways
  case .scroll, .draw: return tilesChanged(want, old, new).map { .tile($0) }
  case .press, .key, .hover, .drag:
    return tilesChanged(want, old, new).map { .tile($0) } + (differs(old.title, new.title) ? [.title] : [])
      + (differs(old.window?.size, new.window?.size) ? [.size] : []) + (differs(old.name, new.name) ? [.name] : [])
  }
}

/// `left`: false only when the step provably never went out. `proven`: whether that part stands still when nothing is done.
func judge(_ want: Want, _ before: Witness, _ after: Witness, left: Bool, proven: (Weak) -> Bool) -> Verdict {
  guard left else { return .failed }
  let strong = want.strong
  if let proof = Proof.allCases.first(where: { strong.contains($0) && want.shows($0, before, after) }) { return .done(proof) }
  /// A name has no looks of its own before the step, so the tiles under it speak for it.
  func nameStood() -> Bool {
    guard let tiles = before.tiles, let window = before.window, let target = before.target else { return false }
    let under = tiles.under(target, in: window)
    return !under.isEmpty && under.allSatisfy { proven(.tile($0)) }
  }
  if let weak = weakChanges(want, before, after).first(where: { proven($0) || ($0 == .name && nameStood()) }) { return .done(weak.proof) }
  if case let .fill(text) = want, sameText(after.text, text) == false { return .other }
  return .sent
}

/// Which parts of one window stood still. It is shown every look that happens, also those right before and after a step.
struct Stillness {
  /// How long a part has to stand, and how long after a step a change is taken as its effect.
  static let stillNs: UInt64 = 1_100_000_000, effectNs: UInt64 = 400_000_000
  /// How far apart two looks may be for the time between them to count as standing: what blinks can look the same twice.
  static let gapNs: UInt64 = 450_000_000
  /// `since`: its last change, `until`: when it was last seen. `due`: a step went out, and this part has not changed since.
  private struct Part {
    var value: AnyHashable, since: UInt64, until: UInt64, proven = false, due = false
    var stood: Bool { until - since >= stillNs }
  }
  enum Standing { case no, notYet, stood }

  private var parts: [Weak: Part] = [:], atStep: Set<Weak> = [], grid: Tiles?
  private(set) var steppedNs: UInt64 = 0

  mutating func see(at ns: UInt64, _ look: Witness) {
    guard ns >= steppedNs else { return } // begun before the step, arrived after it
    if let size = look.window?.size, let was = parts[.size], was.value != AnyHashable(Size(size)) { forgetTiles() }
    if let tiles = look.tiles {
      if grid?.fits(tiles) == false { forgetTiles() }
      grid = tiles
      for (i, hash) in tiles.hashes.enumerated() { note(.tile(i), hash, ns) }
    }
    if let title = look.title { note(.title, title, ns) }
    if let size = look.window?.size { note(.size, Size(size), ns) }
    if let name = look.name { note(.name, name, ns) }
  }

  /// A step went out; its first look comes next. Nothing is forgotten, so that a list that writes into one place again and again need not wait each time.
  mutating func step(at ns: UInt64) {
    atStep = Set(parts.filter { $0.value.proven }.keys)
    for part in parts.keys { parts[part]!.due = true }
    steppedNs = ns
  }

  /// Whether it changes by steps only. For the time of the last step: as it was known then.
  func proven(_ part: Weak, at ns: UInt64) -> Bool {
    // The looks before may have been at another target.
    part != .name && (ns <= steppedNs ? atStep.contains(part) : parts[part]?.proven == true)
  }

  /// For a change that is not proven: whether the last one came after the step, but not after `last`, and has stood since then.
  func standing(_ part: Weak, last: UInt64) -> Standing {
    guard let p = parts[part], p.since >= steppedNs, p.since <= last else { return .no }
    return p.stood ? .stood : .notYet
  }

  private struct Size: Hashable { let w: CGFloat, h: CGFloat; init(_ s: CGSize) { w = s.width; h = s.height } }
  private mutating func forgetTiles() { parts = parts.filter { if case .tile = $0.key { return false } else { return true } }; grid = nil }
  private mutating func note(_ part: Weak, _ value: AnyHashable, _ ns: UInt64) {
    guard var p = parts[part] else { parts[part] = Part(value: value, since: ns, until: ns); return }
    if p.value == value {
      if !p.proven, ns > p.until + Self.gapNs { p.since = ns }
      p.until = max(p.until, ns)
      p.proven = p.proven || p.stood
    } else {
      // The first change right after a step is its effect. Any other came by itself.
      p = Part(value: value, since: ns, until: ns, proven: p.proven && p.due && ns <= steppedNs + Self.effectNs)
    }
    parts[part] = p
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
    if isNew(last.window, look.window) || isNew(last.windows, look.windows) || isNew(last.title, look.title) || isNew(last.tiles, look.tiles) { changedNs = ns }
    // What could not be read this time is not forgotten.
    last.window = look.window ?? last.window; last.windows = look.windows ?? last.windows; last.title = look.title ?? last.title; last.tiles = look.tiles ?? last.tiles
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
    let verdict = judge(want, before, after, left: left) { ledger.proven($0, at: ledger.steppedNs) || ledger.standing($0, last: end) == .stood }
    if case .done = verdict { return verdict }
    let waits = weakChanges(want, before, after).contains { ledger.standing($0, last: end) == .notYet }, over = now()
    guard waits || over < end else { return verdict }
    let next = waits ? began + betweenNs : min(end, began + betweenNs)
    if next > over { try sleep(next - over) }
  }
}
