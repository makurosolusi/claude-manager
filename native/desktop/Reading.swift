// `read`: the whole text of a document, page, table or list, also what is out of view. It presses and scrolls nothing. The text goes to the
// answer and nowhere else: never into a log line or an error sentence.
import AppKit

/// READ_FROM_MAX in src/desktop/desktop.types.ts.
private let fromMax = 10_000_000
/// The most in one answer, and in one question to a program.
let readMax = 20_000
private let askMax = 8_000
/// How long a name is waited for.
private let nameWaitMs = 2_000
let readNs: UInt64 = 5_000_000_000
/// A text area counts as the document of its window from this part of it on; a smaller one is a field to write in.
private let documentShare = 5.0
private let passwordLeftOut = "(password left out)"
private let webArea = "AXWebArea"
/// How deep one element may lie in another.
private let deepest = 250

/// `read {named? | at?+snap?, from?}`, with the sentences of src/desktop/desktop.gate.ts.
struct ReadAsk {
  let wish: Wish?, ref: Int?, snap: String?, from: Int
  init(_ v: Json) throws {
    from = try v["from"].map {
      guard let n = integer($0), (0...fromMax).contains(n) else { throw bad("--from takes a whole number from 0 to 10,000,000: --from 20000") }
      return n
    } ?? 0
    guard v["named"] == nil || v["at"] == nil else { throw bad("read takes a name or an element number, not both.") }
    wish = try v["named"].map { try Wish(["named": $0, "for": Use.text.rawValue, "wait": nameWaitMs, "scroll": false]) }
    guard let at = v["at"] else { ref = nil; snap = nil; return }
    guard (at as? Json)?["px"] == nil else { throw bad("read takes a name or an element number, not a pixel.") }
    guard let n = integer((at as? Json)?["ref"]), let id = v["snap"] as? String, !id.isEmpty else { throw bad("read needs the look its element number is from.") }
    ref = n; snap = id
  }
}

/// Finds what a name means for reading only: what is covered, scrolled away or switched off can be read as well.
final class ReadingSight: Sight {
  private let inner: Sight
  private var wideAt: UInt64 = 0
  init(_ inner: Sight) { self.inner = inner }
  func round(_ named: [Named], whole: Bool, check: () throws -> Void) throws -> Round {
    var round = try inner.round(named, whole: false, check: check)
    // All of the window is much to read, so not in every round.
    if matches(named[0], round.seen).isEmpty, wideAt == 0 || nowNs() - wideAt > 500_000_000 {
      round = try inner.round(named, whole: true, check: check)
      wideAt = nowNs()
    }
    for i in round.seen.indices { round.seen[i].enabled = true }
    return round
  }
  func reaches(_ s: Seen, _ place: Whereabouts, for use: Use?) -> Bool { true }
  func same(_ s: Seen, _ place: Whereabouts) -> Bool {
    var off = s
    off.enabled = false // `round` said otherwise
    return inner.same(s, place) || inner.same(off, place)
  }
  func bring(_ s: Seen) {}
}

/// The part of a text that was asked for. `text` starts at the unit `offset` of the whole one; `whole`: `total` is all there is.
func readPart(_ text: NSString, at offset: Int, from: Int, total: Int, whole: Bool) -> Json {
  func isPair(_ s: NSString, _ i: Int) -> Bool { i > 0 && i < s.length && UTF16.isTrailSurrogate(s.character(at: i)) && UTF16.isLeadSurrogate(s.character(at: i - 1)) }
  var start = min(max(0, from - offset), text.length)
  if isPair(text, start) { start += 1 }
  let rest = text.substring(from: start) as NSString
  var end = min(readMax, rest.length)
  if end < rest.length {
    let first = rest.rangeOfComposedCharacterSequence(at: end).location
    if first > 0 { end = first } else if isPair(rest, end) { end -= 1 } // one endless sign is cut all the same
  }
  let left = max(0, total - offset - start - end)
  let more = whole ? left : max(1, left)
  return ["text": rest.substring(to: end)].merging(more > 0 && (from < total || !whole) ? ["more": more] : [:]) { $1 }
}

/// The question with an argument, so that a test can stand in for it. `seconds`: how long the program may take.
typealias AskWith = (AXUIElement, _ attribute: String, _ with: AnyObject, _ seconds: Double) -> AnyObject?
let askMacOS: AskWith = { el, name, with, seconds in
  var v: CFTypeRef?
  AXUIElementSetMessagingTimeout(el, Float(seconds))
  defer { AXUIElementSetMessagingTimeout(el, 0) } // as for every other call again
  let e = AXUIElementCopyParameterizedAttributeValue(el, name as CFString, with, &v)
  Late.note(e)
  return e == .success ? v : nil
}

