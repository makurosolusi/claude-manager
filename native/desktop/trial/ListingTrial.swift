// What a look reads in long lists and web pages, against a made-up tree that answers as AppKit, Chrome and WebKit were measured to.
import AppKit

private let silent = ListingCalls(read: { _ in nil }, value: { _, _ in nil }, frame: { _ in nil }, ask: { _, _ in nil })
/// Child after child, as before the program was asked: for the made-up window of `find`, and to compare with.
func gather(_ roots: [Root], _ named: [Named], read: @escaping (AXUIElement) -> Element?, check: () throws -> Void) throws -> (seen: [Seen], complete: Bool) {
  var calls = silent
  calls.read = read
  return try gather(roots, named, listing: Listing(.inView, calls), check: check)
}

private final class Tree {
  enum Engine { case chrome, webKit, none }
  struct Node { var role: String, subrole: String, name: String, frame: CGRect, up: Int?, kids: [Int] = [], moves = false, values: [String: AnyObject] = [:], hint = "" }
  private static let base: pid_t = 20_000_000 // above every real one
  static let program = base - 1, view = CGRect(x: 0, y: 0, width: 800, height: 600)
  var nodes: [Node] = [], engine = Engine.none, scrolled = 0.0, readUs: UInt32 = 0, scrolls = false
  /// Attributes and questions that were asked for, how many elements were read, and what was done.
  var asked: [String] = [], reads = 0, done: [String] = []
  /// Every call to the program, of any kind: what a look costs, however busy the Mac is.
  private(set) var count = 0
  /// How many were asked for their place alone, how long each takes, and which do not tell it.
  var places = 0, placeUs: UInt32 = 0, placeless: Set<Int> = []

  init(_ engine: Engine = .none) { self.engine = engine; add("AXWindow", "Trial", Self.view, in: nil) }
  @discardableResult func add(_ role: String, _ name: String, _ frame: CGRect, in up: Int? = 0, subrole: String = "", moves: Bool = false, values: [String: AnyObject] = [:]) -> Int {
    nodes.append(Node(role: role, subrole: subrole, name: name, frame: frame, up: up, moves: moves || up.map { nodes[$0].moves } == true, values: values))
    if let up { nodes[up].kids.append(nodes.count - 1) }
    return nodes.count - 1
  }
  func el(_ i: Int) -> AXUIElement { AXUIElementCreateApplication(Self.base + pid_t(i)) }
  private func at(_ el: AXUIElement) -> Int? { let i = Int(axPid(el) - Self.base); return nodes.indices.contains(i) ? i : nil }
  func frame(_ i: Int) -> CGRect { nodes[i].moves ? nodes[i].frame.offsetBy(dx: 0, dy: -scrolled) : nodes[i].frame }
  private func inFrame(_ i: Int, below area: Int) -> Bool {
    var up = nodes[i].up
    while let u = up, u != area { if nodes[u].role == "AXWebArea" { return true }; up = nodes[u].up }
    return false
  }
  private func below(_ i: Int) -> [Int] { nodes[i].kids.flatMap { [$0] + below($0) } }

  private func answer(_ area: Int, _ q: Json) -> [Int] {
    let kind = (q["AXSearchKey"] as! [String])[0], text = q["AXSearchText"] as? String, seen = q["AXVisibleOnly"] as! Bool
    let all = below(area).filter { i in
      let n = nodes[i]
      if seen && (!frame(i).intersects(Self.view) || (engine == .webKit && (n.role == "AXWebArea" || inFrame(i, below: area)))) { return false }
      if let text, !n.name.lowercased().contains(text.lowercased()) { return false }
      switch kind {
      case "AXTextFieldSearchKey": return n.role == "AXTextField"
      case "AXFrameSearchKey": return n.role == "AXWebArea"
      default: return n.role != "AXGroup" // both leave out what only groups
      }
    }
    return Array(all.prefix(q["AXResultsLimit"] as! Int))
  }
  var calls: ListingCalls {
    ListingCalls(read: { [self] el in
      count += 1
      guard let i = at(el) else { return nil }
      reads += 1
      if readUs > 0 { usleep(readUs) }
      let n = nodes[i]
      return Element(fake: el, role: n.role, subrole: n.subrole, name: n.name, frame: placeless.contains(i) ? .zero : frame(i), kids: n.kids.map(self.el), enabled: true, hint: n.hint)
    }, value: { [self] el, name in
      count += 1
      guard let i = at(el) else { return axPid(el) == Self.program && name == kAXWindowsAttribute ? [self.el(0)] as CFArray : nil }
      if name == kAXParentAttribute { return nodes[i].up.map(self.el) }
      if name == kAXRoleAttribute { return nodes[i].role as CFString }
      if name == kAXChildrenAttribute { return nodes[i].kids.map(self.el) as CFArray }
      asked.append(name)
      return nodes[i].values[name]
    }, frame: { [self] el in
      count += 1; places += 1
      if placeUs > 0 { usleep(placeUs) }
      return at(el).flatMap { placeless.contains($0) ? nil : frame($0) }
    }, ask: { [self] el, q in
      count += 1
      guard engine != .none, let i = at(el), nodes[i].role == "AXWebArea" else { return nil }
      asked.append((q["AXSearchKey"] as! [String])[0])
      return answer(i, q).map(self.el)
    })
  }
  /// The same window, read child after child.
  var plain: ListingCalls { var c = calls; c.ask = { _, _ in nil }; c.value = { [self] el, name in name == kAXValueAttribute || name == kAXMinValueAttribute || name == kAXMaxValueAttribute ? calls.value(el, name) : nil }; return c }

  var far: FarCalls {
    FarCalls(value: { [self] in calls.value($0, $1) }, frame: calls.frame, act: { [self] el, name in
      done.append(name)
      guard scrolls, let i = at(el) else { return .actionUnsupported }
      scrolled = nodes[i].frame.midY - Self.view.midY
      return .success
    }, set: { [self] el, name, v in
      done.append(name)
      let i = at(el)!, part = (v as! NSNumber).doubleValue
      nodes[i].values[name] = v
      scrolled = part * (nodes[i].values["hidden"] as! NSNumber).doubleValue
      return .success
    })
  }
  func nodes(_ calls: ListingCalls, max: Int = 160) -> Nodes { Nodes([el(0)], Listing(.inView, calls), max: max, within: Self.view) }
  func fill(_ list: Int, _ n: Int, _ role: String = "AXRow", in x: CGFloat = 0) {
    for i in 0..<n {
      let f = CGRect(x: x, y: CGFloat(i) * 20, width: 200, height: 20), row = add(role, "File \(i)", f, in: list)
      add("AXStaticText", "File \(i)", f, in: row)
    }
  }
  func els(_ of: Range<Int>, in list: Int) -> AnyObject { nodes[list].kids[of].map(el) as CFArray }
}

