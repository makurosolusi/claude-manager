// What a person calls a thing: its own name, the label beside a control that has none, and the texts of a row.
import AppKit

// MARK: rows

/// One text of a row, and the way to it from child to child. `picture`: it only describes an image.
struct RowWords { let text: String, way: [Int], attribute: String, picture: Bool }
enum RowPart { case says(String, attribute: String), holds([AXUIElement]) }

/// The texts of a row in the order they stand there. What says something itself is not looked into.
func rowWords(_ row: AXUIElement, while more: ([RowWords]) -> Bool, _ part: (AXUIElement) -> (role: String, part: RowPart)) -> [RowWords] {
  var left: [(el: AXUIElement, way: [Int])] = [(row, [])], out: [RowWords] = [], seen = 0
  while more(out), seen < 20, let (el, way) = left.popLast() {
    seen += 1
    let it = part(el)
    switch it.part {
    case let .says(text, attribute): out.append(RowWords(text: text, way: way, attribute: attribute, picture: it.role == kAXImageRole))
    case let .holds(kids): left += kids.enumerated().map { ($1, way + [$0]) }.reversed()
    }
  }
  return out
}
let rowWordsMax = 6
/// What a row may be called, first what is shown: its texts without the descriptions of pictures. Then all of it, then its first text.
func rowNames(_ words: [RowWords]) -> [String] {
  let texts = words.filter { !$0.picture }.map(\.text), all = words.map(\.text)
  guard let first = texts.first ?? all.first else { return [] }
  var out: [String] = []
  for name in [(texts.isEmpty ? all : texts).joined(separator: " "), all.joined(separator: " "), first] where !out.contains(name) { out.append(name) }
  return out
}

// MARK: a name, and whether it still stands

struct Called {
  /// `also`: what else it answers to. `label`: the text beside it that `name` was borrowed from. `isHint`: the name is only the placeholder.
  var name = "", also: [String] = [], label: AXUIElement?, isHint = false
  var all: [String] { [name] + also }
  /// A name that no label beside it replaces.
  var isOwn: Bool { !name.isEmpty && !isHint }
  /// Nothing is left out, not even what a picture says.
  var full: String { all.max { $0.count < $1.count }! }

  /// Still the same: for a borrowed name, the control has none of its own yet and the label says the same.
  /// The placeholder does not count then: it may be gone once a text is in the field.
  func stands(_ e: Element, _ calls: ListingCalls = .macOS) -> Bool {
    let now = e.called(calls)
    return label == nil ? now.all == all : !now.isOwn && labelStands(calls)
  }
  func labelStands(_ calls: ListingCalls = .macOS) -> Bool { label.map { calls.read($0)?.says(calls) == name } ?? true }
  /// Right before a press: `e` and its label say what `was` and its label said.
  func unchanged(_ e: Element, since was: Element, _ calls: ListingCalls = .macOS) -> Bool {
    [e.role, e.subrole, e.title, e.about] == [was.role, was.subrole, was.title, was.about] && labelStands(calls)
  }
  /// The name for the rules, as it is now: never an older one, and none that the label no longer says.
  func judged(_ e: Element, _ calls: ListingCalls = .macOS) throws -> String {
    let now = e.called(calls)
    guard label != nil, !now.isOwn else { return now.full }
    guard labelStands(calls) else { throw changed }
    return name
  }
  /// The help for the rules, with the placeholder that a label took the place of: "Number" may be a "Card number".
  func help(_ e: Element) -> String { (label == nil ? [e.help] : [e.help, e.hint]).filter { !$0.isEmpty }.joined(separator: " · ") }
}

// MARK: the label beside a control

let tickRoles: Set<String> = [kAXCheckBoxRole, "AXSwitch", kAXRadioButtonRole]
private let borrowers = fieldRoles.union(dateRoles).union(numberRoles).union(listRoles).union(tickRoles).union([kAXPopUpButtonRole])
/// Never a button, link, picture or cell: one of these without a name is a question for the owner.
func borrows(_ role: String, _ subrole: String) -> Bool { borrowers.contains(role) && subrole != "AXTabButton" }