final class Reader {
  private let tree: ListingCalls, ask: AskWith, from: Int, endNs: UInt64, check: () throws -> Void
  /// Left out without a word, as an icon in the Dock that agents may not touch.
  private let isForbidden: (Element) -> Bool
  /// In a place of macOS, where a sign often has a name and no text.
  private let byName: Bool
  /// What was asked for, from the unit `keptFrom` on, and how much text came by.
  private let kept = NSMutableString(), keptFrom: Int, keptTo: Int
  private var count = 0, cut = false, started = false
  private let late = Late.count

  init(_ tree: ListingCalls, _ ask: @escaping AskWith, from: Int, endNs: UInt64, byName: Bool = false, isForbidden: @escaping (Element) -> Bool = { _ in false }, check: @escaping () throws -> Void) {
    self.tree = tree; self.ask = ask; self.from = from; self.endNs = endNs; self.byName = byName; self.isForbidden = isForbidden; self.check = check
    keptFrom = max(0, from - 1); keptTo = from + readMax + 64 // a little more, to see where the last sign ends
  }

  private var seconds: Double { max(0.05, Double(endNs - min(endNs, nowNs())) / 1e9) }
  /// Its time is over: what is there so far is the answer.
  private func isOver() throws -> Bool {
    try check()
    if nowNs() >= endNs { cut = true }
    return cut
  }

  // MARK: what is meant when nothing is named

  /// The largest text area or page, or the one with the keyboard.
  func document(in window: AXUIElement, frame: CGRect, focus: AXUIElement?) throws -> Element? {
    var queue = [window], at = 0, all: [(e: Element, size: Double)] = []
    let end = min(endNs, nowNs() + 1_000_000_000)
    while at < queue.count, at < 2_000, nowNs() < end {
      try check()
      let el = queue[at]; at += 1
      guard let e = tree.read(el) else { continue }
      if e.role == kAXTextAreaRole || e.role == webArea {
        let seen = e.frame.map { $0.intersection(frame) } ?? .null
        if !seen.isNull { all.append((e, Double(seen.width * seen.height))) }
      } else if !listRoles.contains(e.role), e.role != kAXMenuRole { queue += e.kids }
    }
    let least = Double(frame.width * frame.height) / documentShare, large = all.filter { $0.size >= least }
    let around = focus.map { ancestors($0, max: 200) } ?? []
    return (large.first { one in around.contains { CFEqual($0, one.e.el) } } ?? large.max { $0.size < $1.size })?.e
  }
  /// The text or list with the keyboard.
  func writing(_ focus: AXUIElement?) -> Element? {
    guard let focus else { return nil }
    for el in ancestors(focus, max: 8) {
      guard let e = tree.read(el) else { continue }
      if fieldRoles.contains(e.role) { return e.secure ? nil : e }
      if listRoles.contains(e.role) { return e }
    }
    return nil
  }

  // MARK: the answer

  /// The one that was asked for, so a password field is refused.
  func read(only el: AXUIElement) throws -> Json {
    guard let e = try answered({ tree.read(el) }) else { throw changed }
    if e.secure { throw Refused(.secure, "This is a password field.") }
    if isForbidden(e) { throw neverTouch }
    return try read([e])
  }
  func read(_ roots: [Element]) throws -> Json {
    if roots.count == 1, fieldRoles.contains(roots[0].role), !roots[0].secure, let out = try field(roots[0].el) { return out }
    for e in roots { try put(e, 0) }
    if count == 0, Late.count > late { throw noAnswer }
    return readPart(kept, at: keptFrom, from: from, total: count, whole: isWhole)
  }
  private var isWhole: Bool { !cut && Late.count == late }

  /// Only the wanted part of a long text is asked for. Nil: the program does not know the question.
  private func field(_ el: AXUIElement) throws -> Json? {
    guard let total = integer(tree.value(el, kAXNumberOfCharactersAttribute)), total > 0 else { return nil }
    let text = NSMutableString(), end = min(total, keptTo)
    var at = min(keptFrom, total)
    let start = at
    while at < end, try !isOver() {
      let n = min(askMax, end - at)
      var range = CFRange(location: at, length: n)
      guard let s = AXValueCreate(.cfRange, &range).flatMap({ ask(el, kAXStringForRangeParameterizedAttribute, $0, seconds) }) as? NSString, s.length > 0 else {
        if at == start && Late.count == late { return nil }
        cut = true; break
      }
      var got = min(n, s.length)
      // Half a sign at the end of a part comes whole with the next one.
      if at + got < end, got > 1, UTF16.isLeadSurrogate(s.character(at: got - 1)) || s.character(at: got - 1) == 0xFFFD { got -= 1 }
      text.append(s.substring(to: got)); at += got
    }
    if text.length == 0, Late.count > late { throw noAnswer }
    return readPart(text, at: start, from: from, total: total, whole: isWhole)
  }