private struct TreeSight: Sight {
  let tree: Tree
  var gone = false
  func round(_ named: [Named], whole: Bool, check: () throws -> Void) throws -> Round {
    if gone { throw Refused(.changed, "The window is gone.") }
    let got = try gathered([Root(el: tree.el(0), clip: whole ? .infinite : Tree.view, first: false)], named, whole: whole, tree.calls, check: check)
    return Round(place: Whereabouts(pid: 4242, windowId: 7, frame: Tree.view, bundleId: ""), seen: got.seen, complete: got.complete, page: got.page)
  }
  var then: () -> Void = {}
  func reaches(_ s: Seen, _ place: Whereabouts, for use: Use?) -> Bool { s.frame.intersects(Tree.view) }
  func same(_ s: Seen, _ place: Whereabouts) -> Bool { then(); return s.label == nil || tree.calls.read(s.el).map { s.called.stands($0, tree.calls) } == true }
  func bring(_ s: Seen) { try! bringIntoView(s.el, tree.far) {} }
}

private struct Answer { let hit: Seen?, refused: Refused?, took: UInt64 }
private func find(_ name: String, kind: String? = "button", in sight: TreeSight, asked: UInt64? = nil, scroll: Bool = true, use: String? = nil) -> Answer {
  var named: Json = ["name": name], wish: Json = ["wait": 0, "scroll": scroll]
  named["kind"] = kind; wish["named"] = named; wish["for"] = use
  let from = nowNs()
  do {
    let hit = try searchWhole(try Wish(wish), sight, asked: { _ in asked }) {}?.hits.first
    return Answer(hit: hit, refused: nil, took: nowNs() - from)
  } catch { return Answer(hit: nil, refused: error as? Refused, took: nowNs() - from) }
}
private func find(_ name: String, kind: String? = "button", in tree: Tree, asked: UInt64? = nil) -> Answer { find(name, kind: kind, in: TreeSight(tree: tree), asked: asked) }

/// A list of 948 files of which 21 are in view, and a button below it.
private func panel(_ role: String = "AXList", answers: String? = kAXVisibleChildrenAttribute, _ n: Int = 948) -> (tree: Tree, list: Int) {
  let tree = Tree(), list = tree.add(role, "", CGRect(x: 0, y: 0, width: 300, height: 420))
  tree.fill(list, n)
  tree.add("AXButton", "Cancel", CGRect(x: 600, y: 550, width: 80, height: 20))
  if let answers { tree.nodes[list].values[answers] = tree.els(0..<min(21, n), in: list) }
  return (tree, list)
}
/// A page of `n` rows with a button in each, one more at the very end, and what `more` puts between.
private func page(_ engine: Tree.Engine, _ n: Int, _ more: (Tree, Int) -> Void = { _, _ in }) -> (tree: Tree, area: Int) {
  let tree = Tree(engine), bar = tree.add("AXGroup", "", CGRect(x: 0, y: 0, width: 800, height: 30))
  tree.add("AXButton", "Reload", CGRect(x: 0, y: 0, width: 50, height: 20), in: bar)
  let area = tree.add("AXWebArea", "Page", CGRect(x: 0, y: 0, width: 800, height: 2_000 + CGFloat(n) * 30), moves: true), table = tree.add("AXGroup", "", CGRect(x: 0, y: 40, width: 800, height: CGFloat(n) * 30), in: area)
  for i in 0..<n {
    let f = CGRect(x: 0, y: 40 + CGFloat(i) * 30, width: 400, height: 30), row = tree.add("AXGroup", "", f, in: table)
    tree.add("AXStaticText", "Budi \(i)", f, in: row)
    let button = tree.add("AXButton", "Pilih \(i)", f.offsetBy(dx: 400, dy: 0), in: row)
    tree.add("AXStaticText", "Pilih \(i)", f.offsetBy(dx: 400, dy: 0), in: button)
  }
  more(tree, area)
  tree.add("AXButton", "Paling bawah", CGRect(x: 0, y: 50 + CGFloat(n) * 30, width: 80, height: 20), in: area)
  return (tree, area)
}
/// A frame as WebKit has it, with one more page in its own frame.
private func framed(_ tree: Tree, _ area: Int) {
  let box = CGRect(x: 0, y: 400, width: 300, height: 100), scroll = tree.add("AXScrollArea", "", box, in: area), inner = tree.add("AXWebArea", "Frame", box, in: scroll)
  tree.add("AXButton", "Bayar", CGRect(x: 10, y: 410, width: 50, height: 20), in: inner)
  let deep = tree.add("AXWebArea", "Deep", CGRect(x: 100, y: 420, width: 100, height: 50), in: tree.add("AXScrollArea", "", CGRect(x: 100, y: 420, width: 100, height: 50), in: inner))
  tree.add("AXButton", "Terdalam", CGRect(x: 110, y: 430, width: 50, height: 20), in: deep)
}
/// Everything a look says, in its order.
private func said(_ n: Nodes) -> [String] { (n.controls + n.labels).map { "\($0.e.role) \($0.name) \($0.e.frame!)" } }