/// A text or a control as `lent` sees it.
struct Thing {
  var frame: CGRect, isText: Bool
  /// A control that takes the label beside it. `tick`: its label may stand right of it.
  var borrows = false, tick = false
  /// It holds controls that have labels of their own; any other control holds only its parts.
  var list = false
  /// The row or scroll area it lies in: a label is never in another one.
  var scope: Int?
  /// Steppers in one group. Those side by side are the parts of one date.
  var run: Int?
  /// The controls a text says it is the title of; -1 for one that needs none.
  var serves: [Int] = []
}

/// Two steppers of a group with room for a word between them are not one date.
private func parted(_ all: [Thing]) -> [Thing] {
  var out = all, last: [Int: Int] = [:], runs = 0
  for i in all.indices.sorted(by: { all[$0].frame.minX < all[$1].frame.minX }) {
    guard let run = all[i].run else { continue }
    let f = all[i].frame
    if let l = last[run], f.minX - all[l].frame.maxX <= f.height, abs(f.midY - all[l].frame.midY) < f.height / 2 { out[i].run = out[l].run } else { runs += 1; out[i].run = runs }
    last[run] = i
  }
  return out
}

/// How far apart, in points: frames that still touch, left edges that are still one line, and distances that are the same.
private let slack: CGFloat = 4, edge: CGFloat = 8, same: CGFloat = 1
private struct Claim { let text: Int, above: Bool, gap: CGFloat }

/// Which text is the label of which control, by the places alone. Each text goes to one control at most; two equally good ones make none.
func lent(_ things: [Thing]) -> [Int: Int] {
  let all = parted(things), texts = all.indices.filter { all[$0].isText && all[$0].serves.isEmpty }, controls = all.indices.filter { !all[$0].isText }
  var out: [Int: Int] = [:], told: [Int: [Int]] = [:]
  for t in all.indices where all[t].serves.count == 1 && all[t].serves[0] >= 0 { told[all[t].serves[0], default: []].append(t) }
  for (c, by) in told where by.count == 1 { out[c] = by[0] }

  func holds(_ outer: Int, _ inner: Int) -> Bool { outer != inner && all[outer].frame.insetBy(dx: -same, dy: -same).contains(all[inner].frame) }
  func claim(_ c: Int) -> Claim? {
    let run = all[c].run.map { r in controls.filter { all[$0].run == r } } ?? [c], f = run.map { all[$0].frame }.reduce(CGRect.null) { $0.union($1) }
    /// The words on a button or in a list belong to that one.
    func taken(_ t: Int) -> Bool { controls.contains { holds($0, t) && !holds($0, c) } }
    /// What both lie in does not part them, nor does a part of the control.
    func parts(_ gap: CGRect, _ t: Int) -> Bool { controls.contains { all[$0].frame.intersects(gap) && !run.contains($0) && !holds(c, $0) && !(holds($0, c) && holds($0, t)) } }
    var tie = false
    func nearest(above: Bool = false, _ gap: (CGRect) -> CGFloat?, _ strip: (CGRect) -> CGRect) -> Claim? {
      let near = texts.compactMap { t in all[t].scope == all[c].scope ? gap(all[t].frame).map { (t: t, gap: max(0, $0)) } : nil }.sorted { $0.gap < $1.gap }
      guard let one = near.first(where: { !taken($0.t) }) else { return nil }
      if near.contains(where: { $0.t != one.t && abs($0.gap - one.gap) < same && !taken($0.t) }) { tie = true; return nil }
      return parts(strip(all[one.t].frame), one.t) ? nil : Claim(text: one.t, above: above, gap: one.gap)
    }
    func onLine(_ t: CGRect) -> Bool { min(t.maxY, f.maxY) - max(t.minY, f.minY) >= min(t.height, f.height) / 2 }
    func line(_ t: CGRect, _ a: CGFloat, _ b: CGFloat) -> CGRect { let top = max(t.minY, f.minY); return CGRect(x: a, y: top, width: max(0, b - a), height: min(t.maxY, f.maxY) - top) }
    let left = nearest({ onLine($0) && $0.maxX <= f.minX + slack ? f.minX - $0.maxX : nil }) { line($0, $0.maxX, f.minX) }
    let right = all[c].tick ? nearest({ onLine($0) && $0.minX >= f.maxX - slack ? $0.minX - f.maxX : nil }) { line($0, f.maxX, $0.minX) } : nil
    if tie { return nil }
    // In a row of radio buttons the text on one side is the label of the next.
    if let left, let right { return abs(left.gap - right.gap) < slack ? nil : left.gap < right.gap ? left : right }
    return left ?? right ?? nearest(above: true, { abs($0.minX - f.minX) <= edge && $0.maxY <= f.minY + slack && f.minY - $0.maxY <= 1.5 * $0.height ? f.minY - $0.maxY : nil }) {
      let x = max($0.minX, f.minX)
      return CGRect(x: x, y: $0.maxY, width: max(1, min($0.maxX, f.maxX) - x), height: max(0, f.minY - $0.maxY))
    }
  }

  var claims: [Int: [(control: Int, claim: Claim)]] = [:], runs: Set<Int> = []
  for c in controls.sorted(by: { (all[$0].frame.minX, $0) < (all[$1].frame.minX, $1) }) where all[c].borrows && told[c] == nil {
    if let run = all[c].run, !runs.insert(run).inserted { continue } // the first part has the name
    if controls.contains(where: { all[$0].borrows && !all[$0].list && all[$0].frame != all[c].frame && holds($0, c) }) { continue } // a part of that one
    if let claim = claim(c) { claims[claim.text, default: []].append((c, claim)) }
  }
  for (text, by) in claims {
    let order = by.sorted { ($0.claim.above ? 1 : 0, $0.claim.gap) < ($1.claim.above ? 1 : 0, $1.claim.gap) }
    if order.count > 1, order[0].claim.above == order[1].claim.above, order[1].claim.gap - order[0].claim.gap < same { continue }
    out[order[0].control] = text
  }
  return out
}