  private func add(_ s: String) {
    let s = s as NSString, a = max(0, keptFrom - count), b = min(s.length, keptTo - count)
    if a < b { kept.append(s.substring(with: NSRange(location: a, length: b - a))) }
    count += s.length
  }
  /// One line for each text; an empty one is none.
  private func line(_ s: String) {
    guard !s.isEmpty else { return }
    if started { add("\n") }
    started = true
    add(s)
  }

  private func shown(_ e: Element) -> String {
    let v = tree.value(e.el, kAXValueAttribute)
    return v as? String ?? (v as? NSAttributedString)?.string ?? ""
  }
  private func isTable(_ e: Element) -> Bool { e.role == kAXTableRole || e.role == kAXOutlineRole }

  private func put(_ e: Element, _ depth: Int) throws {
    guard try !isOver() else { return }
    guard depth < deepest else { cut = true; return }
    if isForbidden(e) { return }
    if e.secure { return line(passwordLeftOut) }
    if e.isText || fieldRoles.contains(e.role) { return line(shown(e)) }
    if popUpRoles.contains(e.role) { let s = shown(e); return line(s.isEmpty ? e.title : s) }
    if e.role == webArea, let s = try page(e.el) { return line(s) }
    if isTable(e) { return try rows(e) }
    let before = count
    for kid in try inOrder(e) { try put(kid, depth + 1) }
    if count == before, isControl(e.role) || (byName && e.kids.isEmpty) { line(byName ? e.called(tree).name : e.title) }
  }

  /// As a person reads them. A page and a list are in their own order, and need not be read whole for it.
  private func inOrder(_ e: Element) throws -> [Element] {
    var kids: [Element] = []
    for el in e.kids {
      if try isOver() { break }
      if let kid = tree.read(el) { kids.append(kid) }
    }
    guard !listRoles.contains(e.role), !kids.contains(where: { $0.frame == nil }) else { return kids }
    return readingOrder(kids) { $0.frame! }
  }

  /// All of a page at once, as the browser itself would copy it. Nil: it does not know the question, or a password field lies in it, which a
  /// text in one piece would not leave out.
  private func page(_ el: AXUIElement) throws -> String? {
    var secret = false
    walk([el], limit: 4_000, ms: min(1_500, UInt64(seconds * 500)), listing: Listing(.fields, tree)) { secret = $0.secure; return !secret }
    if try secret || isOver() { return nil }
    let unanswered = Late.count
    guard let all = ask(el, "AXTextMarkerRangeForUIElement", el, seconds), let s = ask(el, "AXStringForTextMarkerRange", all, seconds) as? String, !s.isEmpty else {
      if Late.count > unanswered { cut = true }
      return nil
    }
    return s
  }

  /// A row for each line, a tab between its cells.
  private func rows(_ e: Element) throws {
    let named = axElements(tree.value(e.el, kAXRowsAttribute))
    for el in named.isEmpty ? e.kids : named {
      if try isOver() { return }
      guard let row = tree.read(el), row.role == kAXRowRole || !named.isEmpty else { continue }
      let parts = row.kids.compactMap(tree.read), cells = parts.filter { $0.role == "AXCell" }
      let texts = try (cells.isEmpty ? parts : cells).map { try words($0, 0).joined(separator: " ") }
      let s = (cells.isEmpty ? texts.filter { !$0.isEmpty } : texts).joined(separator: "\t")
      if texts.contains(where: { !$0.isEmpty }) { line(s) }
    }
  }
  /// The texts of a cell, each without a tab or a line end of its own.
  private func words(_ e: Element, _ depth: Int) throws -> [String] {
    if try isOver() { return [] }
    guard depth < deepest else { cut = true; return [] }
    if e.secure { return [passwordLeftOut] }
    let own = e.isText || fieldRoles.contains(e.role) || popUpRoles.contains(e.role) ? shown(e) : ""
    let all = own.isEmpty ? try e.kids.compactMap(tree.read).flatMap { try words($0, depth + 1) } : [own]
    return (all.isEmpty && isControl(e.role) ? [e.title] : all).map { $0.split(whereSeparator: \.isWhitespace).joined(separator: " ") }.filter { !$0.isEmpty }
  }
}
