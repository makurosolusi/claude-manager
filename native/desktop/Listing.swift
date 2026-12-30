// Which elements a look has to read. Reading a tree child after child takes seconds in a long list or web page, so there the program itself is
// asked what is in view, or what has a name, as VoiceOver asks it. Each element named here is still read and compared like any other.
import AppKit

/// The macOS calls a listing needs, so that a test can stand in for them.
struct ListingCalls {
  var read: (AXUIElement) -> Element?
  var value: (AXUIElement, _ attribute: String) -> AnyObject?
  var frame: (AXUIElement) -> CGRect?
  /// The search of a web page. Nil: it does not know the question, or did not answer.
  var ask: (AXUIElement, _ question: Json) -> [AXUIElement]?
}
extension ListingCalls {
  static let macOS = ListingCalls(read: Element.init, value: axValue, frame: axFrame, ask: { area, question in
    var out: CFTypeRef?
    AXUIElementSetMessagingTimeout(area, 1) // WebKit was measured to take 300 ms for a page of 45,000 elements
    // No `Late.note`: what gives no answer is read child after child.
    return AXUIElementCopyParameterizedAttributeValue(area, "AXUIElementsForSearchPredicate" as CFString, question as CFDictionary, &out) == .success ? axElements(out) : nil
  })
}

private let webArea = "AXWebArea", longRoles: Set<String> = [kAXListRole, kAXTableRole, kAXOutlineRole, kAXBrowserRole], longMin = 40
/// The most a page is asked for at once.
private let askMax = 2_500
/// The longest a walk asks for places alone, in all its lists together: one call to each of 1,248 files was measured to take 32 ms.
private let placeMax: UInt64 = 400_000_000

/// One for each walk: it remembers what the pages in it answered.
final class Listing {
  enum Wanted { case inView, named([String]), fields }
  let calls: ListingCalls
  private let wanted: Wanted
  /// What to read below an element of a page: the hits, and what lies between them and the page.
  private var below: [AXUIElement: [AXUIElement]] = [:]
  /// Frames without a hit in them: read child after child, and a page in them is asked itself.
  private var open: Set<AXUIElement> = [], paged: Set<AXUIElement> = []
  /// `cut`: a page named as many as were asked for, or did not tell its frames, so there may be more. `byName`: a page was searched for a name.
  private(set) var cut = false, sawPage = false, byName = false
  /// Spent on places alone.
  private var placeNs: UInt64 = 0
  /// What the walk came by, for the controls that have no name of their own.
  let labels = Labels()
  init(_ wanted: Wanted, _ calls: ListingCalls = .macOS) { self.wanted = wanted; self.calls = calls }

  func inPage(_ el: AXUIElement) -> Bool { paged.contains(el) }
  /// Something was found in it, wherever it lies itself.
  func holds(_ el: AXUIElement) -> Bool { below[el]?.isEmpty == false }
  /// Its rows are told by their names first; what lies in them can wait.
  func isLongFar(_ e: Element) -> Bool { if case .named = wanted { return isLong(e) } else { return false } }
  private func isLong(_ e: Element) -> Bool { longRoles.contains(e.role) && e.kids.count > longMin }

  /// What lies in a row of a list. That row tells the name of its file already.
  private var inRow: Set<AXUIElement> = []
  func isTold(_ e: Element) -> Bool { e.isFile && inRow.contains(e.el) }

  func kids(_ e: Element, within clip: CGRect) -> [AXUIElement] {
    if e.role == kAXScrollBarRole { return [] } // its parts have no names, and nobody looks for them
    var out: [AXUIElement]?
    if let hits = below[e.el], !hits.isEmpty { out = ordered(e, hits) }
    else if e.role == webArea { sawPage = true; out = page(e) }
    else if below[e.el] != nil && !open.contains(e.el) && e.role != kAXScrollAreaRole { out = [] } // WebKit names a frame as a mere scroll area
    else if case .named = wanted {} else { out = shown(e, clip) }
    let all = out ?? e.kids
    if e.role == webArea || paged.contains(e.el) { paged.formUnion(all) }
    if e.role == kAXRowRole || inRow.contains(e.el) { inRow.formUnion(all) }
    labels.lead(e, to: all)
    return all
  }

  /// In the order in which the element itself names them.
  private func ordered(_ e: Element, _ some: [AXUIElement]) -> [AXUIElement] {
    let wanted = Set(some), own = Set(e.kids)
    return e.kids.filter(wanted.contains) + some.filter { !own.contains($0) }
  }

  // MARK: long lists

  /// Nil: read all of it. An answer without anything in view is none, since the list itself is in view.
  private func shown(_ e: Element, _ clip: CGRect) -> [AXUIElement]? {
    guard isLong(e) else { return nil }
    func told(_ attribute: String) -> [AXUIElement]? {
      let all = axElements(calls.value(e.el, attribute))
      return all.contains { calls.frame($0)?.intersects(clip) == true } ? all : nil
    }
    if let rows = told(kAXVisibleRowsAttribute) {
      let all = Set(axElements(calls.value(e.el, kAXRowsAttribute)))
      return ordered(e, e.kids.filter { !all.contains($0) } + rows) // the head of a table is no row
    }
    return told(kAXVisibleChildrenAttribute).map { ordered(e, $0) } ?? placed(e, clip)
  }