/// The texts and controls one walk came by. It asks the program nothing until a control without a name needs its label.
final class Labels {
  private var things: [Thing] = [], seen: [Element] = [], at: [AXUIElement: Int] = [:]
  private var scopes: [(frame: CGRect, outer: Int?)] = [], scope: [AXUIElement: Int] = [:], runs = 0, run: [AXUIElement: Int] = [:]
  private lazy var given = lent(zip(things, seen).map { t, e in
    var t = t
    if t.isText { t.serves = e.serves.map { at[$0].flatMap { things[$0].borrows ? $0 : nil } ?? -1 } }
    return t
  })

  /// The walk goes on from `e` to `kids`.
  func lead(_ e: Element, to kids: [AXUIElement]) {
    var here = scope[e.el]
    if e.role == kAXScrollAreaRole || e.role == kAXRowRole { scopes.append((e.frame ?? .zero, here)); here = scopes.count - 1 }
    if let here { for kid in kids { scope[kid] = here } }
    if e.role == kAXGroupRole, (2...12).contains(kids.count) { runs += 1; for kid in kids { run[kid] = runs } }
  }
  func saw(_ e: Element) {
    let list = listRoles.contains(e.role)
    guard !e.isFile, e.isText || list || isControl(e.role), let f = e.frame, f.width > 1, f.height > 1, at[e.el] == nil else { return }
    // A tick with a title has its label in itself. A field with one still stands beside the label a person reads.
    let tick = tickRoles.contains(e.role), full = tick && !(e.title.isEmpty && e.about.isEmpty)
    var thing = Thing(frame: f, isText: e.isText, borrows: borrows(e.role, e.subrole) && !full, tick: tick, list: list, scope: scope[e.el], run: e.role == kAXIncrementorRole ? run[e.el] : nil)
    // What fills a scroll area is as large as that shows of it, and its label stands outside.
    if let s = thing.scope, list || e.role == kAXTextAreaRole, f.width >= 0.8 * scopes[s].frame.width, f.height >= 0.8 * scopes[s].frame.height {
      thing.frame = scopes[s].frame; thing.scope = scopes[s].outer
    }
    at[e.el] = things.count; things.append(thing); seen.append(e)
  }
  /// The name of the label beside it, for one without a name of its own; nil when none is surely its own. It still answers to its placeholder.
  func name(for e: Element, _ calls: ListingCalls) -> Called? {
    guard borrows(e.role, e.subrole), let i = at[e.el], let t = given[i] else { return nil }
    let words = seen[t].says(calls)
    return words.isEmpty ? nil : Called(name: words, also: e.hint.isEmpty ? [] : [e.hint], label: seen[t].el)
  }
}