/// Names as a person reads them: labels beside controls, and the texts of a row.
private func labelTest(_ out: inout Json) {
  func box(_ x: CGFloat, _ y: CGFloat, _ w: CGFloat = 60, _ h: CGFloat = 20) -> CGRect { CGRect(x: x, y: y, width: w, height: h) }
  func hit(_ tree: Tree, _ name: String, _ i: Int, kind: String? = nil, use: String? = nil) -> Bool { find(name, kind: kind, in: TreeSight(tree: tree), use: use).hit.map { CFEqual($0.el, tree.el(i)) } == true }
  /// The names a look gives to what has this role.
  func looks(_ tree: Tree, _ role: String) -> [String] { let n = tree.nodes(tree.calls); return (n.controls + n.labels).filter { $0.e.role == role }.map(\.name) }
  do {
    let tree = Tree(), text = tree.add("AXStaticText", "Date:", box(10, 10)), date = tree.add("AXDateTimeArea", "", box(80, 10, 120))
    out["label 1: a date field beside its label"] = hit(tree, "Date", date) && hit(tree, "Date", date, kind: "field") && looks(tree, "AXDateTimeArea") == ["Date:"]
    let renamed = find("Date", kind: nil, in: TreeSight(tree: tree, then: { tree.nodes[text].name = "Delete on" })).refused
    out["label 6: a label that changes before the second look"] = renamed?.code == .changed
  }
  do {
    let tree = Tree(), text = tree.add("AXStaticText", "Files", box(10, 10)), table = tree.add("AXTable", "", box(10, 35, 300, 200))
    out["label 2: a look names the table below its label, a find still means the text"] = looks(tree, "AXTable") == ["Files"] && hit(tree, "Files", text)
    tree.nodes[table].name = "Own"
    out["label 2: a table with a name keeps it"] = looks(tree, "AXTable") == ["Own"]
  }
  do {
    let tree = Tree()
    tree.add("AXStaticText", "From", box(10, 10)); let from = tree.add("AXTextField", "", box(80, 10))
    tree.add("AXStaticText", "To", box(150, 10)); let to = tree.add("AXTextField", "", box(220, 10))
    out["label 3: two fields in one row"] = hit(tree, "From", from) && hit(tree, "To", to) && looks(tree, "AXTextField") == ["From", "To"]
  }
  do {
    let tree = Tree(), names = ["First name", "Last name", "Street", "City"]
    for (i, name) in names.enumerated() {
      let x = CGFloat(i % 2) * 220 + 10, y = CGFloat(i / 2) * 60 + 10
      tree.add("AXStaticText", name, box(x, y, 80)); tree.add("AXTextField", "", box(x, y + 22, 200))
    }
    out["label 4: labels above the fields of two columns"] = looks(tree, "AXTextField") == names
  }
  do {
    let tree = Tree()
    tree.add("AXStaticText", "Delete", box(10, 10))
    for (i, role) in ["AXButton", "AXLink", "AXImage", "AXCell"].enumerated() { tree.add(role, "", box(CGFloat(80 + i * 70), 10)) }
    out["label 5: a button, link, picture or cell takes no label"] = looks(tree, "AXButton") == [""] && looks(tree, "AXLink") == [""] && find("Delete", kind: "button", in: tree).refused?.code == .notFound
      && !["AXButton", "AXLink", "AXImage", "AXCell", "AXMenuButton"].contains { borrows($0, "") }
  }
  do {
    let tree = Tree()
    tree.add("AXStaticText", "Name", box(10, 10)); let field = tree.add("AXTextField", "Name", box(80, 10))
    out["label 7: a label and a field with the same name"] = hit(tree, "Name", field)
    tree.add("AXStaticText", "Name", box(10, 60)); tree.add("AXTextField", "", box(80, 60))
    out["label 7: a name of its own goes before a borrowed one"] = hit(tree, "Name", field)
  }
  for engine in [Tree.Engine.chrome, .webKit] {
    let tree = Tree(engine), area = tree.add("AXWebArea", "Page", box(0, 0, 800, 600)), group = tree.add("AXGroup", "", box(0, 0, 400, 40), in: area)
    tree.add("AXStaticText", "Amount", box(10, 10), in: group); let field = tree.add("AXTextField", "", box(80, 10), in: group)
    out["label 8 \(engine): a field in view on a page"] = hit(tree, "Amount", field)
  }
  do {
    let tree = Tree(), table = tree.add("AXTable", "", box(0, 0, 300, 200)), row = tree.add("AXRow", "", box(0, 0, 300), in: table), cell = tree.add("AXCell", "", box(0, 0, 300), in: row)
    tree.add("AXImage", "Document", box(0, 0, 20), in: cell); tree.add("AXStaticText", "Row 7", box(30, 0, 100), in: cell)
    out["label 9: a row with a picture answers to both names"] = hit(tree, "Row 7", row, kind: "row") && hit(tree, "Document Row 7", row, kind: "row") && looks(tree, "AXRow") == ["Row 7"]
    tree.add("AXStaticText", "12 KB", box(150, 0), in: cell)
    out["label 9: a row answers to its first text"] = hit(tree, "Row 7", row, kind: "row") && looks(tree, "AXRow") == ["Row 7 12 KB"]
    // For `pick` the row is read attribute by attribute.
    let file = tree.add("AXRow", "", box(0, 40, 300), in: table), icon = tree.add("AXImage", "Folder", box(0, 40, 20), in: file, values: [kAXTitleAttribute: "Folder" as CFString])
    for (i, s) in ["Report", "3 MB"].enumerated() { tree.add("AXStaticText", "", box(30 + CGFloat(i) * 80, 40), in: file, values: [kAXValueAttribute: s as CFString]) }
    func same(_ names: [String]) -> Bool { tree.calls.read(tree.el(file))!.called(tree.calls).all == names && Control(el: tree.el(table), read: tree.calls.value).names(tree.el(file)) == names }
    let both = same(["Report 3 MB", "Folder Report 3 MB", "Report"])
    for i in tree.nodes[file].kids where i != icon { tree.nodes[i].values = [:] }
    out["label 9: a row with a picture has the same names for a find and a pick"] = both && same(["Folder"])
    tree.nodes[table].kids.removeLast()
    let twin = tree.add("AXRow", "", box(0, 20, 300), in: table)
    tree.add("AXStaticText", "Row 7", box(30, 20, 100), in: twin)
    out["label 9: two rows of one name"] = find("Row 7", kind: "row", in: tree).refused?.code == .ambiguous
  }
  do {
    let tree = Tree(), scroll = tree.add("AXScrollArea", "", box(0, 0, 200, 100)), table = tree.add("AXTable", "", box(0, 0, 600, 100), in: scroll), row = tree.add("AXRow", "", box(0, 0, 600), in: table)
    tree.add("AXButton", "Near", box(10, 0), in: row); tree.add("AXButton", "Away", box(400, 0), in: row); tree.add("AXStaticText", "Hidden", box(500, 0), in: row)
    let look = tree.nodes(tree.calls)
    out["label 10: columns scrolled out of a small table"] = look.controls.map(\.name) == ["Near"] && !look.labels.contains { $0.e.isText }
  }
  do {
    let (tree, list) = panel("AXTable", answers: kAXVisibleRowsAttribute, 3_000)
    tree.nodes[list].values[kAXRowsAttribute] = tree.els(0..<3_000, in: list)
    tree.add("AXStaticText", "Total", box(400, 550)); let field = tree.add("AXTextField", "", box(470, 550))
    let there = hit(tree, "Total", field), reads = tree.reads
    tree.reads = 0
    // The window, the table, 21 rows with a text each, and three more; then the field and its label once more before it counts.
    out["label 12: a list of 3,000 rows is not read for a label"] = there && reads == 47 + 2 && hit(tree, "Cancel", tree.nodes[0].kids[1]) && tree.reads == 47
  }
  do {
    let tree = Tree(), text = tree.add("AXStaticText", "Email", box(10, 10)), field = tree.add("AXTextField", "", box(80, 10, 120)), hint = "name@example.com"
    tree.nodes[field].hint = hint
    let seen = find("Email", kind: nil, in: tree).hit!, was = tree.calls.read(tree.el(field))!
    func now() -> Element { tree.calls.read(tree.el(field))! }
    out["hint 5: named by its label, found by both"] = seen.name == "Email" && hit(tree, "Email", field) && hit(tree, hint, field) && looks(tree, "AXTextField") == ["Email"]
    out["rules 5: they get the borrowed name"] = try! seen.called.judged(now(), tree.calls) == "Email"
    tree.nodes[field].hint = ""
    out["hint 6: with a text in it still the same"] = hit(tree, "Email", field) && seen.called.stands(now(), tree.calls) && seen.called.unchanged(now(), since: was, tree.calls) && (try? seen.called.judged(now(), tree.calls)) == "Email"
    tree.nodes[text].name = "Delete account"
    var refused: Reason?
    do { _ = try seen.called.judged(now(), tree.calls) } catch { refused = (error as? Refused)?.code }
    out["label 10: a label that changes between the look and the press"] = refused == .changed && !seen.called.stands(now(), tree.calls) && !seen.called.unchanged(now(), since: was, tree.calls)
    tree.nodes[text].name = "Email"; tree.nodes[field].name = "Own"; tree.nodes[field].hint = hint
    out["hint 5: its own name wins"] = looks(tree, "AXTextField") == ["Own"] && !seen.called.stands(now(), tree.calls) && (try? seen.called.judged(now(), tree.calls)) == "Own"
    tree.nodes[field].name = ""
    let other = tree.add("AXTextField", "", box(80, 300, 120))
    tree.nodes[other].hint = hint
    out["hint 5: two fields with one placeholder, one of them labelled"] = find(hint, kind: nil, in: tree).refused?.code == .ambiguous
  }
  do {
    let tree = Tree(), field = tree.add("AXTextField", "", box(80, 10, 120))
    tree.nodes[field].hint = "Search"
    let seen = find("Search", kind: nil, in: tree).hit, now = tree.calls.read(tree.el(field))!
    out["hint 7: without a label the placeholder is its name"] = hit(tree, "Search", field) && looks(tree, "AXTextField") == ["Search"] && seen?.called.stands(now, tree.calls) == true && (try? seen?.called.judged(now, tree.calls)) == "Search"
  }
  do {
    let tree = Tree(), text = tree.add("AXStaticText", "Number", box(10, 10)), label = Called(name: "Number", also: ["Card number"], label: tree.el(text))
    /// The name and help the rules get.
    func rules(_ called: Called, hint: String, help: String = "") -> [String]? {
      let e = Element(fake: tree.el(99), role: "AXTextField", subrole: "", name: "", frame: box(80, 10), kids: [], enabled: true, hint: hint, help: help)
      return (try? called.judged(e, tree.calls)).map { [$0, called.help(e)] }
    }
    out["rules 5: they get the label and the placeholder, each once"] = rules(label, hint: "Card number") == ["Number", "Card number"] && rules(label, hint: "Card number", help: "16 digits") == ["Number", "16 digits · Card number"]
      && rules(Called(), hint: "Card number", help: "16 digits") == ["Card number", "16 digits"] && rules(label, hint: "", help: "16 digits") == ["Number", "16 digits"] && rules(label, hint: "") == ["Number", ""]
  }

  // What the step does with it.
  do {
    let tree = Tree()
    tree.add("AXStaticText", "Date", box(10, 10)); let date = tree.add("AXDateTimeArea", "", box(80, 10, 120))
    out["for 1: a date beside its label"] = hit(tree, "Date", date, use: "set") && hit(tree, "Date", date, use: "press")
  }
  do {
    let tree = Tree(), text = tree.add("AXStaticText", "Files", box(10, 10)), table = tree.add("AXTable", "", box(10, 35, 300, 200))
    out["for 2: pick takes the table, a click the text"] = hit(tree, "Files", table, use: "pick") && find("Files", kind: nil, in: TreeSight(tree: tree), use: "pick").hit?.name == "Files" && hit(tree, "Files", text, use: "press") && hit(tree, "Files", text)
    tree.nodes[table].name = "Files"
    out["for 2: a table is there for pick and text only"] = ["press", "fill", "set", nil].allSatisfy { hit(tree, "Files", text, use: $0) } && hit(tree, "Files", table, use: "pick") && hit(tree, "Files", text, use: "text")
    tree.nodes[text].name = "Other"
    out["for 2: only the table has the name"] = hit(tree, "Files", table, use: "text") && ["press", "fill", "set", nil].allSatisfy { find("Files", kind: nil, in: TreeSight(tree: tree), use: $0).refused?.code == .notFound }
    tree.add("AXOutline", "Files", box(350, 35, 300, 200))
    out["for 2: two tables of one name"] = find("Files", kind: nil, in: TreeSight(tree: tree), use: "pick").refused?.code == .ambiguous
  }
  for engine in [Tree.Engine.chrome, .webKit] {
    let (tree, _) = page(engine, 60) { tree, area in
      let group = tree.add("AXGroup", "", box(0, 1_000, 400, 40), in: area)
      tree.add("AXStaticText", "Amount", box(10, 1_010), in: group); tree.add("AXTextField", "", box(80, 1_010), in: group)
      tree.add("AXTextField", "Note", box(80, 1_050), in: area)
    }
    let field = tree.nodes.firstIndex { $0.role == "AXTextField" }!, note = field + 1, all = [Root(el: tree.el(0), clip: .infinite, first: false)]
    tree.scrolls = true
    out["for 3 \(engine): a field scrolled away with its label"] = hit(tree, "Amount", field, use: "fill") && tree.done == ["AXScrollToVisible"]
    out["for 3 \(engine): the same in view"] = hit(tree, "Amount", field, use: "fill")
    func reads(_ v: Json, _ name: String) -> Int {
      tree.reads = 0
      _ = try! gathered(all, try! Wish(v.merging(["named": ["name": name], "wait": 0, "scroll": true]) { $1 }).named, whole: true, tree.calls) {}
      return tree.reads
    }
    let once = reads([:], "Note")
    out["for 3 \(engine): what is found by its name is read once"] = reads(["for": "fill"], "Note") == once && reads(["for": "press"], "Amount") == reads([:], "Amount") && reads(["for": "fill"], "Amount") > 2 * once
    out["for 3 \(engine): and it is that field"] = hit(tree, "Note", note, use: "fill")
  }
  do {
    let tree = Tree(), button = tree.add("AXButton", "Search", box(10, 10)), field = tree.add("AXTextField", "Search", box(80, 10))
    out["for 4: a button and a field of one name"] = ["fill", "set", "text"].allSatisfy { hit(tree, "Search", field, use: $0) } && find("Search", kind: nil, in: TreeSight(tree: tree), use: "press").refused?.code == .ambiguous
    tree.add("AXTextField", "Search", box(80, 60))
    out["for 4: two that can take it"] = find("Search", kind: nil, in: TreeSight(tree: tree), use: "fill").refused?.code == .ambiguous
    out["for 8: none can take it, so all stay"] = hit(tree, "Search", button, kind: "button", use: "set") && find("Search", kind: nil, in: TreeSight(tree: tree), use: "pick").refused?.code == .ambiguous
  }
  do {
    let (tree, list) = panel("AXTable", answers: kAXVisibleRowsAttribute, 3_000)
    tree.nodes[list].values[kAXRowsAttribute] = tree.els(0..<3_000, in: list)
    tree.add("AXStaticText", "Total", box(400, 550)); let field = tree.add("AXTextField", "", box(470, 550))
    out["for 11: a list of 3,000 rows takes as many reads as before"] = hit(tree, "Total", field, use: "fill") && tree.reads == 47 + 2
  }

  // The places alone.
  func text(_ f: CGRect, _ serves: [Int] = []) -> Thing { Thing(frame: f, isText: true, serves: serves) }
  func field(_ f: CGRect, tick: Bool = false, run: Int? = nil) -> Thing { Thing(frame: f, isText: false, borrows: true, tick: tick, run: run) }
  let button = Thing(frame: box(80, 10), isText: false)
  out["label place: another control between"] = lent([text(box(10, 10)), button, field(box(150, 10))]) == [:]
  out["label place: a text goes to the nearest control only"] = lent([text(box(10, 10)), field(box(80, 10)), field(box(80, 21, 60, 10))]).count <= 1 && lent([text(box(10, 10)), field(box(80, 10)), field(box(10, 35))]) == [1: 0]
  out["label place: two equally good ones are none"] = lent([text(box(10, 5)), text(box(10, 16)), field(box(80, 5, 60, 30))]) == [:]
  out["label place: too far above, or another left edge"] = lent([text(box(10, 10)), field(box(10, 70))]) == [:] && lent([text(box(10, 10)), field(box(40, 35))]) == [:]
  out["label place: right of a tick, never right of a field"] = lent([field(box(10, 10, 20), tick: true), text(box(35, 10))]) == [0: 1] && lent([field(box(10, 10, 20)), text(box(35, 10))]) == [:]
  out["label place: the parts of one date"] = lent([text(box(10, 10)), field(box(80, 10, 20), run: 1), field(box(102, 10, 20), run: 1), field(box(124, 10, 20), run: 1)]) == [1: 0]
  out["label place: what a text says it serves goes first"] = lent([text(box(10, 10), [2]), text(box(10, 40)), field(box(80, 40))]) == [2: 0]
  out["label place: nothing there"] = lent([]) == [:] && lent([field(box(10, 10))]) == [:]
}