  /// The columns of Finder do not tell what is in view, so each child is asked for its place alone. Left out is only what surely lies elsewhere:
  /// one without a place stays, and so does each that was not asked in time.
  private func placed(_ e: Element, _ clip: CGRect) -> [AXUIElement]? {
    guard !clip.isInfinite else { return nil } // nothing lies outside
    let start = nowNs()
    var out: [AXUIElement] = [], seen = false, asked = 0
    for kid in e.kids {
      guard placeNs + nowNs() - start < placeMax else { break }
      let f = calls.frame(kid) ?? .zero, drawn = f.width > 0 && f.height > 0, inView = drawn && f.intersects(clip)
      if inView || !drawn { out.append(kid) }
      seen = seen || inView; asked += 1
    }
    placeNs += nowNs() - start
    return seen || asked < e.kids.count ? out + e.kids.dropFirst(asked) : nil
  }

  // MARK: web pages

  private func question(_ kind: String, text: String? = nil, visible: Bool = false, max: Int = askMax) -> Json {
    var out: Json = ["AXSearchKey": [kind], "AXDirection": "AXDirectionNext", "AXResultsLimit": max, "AXVisibleOnly": visible, "AXImmediateDescendantsOnly": false]
    if let text { out["AXSearchText"] = text }
    return out
  }
  private func hits(_ area: AXUIElement) -> [AXUIElement]? {
    func ask(_ question: Json) -> [AXUIElement]? {
      let out = calls.ask(area, question)
      if let out, out.count >= askMax { cut = true }
      return out
    }
    let any = "AXAnyTypeSearchKey"
    switch wanted {
    // A page in view with nothing in it does not know better.
    case .inView: return ask(question(any, visible: true)).flatMap { $0.isEmpty ? nil : $0 }
    case let .named(names):
      guard !names.isEmpty else { return nil } // read child after child
      var all: [AXUIElement] = []
      for name in names { guard let some = ask(question(any, text: name)) else { return nil }; all += some }
      byName = true
      return all
    case .fields:
      guard let some = ask(question("AXTextFieldSearchKey")) else { return nil }
      // "None" counts only from a page that finds something else.
      return some.isEmpty && calls.ask(area, question(any, max: 1))?.isEmpty != false ? nil : some
    }
  }

  private func page(_ e: Element) -> [AXUIElement]? {
    let area = e.el
    guard let hits = hits(area) else { return nil }
    below[area] = []; open.remove(area)
    for h in hits { hang(h, in: area) }
    // What is in view leaves out, in WebKit, what lies in a frame.
    if let frames = calls.ask(area, question("AXFrameSearchKey")) {
      if frames.count >= askMax { cut = true }
      let empty = frames.filter { $0 != area && !holds($0) }
      open.formUnion(empty)
      for f in empty { hang(f, in: area) }
    } else { cut = true }
    return ordered(e, below[area] ?? [])
  }

  /// Puts a hit below what it lies in, up to what is known already; at the top of the page when its parents do not lead there.
  private func hang(_ hit: AXUIElement, in area: AXUIElement) {
    guard below[hit] == nil else { return }
    var chain = [hit], top = area
    while true {
      guard chain.count < 200, let up = axElement(calls.value(chain.last!, kAXParentAttribute)) else { chain = [hit]; break }
      if open.contains(up) { return } // comes with the frame
      if below[up] != nil { top = up; break }
      chain.append(up)
    }
    below[hit] = []
    for (i, el) in chain.enumerated() { below[i + 1 < chain.count ? chain[i + 1] : top, default: []].append(el) }
  }
}

/// What `see` names, controls first. `whole`: nothing was left out. `lacks`: something in a page does not say its state yet.
struct Nodes {
  struct Node { let e: Element, called: Called; var name: String { called.name } }
  var controls: [Node] = [], labels: [Node] = [], whole = true, lacks = false
  init(_ roots: [AXUIElement], _ listing: Listing, max: Int, within: CGRect) {
    var lists: [Node] = [], left = false
    func node(_ e: Element) -> Node { Node(e: e, called: e.called(listing.calls)) }
    let all = walk(roots, limit: findLimit, ms: findMs, within: within, listing: listing, inScrolls: true) { e in
      listing.labels.saw(e)
      guard let f = e.frame, f.width > 1, f.height > 1, !listing.isTold(e) else { return true }
      if isControl(e.role) || e.secure {
        if controls.count < max { controls.append(node(e)); lacks = lacks || listing.lacksState(e) }
      } else if listRoles.contains(e.role) {
        lists.append(node(e))
      } else if [kAXStaticTextRole, kAXRowRole, kAXImageRole].contains(e.role) {
        if labels.count < max { let n = node(e); if !n.name.isEmpty { labels.append(n) } } else { left = true }
      }
      return controls.count < max
    }
    func labelled(_ n: Node) -> Node { n.called.isOwn ? n : listing.labels.name(for: n.e, listing.calls).map { Node(e: n.e, called: $0) } ?? n }
    controls = controls.map(labelled)
    labels = lists.map(labelled).filter { !$0.name.isEmpty } + labels
    whole = all && !left && controls.count + labels.count <= max
  }
}

extension Listing {
  /// A checkbox, radio button, switch, slider or date part of a page without its state: Chrome tells it only with its whole tree.
  func lacksState(_ e: Element) -> Bool {
    guard inPage(e.el) else { return false }
    func number(_ attribute: String) -> NSNumber? { calls.value(e.el, attribute) as? NSNumber }
    switch e.role {
    case kAXCheckBoxRole, "AXSwitch", kAXRadioButtonRole: return number(kAXValueAttribute) == nil
    case kAXSliderRole, kAXIncrementorRole: return number(kAXMinValueAttribute) == number(kAXMaxValueAttribute)
    default: return false
    }
  }
}