/// Long lists that do not say what of them is in view, as each column of Finder.
private func untoldTest(_ out: inout Json) {
  let limit: UInt64 = 1_500_000_000
  /// Columns of `n` files side by side, 21 of each in view, and a button beside them.
  func columns(_ n: Int = 1_248, _ many: Int = 1) -> (tree: Tree, lists: [Int]) {
    let tree = Tree(), lists = (0..<many).map { i in
      let box = CGRect(x: i * 220, y: 0, width: 200, height: 420), area = tree.add("AXScrollArea", "", box)
      return tree.add("AXList", "", CGRect(x: box.minX, y: 0, width: 200, height: CGFloat(n) * 20), in: area, moves: true)
    }
    for (i, list) in lists.enumerated() { tree.fill(list, n, in: CGFloat(i) * 220) }
    tree.add("AXButton", "Cancel", CGRect(x: 700, y: 550, width: 80, height: 20))
    tree.readUs = 1_000
    return (tree, lists)
  }
  func rename(_ tree: Tree, _ list: Int, _ row: Int, _ name: String) { let i = tree.nodes[list].kids[row]; tree.nodes[i].name = name; tree.nodes[tree.nodes[i].kids[0]].name = name }
  func row(_ name: String, _ tree: Tree) -> Answer { find(name, kind: "row", in: tree) }
  func rows(_ n: Nodes) -> [String] { n.labels.filter { $0.e.role == "AXRow" }.map(\.name) }
  let files = (0..<21).map { "File \($0)" }

  for (what, answers) in [("no answer", nil), ("an empty one", [] as CFArray)] as [(String, AnyObject?)] {
    let (tree, lists) = columns()
    tree.nodes[lists[0]].values[kAXVisibleChildrenAttribute] = answers
    let hit = row("File 7", tree), reads = tree.reads
    out["long 1: \(what): a name in view is found, with 60 reads at most, not \(reads)"] = hit.hit?.name == "File 7" && reads <= 60
    let look = tree.nodes(tree.calls)
    out["long 1: \(what): the look is whole"] = look.whole && rows(look) == files && look.controls.map(\.name) == ["Cancel"]
  }
  do {
    let (tree, lists) = columns()
    rename(tree, lists[0], 20, "File 7")
    let two = row("File 7", tree).refused
    out["long 2: two in view"] = two?.message == "More than one has this name." && two?.near?.count == 2
    rename(tree, lists[0], 20, "File 20"); rename(tree, lists[0], 900, "File 7")
    out["long 3: one more that is scrolled away"] = row("File 7", tree).hit.map { CFEqual($0.el, tree.el(tree.nodes[lists[0]].kids[7])) } == true
  }
  do {
    let (tree, _) = columns()
    tree.readUs = 0; tree.scrolls = true
    out["long 4: one that is only scrolled away is brought into view"] = row("File 900", tree).hit.map { $0.name == "File 900" && Tree.view.contains($0.frame) } == true && tree.done == ["AXScrollToVisible"]
  }
  do {
    let (tree, lists) = columns(), list = lists[0]
    tree.nodes[list].kids.reverse()
    let look = tree.nodes(tree.calls)
    out["long 5: out of order"] = look.whole && rows(look) == files.reversed() && row("File 0", tree).hit != nil
    let (grid, those) = columns(), kids = grid.nodes[those[0]].kids
    for (i, kid) in kids.enumerated() { for k in [kid] + grid.nodes[kid].kids { grid.nodes[k].frame = CGRect(x: i % 2 * 100, y: i / 2 * 20, width: 100, height: 20) } }
    let all = grid.nodes(grid.calls)
    out["long 5: two in each line"] = all.whole && rows(all) == (0..<42).map { "File \($0)" } && row("File 41", grid).hit != nil
  }
  do {
    let (tree, lists) = columns(), kids = tree.nodes[lists[0]].kids
    for (i, at) in [1_000, 1_100].enumerated() { tree.add("AXButton", "Inside \(i)", CGRect(x: 0, y: 40, width: 50, height: 20), in: kids[at]); tree.nodes[tree.nodes.count - 1].moves = false }
    tree.placeless = [kids[1_000]]; tree.nodes[kids[1_100]].frame.size = .zero
    out["long 6: without a place, or with an empty one, it is read"] = find("Inside 0", in: tree).hit != nil && find("Inside 1", in: tree).hit != nil && tree.nodes(tree.calls).whole
  }
  do {
    let (tree, lists) = columns()
    tree.nodes[lists[0]].values[kAXVisibleChildrenAttribute] = tree.els(0..<21, in: lists[0])
    out["long 7: one that tells is not asked for places"] = tree.nodes(tree.calls).whole && tree.places == 1
    let (free, _) = columns(60)
    walk([free.el(0)], limit: .max, ms: 1_000, listing: Listing(.inView, free.calls)) { _ in true }
    out["long 7: nor is any where all is wanted"] = free.places == 0 && free.reads == 124
  }
  do {
    let (tree, _) = columns(40), look = tree.nodes(tree.calls)
    out["long 8: a list of 40"] = tree.places == 0 && tree.asked.allSatisfy { !$0.hasPrefix("AXVisible") } && look.whole && said(look) == said(tree.nodes(tree.plain))
  }
  do {
    let (tree, _) = columns()
    tree.placeUs = 1_000; tree.readUs = 2_000
    let no = row("File 7", tree)
    out["long 9: slow places: not all read, so nothing is pressed"] = no.refused?.partly == true && no.took < limit && tree.places <= 401
    let (last, those) = columns()
    last.placeUs = 1_000; last.readUs = 500; last.nodes[those[0]].kids.reverse()
    let far = row("File 7", last)
    out["long 9: what was not asked in time is read, and then it is all"] = far.hit?.name == "File 7" && last.reads > 800
    // All lists of a window share the time, else nothing is left to read with.
    let (three, _) = columns(1_248, 3)
    three.placeUs = 1_000; three.readUs = 2_000
    let look = three.nodes(three.calls)
    out["long 9: three slow lists: the look still names what it can"] = !look.whole && Array(rows(look).prefix(21)) == files && three.places <= 401
  }
}

func listingTest() -> Never {
  var out: Json = [:]
  let second: UInt64 = 1_000_000_000
  TrialClock.start()

  // 1 to 5: long lists.
  for (role, attribute) in [("AXList", kAXVisibleChildrenAttribute), ("AXBrowser", kAXVisibleChildrenAttribute), ("AXTable", kAXVisibleRowsAttribute), ("AXOutline", kAXVisibleRowsAttribute)] {
    let (tree, list) = panel(role, answers: attribute)
    if attribute == kAXVisibleRowsAttribute {
      tree.nodes[list].values[kAXRowsAttribute] = tree.els(0..<948, in: list)
      tree.add("AXButton", "Date Modified", CGRect(x: 0, y: 0, width: 100, height: 20), in: list)
    }
    if role == "AXList" { tree.readUs = 3_500 } // about 4 ms each, as measured
    let from = nowNs(), look = tree.nodes(tree.calls), took = nowNs() - from, calls = tree.count, cancel = find("cancel", in: tree)
    // About 50 today: the window, the list, the button and 21 rows with a text each. All 948 take some 1,900.
    out["1 \(role) of 948: what is in view, within a second and 75 calls"] = look.whole && took < second && calls <= 75 && look.labels.filter { $0.e.role == "AXRow" }.map(\.name) == (0..<21).map { "File \($0)" }
      && look.controls.map(\.name) == ["Cancel"] + (attribute == kAXVisibleRowsAttribute ? ["Date Modified"] : [])
    out["1 \(role) of 948: Cancel is the only one"] = cancel.hit?.name == "Cancel"
    if role == "AXList" {
      tree.placeUs = 3_500 // else the places alone would tell
      let old = tree.nodes(tree.plain)
      out["1 without its answer the look says that something is missing"] = !old.whole
      tree.nodes[list].values = [:]
      let no = find("Cancel", in: tree).refused
      out["1 not all read has its own word"] = no?.code == .ambiguous && no?.partly == true && no?.near?.count == 1
    }
  }
  do {
    let (tree, list) = panel()
    let row = tree.nodes[list].kids[900], far = tree.add("AXButton", "Cancel", tree.frame(row), in: row)
    out["3 one more far down in the list is none in view"] = find("Cancel", in: tree).hit.map { CFEqual($0.el, tree.el(far)) } == false
    tree.add("AXButton", "Cancel", CGRect(x: 700, y: 550, width: 80, height: 20))
    let two = find("Cancel", in: tree).refused
    out["2 two in view"] = two?.code == .ambiguous && two?.partly == false && two?.near?.count == 2
    for i in [901, 902] { tree.add("AXButton", "Open", tree.frame(tree.nodes[list].kids[i]), in: tree.nodes[list].kids[i]) }
    let away = find("Open", in: tree).refused
    out["3 two of a name, both out of view"] = away?.code == .ambiguous && tree.done.isEmpty
  }
  do {
    let (tree, _) = panel("AXList", 30)
    out["4 a list of 30 is read as before"] = said(tree.nodes(tree.calls)) == said(tree.nodes(tree.plain)) && !tree.asked.contains { $0.hasPrefix("AXVisible") }
  }
  for (what, rows) in [("an error", nil), ("none", 0..<0), ("rows out of view", 40..<60)] as [(String, Range<Int>?)] {
    for role in ["AXList", "AXTable"] {
      let (tree, list) = panel(role, answers: nil, 60)
      if let rows { for name in [kAXVisibleRowsAttribute, kAXVisibleChildrenAttribute] { tree.nodes[list].values[name] = tree.els(rows, in: list) } }
      let new = tree.nodes(tree.calls)
      out["5 \(role) answers \(what): read as before"] = new.whole && said(new) == said(tree.nodes(tree.plain)) && new.labels.contains { $0.name == "File 20" }
    }
  }

  // 6 to 8: web pages.
  // Judged by the calls, about 160 for the one in view and 260 for the last one: on a busy Mac the time says nothing.
  for engine in [Tree.Engine.chrome, .webKit] {
    let (tree, _) = page(engine, 3_000)
    let near = find("Pilih 5", in: tree), calls = tree.count, look = tree.nodes(tree.calls), looked = tree.count
    out["6 \(engine): a button in view among 3,000 rows"] = near.hit?.name == "Pilih 5" && calls <= 240 && look.whole && look.controls.map(\.name).contains("Pilih 5") && !look.controls.map(\.name).contains("Pilih 50")
    tree.scrolls = true
    let far = find("Paling bawah", in: tree)
    out["6 \(engine): the last one comes into view and is judged there"] = far.hit.map { $0.name == "Paling bawah" && Tree.view.contains($0.frame) } == true && tree.done == ["AXScrollToVisible"] && tree.count - looked <= 380
  }
  do {
    let (tree, area) = page(.chrome, 60)
    tree.add("AXButton", "Hapus", CGRect(x: 0, y: 1_000, width: 50, height: 20), in: area)
    tree.add("AXButton", "Hapus", CGRect(x: 0, y: 1_500, width: 50, height: 20), in: area)
    let two = find("Hapus", in: tree).refused
    out["6 two of a name far down a page"] = two?.code == .ambiguous && two?.partly == false
    // Its name has two spaces, which the page's own search takes at their word.
    tree.add("AXButton", "Rp  5.000", CGRect(x: 0, y: 1_600, width: 50, height: 20), in: area)
    tree.scrolls = true
    out["6 a name the page's search does not find is read for"] = find("Rp 5.000", in: tree).hit?.name == "Rp  5.000"
  }
  for engine in [Tree.Engine.chrome, .webKit] {
    let (tree, _) = page(engine, 5, framed)
    out["7 \(engine): what lies in frames"] = find("Bayar", in: tree).hit != nil && find("Terdalam", in: tree).hit != nil
    out["7 \(engine): with frames the same as child after child"] = said(tree.nodes(tree.calls)) == said(tree.nodes(tree.plain))
  }
  do {
    let (tree, _) = page(.none, 30, framed)
    out["8 a page that does not know the question is read as before"] = tree.nodes(tree.calls).whole && said(tree.nodes(tree.calls)) == said(tree.nodes(tree.plain)) && find("Terdalam", in: tree).hit != nil
  }

  // 9: passwords.
  for engine in [Tree.Engine.chrome, .webKit] {
    let box = CGRect(x: 500, y: 500, width: 100, height: 20)
    let (tree, _) = page(engine, 1_000) { $0.add("AXTextField", "Kata sandi", box, in: $1, subrole: kAXSecureTextFieldSubrole) }
    let fields = SecureFields(calls: tree.calls)
    fields.search([Tree.program], within: Tree.view)
    out["9 \(engine): a password field after 3,000 others is blackened"] = fields.frames(secureInput: false, of: Tree.program) == [box]
    out["9 \(engine): and named as one"] = find("Kata sandi", kind: "field", in: tree).hit?.secure == true
    let (many, _) = page(engine, 0) { t, area in
      t.add("AXTextField", "Kata sandi", box, in: area, subrole: kAXSecureTextFieldSubrole)
      for i in 0..<2_600 { t.add("AXTextField", "Isi \(i)", box, in: area) }
    }
    let at = CGRect(x: 10, y: 10, width: 90, height: 20)
    func unread(_ typing: Bool, focus subrole: String?) -> [CGRect]? {
      let fields = SecureFields(calls: many.calls) { _ in subrole.map { Element(fake: many.el(0), role: "AXTextField", subrole: $0, name: "", frame: at, kids: [], enabled: true) } }
      fields.search([Tree.program], within: Tree.view)
      return fields.frames(secureInput: typing, of: Tree.program)
    }
    out["9 \(engine): not all searched while a password is typed: all of it is black"] = unread(true, focus: "") == nil && unread(true, focus: nil) == nil
    out["9 \(engine): not all searched, but it is known where it is typed"] = unread(true, focus: kAXSecureTextFieldSubrole) == [box, at]
    out["9 \(engine): not all searched and nobody types one: what was found is black"] = unread(false, focus: "") == [box]
    let (without, _) = page(engine, 1_000)
    let none = SecureFields(calls: without.calls)
    none.search([Tree.program], within: Tree.view)
    out["9 \(engine): a page without a field is not black"] = none.frames(secureInput: false, of: Tree.program) == []
  }

  // 10 and 11: a page that is not all there yet.
  do {
    let (tree, area) = page(.chrome, 5)
    let check = tree.add("AXCheckBox", "Ingat saya", CGRect(x: 0, y: 300, width: 20, height: 20), in: area, values: [kAXValueAttribute: "" as CFString])
    tree.add("AXIncrementor", "Hari", CGRect(x: 0, y: 330, width: 20, height: 20), in: area, values: [kAXMinValueAttribute: 1 as CFNumber, kAXMaxValueAttribute: 31 as CFNumber])
    out["10 a look sees that a state is missing"] = tree.nodes(tree.calls).lacks
    let asked = nowNs()
    var looks = 0
    let whole = try! untilWhole(asked: { _ in asked }, pause: { usleep(20_000); looks += 1; if looks == 5 { tree.nodes[check].values[kAXValueAttribute] = 0 as CFNumber } }, { tree.nodes(tree.calls) }, lacks: \.lacks)
    out["10 a look waits for it, and no longer"] = !whole.lacks && looks == 5
  }
  do {
    // A date part, not a checkbox: `find` reads the state of that one from macOS, which knows nothing of this tree.
    let (tree, area) = page(.chrome, 5), day = tree.add("AXIncrementor", "Hari", CGRect(x: 0, y: 330, width: 20, height: 20), in: area, values: [kAXMinValueAttribute: 1 as CFNumber, kAXMaxValueAttribute: 31 as CFNumber])
    let there = find("Hari", kind: nil, in: tree, asked: nowNs())
    out["10 what has its state is not waited for"] = there.hit != nil && there.took < second / 2
    tree.nodes[day].values = [:]
    let first = find("Hari", kind: nil, in: tree, asked: nowNs() - 2_300_000_000), next = find("Hari", kind: nil, in: tree, asked: nowNs() - 2_700_000_000)
    out["10 a find waits once, until 2.6 s after it was asked"] = first.hit != nil && first.took >= 290_000_000 && next.hit != nil && next.took < 200_000_000
    let missing = find("Tidak ada", in: tree, asked: nowNs() - 2_300_000_000), again = find("Tidak ada", in: tree, asked: nowNs() - 2_700_000_000)
    out["10 a name that is not there: one wait"] = missing.refused?.code == .notFound && missing.took >= 290_000_000 && again.refused?.code == .notFound && again.took < 250_000_000
    out["10 a window without a page does not wait"] = find("Tidak ada", in: panel("AXList", 5).tree, asked: nowNs()).took < second / 2
    let closed = find("Pilih 1", in: TreeSight(tree: tree, gone: true), asked: nowNs())
    out["11 a window that closed says so at once"] = closed.refused?.code == .changed && closed.took < second / 2
  }

  // 12: pages of ordinary size.
  for engine in [Tree.Engine.chrome, .webKit] {
    let (tree, _) = page(engine, 40) { tree, area in
      let nav = tree.add("AXList", "", CGRect(x: 500, y: 0, width: 300, height: 30), in: area)
      for i in 0..<4 {
        let f = CGRect(x: 500 + i * 60, y: 0, width: 50, height: 20), item = tree.add("AXGroup", "", f, in: nav), link = tree.add("AXLink", "Menu \(i)", f, in: item)
        tree.add("AXStaticText", "Menu \(i)", f, in: link); tree.add("AXImage", "Ikon \(i)", f, in: link)
      }
      tree.add("AXTextField", "Cari", CGRect(x: 0, y: 35, width: 100, height: 20), in: area)
      framed(tree, area)
    }
    let new = tree.nodes(tree.calls), old = tree.nodes(tree.plain)
    out["12 \(engine): the same names in the same order"] = new.whole && old.whole && said(new) == said(old) && new.controls.count > 20
    let names = try! ["Menu 1", "Pilih 3", "Cari"].map { try Named(["name": $0]) }, root = [Root(el: tree.el(0), clip: Tree.view, first: false)]
    let a = try! gathered(root, names, whole: false, tree.calls) {}, b = try! gathered(root, names, whole: false, tree.plain) {}
    out["12 \(engine): the same things for a find, each in the same one"] = a.complete && b.complete && a.seen.map { "\($0.role) \($0.name) \($0.frame) \($0.inside ?? -1)" } == b.seen.map { "\($0.role) \($0.name) \($0.frame) \($0.inside ?? -1)" }
  }

  // Far things in a program's own list.
  do {
    let tree = Tree(), area = tree.add("AXScrollArea", "", CGRect(x: 0, y: 0, width: 300, height: 400)), list = tree.add("AXTable", "", CGRect(x: 0, y: 0, width: 300, height: 2_000), in: area, moves: true)
    tree.fill(list, 100)
    let bar = tree.add("AXScrollBar", "", CGRect(x: 290, y: 0, width: 10, height: 400), in: area, values: [kAXValueAttribute: 0.0 as CFNumber, "hidden": 1_600 as CFNumber])
    tree.nodes[area].values[kAXVerticalScrollBarAttribute] = tree.el(bar)
    let row = find("File 70", kind: "row", in: tree)
    out["far: the bar brings a row, which is judged where it lies then"] = row.hit.map { CGRect(x: 0, y: 0, width: 300, height: 400).contains($0.frame) } == true && tree.done == ["AXScrollToVisible", kAXValueAttribute]
    // A bar that hardly moves anything.
    tree.scrolled = 0; tree.done = []; tree.nodes[bar].values = [kAXValueAttribute: 0.0 as CFNumber, "hidden": 1 as CFNumber]
    try! bringIntoView(tree.el(tree.nodes[list].kids[70]), tree.far) {}
    out["far: ten moves at most"] = (2...11).contains(tree.done.count)
    var stops = 0
    tree.done = []
    let ended = Result { try bringIntoView(tree.el(tree.nodes[list].kids[70]), tree.far) { stops += 1; throw Refused(.stopped, "") } }
    out["far: the brake is asked first"] = stops == 1 && tree.done.isEmpty && (try? ended.get()) == nil
  }
  /// A scroll area with its bar; `hidden`: how far that one really goes.
  func scroller(_ hidden: Int) -> (tree: Tree, area: Int) {
    let tree = Tree(), area = tree.add("AXScrollArea", "", CGRect(x: 0, y: 0, width: 300, height: 400))
    let bar = tree.add("AXScrollBar", "", CGRect(x: 290, y: 0, width: 10, height: 400), in: area, values: [kAXValueAttribute: 0.0 as CFNumber, "hidden": hidden as CFNumber])
    tree.nodes[area].values[kAXVerticalScrollBarAttribute] = tree.el(bar)
    return (tree, area)
  }
  func lines(_ n: Int, _ tree: Tree, in area: Int) { for i in 0..<n { tree.add("AXStaticText", "File \(i)", CGRect(x: 0, y: i * 20, width: 200, height: 20), in: area, moves: true) } }
  func length(_ tree: Tree, _ area: Int) -> (Double?, reads: Int) {
    var reads = 0
    let long = contentLength(of: tree.el(area), vertical: true, value: tree.far.value) { reads += 1; return tree.far.frame($0) }
    return (long, reads)
  }
  func comes(_ tree: Tree) -> Bool {
    let hit = find("File 70", kind: "text", in: tree).hit
    return hit.map { CGRect(x: 0, y: 0, width: 300, height: 400).contains($0.frame) } == true && (1...3).contains(tree.done.filter { $0 == kAXValueAttribute }.count)
  }
  do {
    let (tree, area) = scroller(1_600)
    lines(100, tree, in: area)
    out["far: lines that lie in the scroll area itself"] = length(tree, area).0 == 2_000 && comes(tree)
    let (many, all) = scroller(9_600)
    lines(500, many, in: all)
    let long = length(many, all)
    out["far: of many lines only both ends are read"] = long.0 == 10_000 && long.reads <= 200
    let (one, only) = scroller(1_600)
    lines(100, one, in: one.add("AXGroup", "", CGRect(x: 0, y: 0, width: 300, height: 2_000), in: only, moves: true))
    out["far: one tall child"] = length(one, only).0 == 2_000 && comes(one)
    // The view of what is shown, not of all that is there.
    let (short, view) = scroller(1_600)
    lines(100, short, in: short.add("AXGroup", "", CGRect(x: 0, y: 0, width: 300, height: 400), in: view))
    out["far: children that do not tell the length"] = length(short, view).0 == 400 && comes(short)
  }
  untoldTest(&out)
  labelTest(&out)
  print(String(decoding: try! JSONSerialization.data(withJSONObject: out, options: .sortedKeys), as: UTF8.self))
  exit(0)
}
