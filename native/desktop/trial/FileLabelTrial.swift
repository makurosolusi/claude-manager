// The names of files in a view of columns, and the box in which one is renamed, on a made-up screen: as Finder and the Open and Save windows draw them.
import AppKit

private typealias M = MadeUpZones
private let filename = "AXFilename"

/// A window with a column of files. `pid`: whose window it is.
private final class Columns {
  let d: Desk, column: M.Node, app: M.Node, window: M.Node
  private var y: CGFloat = 160
  private(set) var asked: [(el: AXUIElement, name: String)] = []

  init(_ folder: URL, in pid: pid_t = M.finder) {
    d = Desk(folder); app = d.mac.app(pid)
    window = pid == M.finder ? d.window : d.page
    let area = window.frame!.insetBy(dx: 0, dy: 30), browser = d.mac.add(kAXBrowserRole, "", area, in: window)
    column = d.mac.add(kAXListRole, "", area, in: d.mac.add(kAXScrollAreaRole, "", area, in: d.mac.add(kAXScrollAreaRole, "", area, in: browser)), [kAXFocusedAttribute: true as CFBoolean])
    if pid == M.finder { window.kids.removeAll { $0.role == kAXSplitGroupRole } }
    let screen = d.mac.screen
    madeUp = screen
    madeUp!.bundleId = { _ in nil }
    madeUp!.value = { [unowned self] el, name in asked.append((el, name)); return screen.value(el, name) }
    d.front(pid)
  }
  func forget() { asked = [] }
  func times(_ name: String, of n: M.Node) -> Int { asked.filter { $0.name == name && CFEqual($0.el, n.el) }.count }

  func field(_ value: String, _ more: [String: AnyObject] = [:], at: CGRect? = nil, in up: M.Node? = nil) -> M.Node {
    defer { y += 24 }
    let at = at ?? CGRect(x: window.frame!.minX + 30, y: y, width: 200, height: 18)
    return d.mac.add(kAXTextFieldRole, "", at, in: up ?? column, ([kAXValueAttribute: value as CFString, kAXFocusedAttribute: false as CFBoolean, kAXEnabledAttribute: true as CFBoolean] as [String: AnyObject]).merging(more) { $1 })
  }
  /// A group that says it has the keyboard, as each does, with a picture and the name.
  func file(_ name: String, _ more: [String: AnyObject] = [:]) -> M.Node {
    let at = CGRect(x: window.frame!.minX + 10, y: y, width: 230, height: 20), group = d.mac.add(kAXGroupRole, "", at, in: column, [kAXFocusedAttribute: true as CFBoolean])
    _ = d.mac.add(kAXImageRole, "", CGRect(x: at.minX, y: y, width: 16, height: 16), in: group)
    let url = d.folder.appendingPathComponent(name.contains("\n") || name.count > 200 ? "long.txt" : name)
    if !FileManager.default.fileExists(atPath: url.path) { try! Data("text".utf8).write(to: url) }
    // Finder names a file by its number: file:///.file/id=…
    return field(name, ([filename: name as CFString, kAXURLAttribute: (url as NSURL).fileReferenceURL()! as CFURL] as [String: AnyObject]).merging(more) { $1 }, in: group)
  }
  /// The box of a file that is being renamed: only the program itself holds it.
  func box(_ value: String, _ at: CGRect, _ more: [String: AnyObject] = [:]) -> M.Node {
    let box = field(value, ([kAXFocusedAttribute: true as CFBoolean, kAXIdentifierAttribute: "ShrinkToFit Text Field" as CFString] as [String: AnyObject]).merging(more) { $1 }, at: at, in: app)
    app.more[kAXFocusedUIElementAttribute] = box.el
    return box
  }

  func see() -> [Json] { (try? d.eyes.see(image: false))?["nodes"] as? [Json] ?? [] }
  func at(_ n: M.Node) -> [Json] { see().filter { NSDictionary(dictionary: $0["frame"] as? Json ?? [:]) == NSDictionary(dictionary: rect(n.frame!)) } }
  /// The only thing listed at its place, as "AXRow satu.txt".
  func told(_ n: M.Node) -> String? { let all = at(n); return all.count == 1 ? says(all[0]) : nil }
  func found(_ name: String) -> String? { (((try? d.found(name))?["snap"] as? Json)?["nodes"] as? [Json])?.first.map(says) }
  func judged(_ name: String, _ act: Json) -> Json? { (try? d.click(name, act))?.json["target"] as? Json }
}
private func says(_ n: Json) -> String { "\(n["role"] as? String ?? "") \(n["name"] as? String ?? "")" }

func fileLabelTest() -> Never {
  var out: [String: Bool] = [:]
  world.whole = WholeTree(calls: WholeTreeCalls(started: { _ in 1 }, chromeLike: { _ in false }, isOn: { _, _ in false }, set: { _, _, _ in .success }))
  world.secureInput = { false }
  let folder = FileManager.default.temporaryDirectory.appendingPathComponent("files-\(UUID().uuidString)", isDirectory: true)
  try! FileManager.default.createDirectory(at: folder, withIntermediateDirectories: true)
  labelCases(&out, folder); fieldCases(&out, folder); boxCases(&out, folder); partCases(&out, folder); aroundCases(&out, folder); placeCases(&out, folder)
  do { try FileManager.default.removeItem(at: folder) } catch { log("the folder of the trial stays: \(error)") }
  print(String(decoding: try! JSONSerialization.data(withJSONObject: out, options: .sortedKeys), as: UTF8.self))
  exit(0)
}

private func labelCases(_ out: inout [String: Bool], _ folder: URL) {
  for (who, pid) in [("Finder", M.finder), ("another program", M.letter)] {
    let c = Columns(folder, in: pid), one = c.file("satu.txt"), two = c.file("dua.txt")
    out["1 a file in a column of \(who) is a row with its name, at its place"] = c.told(one) == "AXRow satu.txt" && c.told(two) == "AXRow dua.txt"
    out["1 and found by that name in \(who)"] = c.found("satu.txt") == "AXRow satu.txt" && c.found("dua.txt") == "AXRow dua.txt"
    out["1 the rules get a row in \(who), for a click and for a text"] = [["count": 1], ["verb": "fill", "text": "x"]].allSatisfy { c.judged("satu.txt", $0 as Json)?["role"] as? String == kAXRowRole }
  }
  do {
    let c = Columns(folder), url = URL(fileURLWithPath: "/tmp/a.txt") as CFURL
    let shown = c.field("a", [filename: "a.txt" as CFString]), bare = c.field("b.txt", [kAXURLAttribute: url]), empty = c.field("c.txt", [filename: "" as CFString, kAXURLAttribute: url])
    out["1 the name of the file goes before what is shown, and that is enough without one"] = c.told(shown) == "AXRow a.txt" && c.told(bare) == "AXRow b.txt" && c.told(empty) == "AXRow c.txt"
  }
  do {
    let c = Columns(folder), long = String(repeating: "panjang ", count: 40) + ".txt", spaced = c.file("surat untuk ibu.txt"), much = c.file(long), lines = c.file("dua\nbaris.txt")
    out["2 a name with spaces, a long one and one of two lines are one clean line, cut as others"] = c.told(spaced) == "AXRow surat untuk ibu.txt" && c.told(much) == "AXRow \(clean(long))" && clean(long).count == 200 && c.told(lines) == "AXRow dua baris.txt"
    out["2 and each is found"] = c.found("surat untuk ibu.txt") != nil && c.found("dua baris.txt") == "AXRow dua baris.txt"
  }
  do {
    let c = Columns(folder); _ = c.file("satu.txt"); _ = c.file("jalan.command")
    func opens(_ name: String, _ more: Json = ["count": 2]) -> Json? { c.judged(name, more) == nil ? nil : (try? c.d.click(name, more))?.json["opens"] as? Json }
    out["10 a double click tells the file, as on an icon, and a single one opens nothing"] = opens("satu.txt")?["kind"] as? String == "file" && opens("jalan.command")?["runs"] as? Bool == true && c.judged("satu.txt", ["count": 1])?["role"] as? String == kAXRowRole && opens("satu.txt", ["count": 1]) == nil
    _ = c.field("hilang", [filename: "hilang.txt" as CFString])
    out["10 a file without an address is something nobody can name"] = opens("hilang.txt")?["kind"] as? String == "other"
  }
}

/// What stands around a button beside a list of processes.
private func aroundCases(_ out: inout [String: Bool], _ folder: URL) {
  func around(_ count: Int, of pressed: String? = nil, dialog: Bool = false) -> [String] {
    let c = Columns(folder), mac = c.d.mac, area = CGRect(x: 105, y: 200, width: 410, height: 300), rowAt = { (i: Int) in CGRect(x: 110, y: 200 + CGFloat(i) * 15, width: 400, height: 14) }
    if dialog { c.window.more[kAXSubroleAttribute] = kAXDialogSubrole as CFString }
    c.window.kids.removeAll { $0.role != kAXButtonRole }
    _ = mac.add(kAXStaticTextRole, "", CGRect(x: 110, y: 510, width: 200, height: 18), in: c.window, [kAXValueAttribute: "Quit them all?" as CFString])
    _ = mac.add(kAXButtonRole, "Next", CGRect(x: 320, y: 510, width: 80, height: 20), in: c.window)
    let list = mac.add(kAXTableRole, "", area, in: c.window)
    for i in 0..<count {
      let cell = mac.add("AXCell", "", rowAt(i), in: mac.add(kAXRowRole, "", rowAt(i), in: list))
      _ = mac.add(kAXStaticTextRole, "", rowAt(i).insetBy(dx: 2, dy: 2), in: cell, [kAXValueAttribute: "Process \(i)" as CFString])
    }
    list.more[kAXRowsAttribute] = list.kids.map(\.el) as CFArray
    return c.judged(pressed ?? "Next", [:])?["context"] as? [String] ?? []
  }
  func rows(_ texts: [String]) -> Int { texts.filter { $0.hasPrefix("Process") }.count }
  let long = around(16), own = around(16, of: "Process 3")
  out["11 the rows of a long list are not around a button beside it, the other texts are: \(long)"] = rows(long) == 0 && long.contains("Quit them all?")
  out["11 of the list a row lies in only that one is around it: \(own)"] = rows(own) == 1 && own.contains("Process 3")
  let short = around(4), asked = around(16, dialog: true)
  out["11 a short list is, and so is a long one in a dialog: \(short), \(asked)"] = rows(short) == 4 && rows(asked) > 4
}

/// A text that grows inside of what it scrolls in, as a terminal's does, is still the same one at the same place.
private func placeCases(_ out: inout [String: Bool], _ folder: URL) {
  func spot(_ text: CGRect, area: CGRect = CGRect(x: 105, y: 200, width: 410, height: 300), in role: String = kAXScrollAreaRole) -> String? {
    let c = Columns(folder), mac = c.d.mac
    c.window.kids.removeAll { $0.role != kAXButtonRole }
    _ = mac.add(kAXTextAreaRole, "Log", text, in: mac.add(role, "", area, in: c.window))
    return (try? c.d.click("Log", [:]))?.json["spot"] as? String
  }
  let full = spot(CGRect(x: 105, y: 200, width: 410, height: 300)), grown = spot(CGRect(x: 105, y: -400, width: 410, height: 900)), more = spot(CGRect(x: 105, y: -415, width: 410, height: 915))
  out["12 a text that grew in its scroll area is at the same place"] = full != nil && full == grown && grown == more
  do {
    let c = Columns(folder), log = c.d.mac.add(kAXTextAreaRole, "Log", CGRect(x: 105, y: 200, width: 410, height: 300), in: c.d.mac.add(kAXScrollAreaRole, "", CGRect(x: 105, y: 200, width: 410, height: 300), in: c.window))
    let snap = ((try? c.d.found("Log"))?["snap"] as? Json)?["id"] as? String ?? ""
    func hash() -> String? { (try? c.d.eyes.look(Act(["verb": "click", "snap": snap, "at": ["ref": 0]] as Json)))?.hash }
    let before = hash()
    log.frame = CGRect(x: 105, y: -415, width: 410, height: 915)
    let after = hash()
    log.frame = CGRect(x: 105, y: 350, width: 410, height: 150)
    out["12 so it is found again for a press, and one that moved is not: \(before != nil), \(after != nil)"] = before != nil && before == after && hash() == nil
  }
  let half = spot(CGRect(x: 105, y: 350, width: 410, height: 150)), beside = spot(CGRect(x: 105, y: 200, width: 410, height: 150))
  out["12 two texts in one scroll area are at two places, and so is one of another area"] = half != nil && beside != nil && Set([full, half, beside, spot(CGRect(x: 105, y: 180, width: 410, height: 900), area: CGRect(x: 105, y: 220, width: 410, height: 280))]).count == 4
  let group = spot(CGRect(x: 105, y: 200, width: 410, height: 300), in: kAXGroupRole), larger = spot(CGRect(x: 105, y: 200, width: 410, height: 315), in: kAXGroupRole)
  out["12 outside of a scroll area one of another size is another"] = group != nil && larger != nil && group != larger
}

private func fieldCases(_ out: inout [String: Bool], _ folder: URL) {
  let c = Columns(folder), cell = c.d.mac.add("AXCell", "", CGRect(x: 110, y: 500, width: 400, height: 20), in: c.d.mac.add(kAXRowRole, "", CGRect(x: 110, y: 500, width: 400, height: 20), in: c.d.mac.add(kAXOutlineRole, "", CGRect(x: 105, y: 490, width: 410, height: 60), in: c.window)))
  let url = folder.appendingPathComponent("satu.txt") as CFURL
  let label = c.field("satu.txt", [filename: "satu.txt" as CFString, kAXURLAttribute: url], at: CGRect(x: 120, y: 501, width: 100, height: 18), in: cell)
  _ = c.d.mac.add(kAXStaticTextRole, "", CGRect(x: 240, y: 501, width: 100, height: 18), in: cell, [kAXValueAttribute: "Today" as CFString])
  let line = cell.parent!, names = { c.see().map(says).filter { $0.contains("satu.txt") } }
  out["8 a row of a list that holds such a name is one row, its text once"] = c.told(line) == "AXRow satu.txt Today" && names() == ["AXRow satu.txt Today"]
  out["8 and one hit by the name of the file alone"] = c.found("satu.txt") == "AXRow satu.txt Today"
  label.more[kAXFocusedAttribute] = true as CFBoolean; c.d.mac.app(M.finder).more[kAXFocusedUIElementAttribute] = label.el
  out["3 with the keyboard it is a text field, once"] = c.at(label).map { $0["role"] as? String } == [kAXTextFieldRole]
  c.d.mac.app(M.finder).more[kAXFocusedUIElementAttribute] = nil

  let plain = Columns(folder), typed = ["https://example.com/a", "file:///tmp/a.txt"].map { plain.field($0, [kAXDescriptionAttribute: "Address" as CFString]) }
  let web = plain.field("a", [kAXDescriptionAttribute: "Address" as CFString, kAXURLAttribute: URL(string: "https://example.com/a")! as CFURL])
  out["6 a text field with an address typed into it stays one"] = (typed + [web]).allSatisfy { plain.told($0) == "AXTextField Address" }

  let secret = plain.field("hunter2", [kAXSubroleAttribute: kAXSecureTextFieldSubrole as CFString, kAXURLAttribute: url, filename: "satu.txt" as CFString])
  plain.forget()
  let seen = plain.at(secret)
  out["7 a password field with an address stays one, and its value is not asked for"] = seen.count == 1 && seen[0]["role"] as? String == kAXTextFieldRole && seen[0]["secure"] as? Bool == true && plain.times(kAXRoleAttribute, of: secret) > 0 && plain.times(kAXValueAttribute, of: secret) == 0
}

private func boxCases(_ out: inout [String: Bool], _ folder: URL) {
  let at = CGRect(x: 130, y: 300, width: 200, height: 18)
  func fields(_ c: Columns) -> [String] { c.see().filter { $0["role"] as? String == kAXTextFieldRole }.map(says) }
  do {
    let c = Columns(folder); _ = c.file("dua.txt")
    let box = c.box("satu.txt", at)
    out["4 the box of a rename, which lies in no window, is listed once as a text field"] = c.told(box) == "AXTextField Name" && fields(c) == ["AXTextField Name"]
    out["4 it is found and can be filled"] = c.found("Name") == "AXTextField Name" && c.judged("Name", ["verb": "fill", "text": "tiga.txt"])?["role"] as? String == kAXTextFieldRole
    box.more[kAXDescriptionAttribute] = "New name" as CFString
    let told = c.told(box); box.more[kAXDescriptionAttribute] = nil; box.more[kAXPlaceholderValueAttribute] = "Hint" as CFString
    out["4 a name or hint of its own goes first"] = told == "AXTextField New name" && c.told(box) == "AXTextField Hint"
  }
  do {
    let c = Columns(folder)
    _ = c.box("satu.txt", CGRect(x: 900, y: 750, width: 200, height: 18))
    let away = fields(c)
    let d = Columns(folder), own = d.field("x", [kAXFocusedAttribute: true as CFBoolean, kAXDescriptionAttribute: "Search" as CFString])
    d.app.more[kAXFocusedUIElementAttribute] = own.el
    out["5 not when it lies outside the window, nor twice when the window holds it"] = away.isEmpty && fields(d) == ["AXTextField Search"]
    let e = Columns(folder); _ = e.box("satu.txt", at); e.app.more[kAXFocusedWindowAttribute] = e.d.page.el
    let f = Columns(folder); _ = f.box("hunter2", at, [kAXSubroleAttribute: kAXSecureTextFieldSubrole as CFString])
    let g = Columns(folder), menu = g.box("satu.txt", at); menu.role = kAXMenuItemRole
    out["5 nor a password field, nor anything that is no text field"] = f.see().allSatisfy { $0["secure"] as? Bool != true } && g.at(menu).isEmpty
    e.d.eyes.pin = Pin(pid: M.finder, windowId: 10)
    out["5 nor in a window that does not have the keyboard"] = e.d.eyes.pin != nil && (try? e.d.eyes.see(image: false)) != nil && fields(e).isEmpty
  }
}

private func partCases(_ out: inout [String: Bool], _ folder: URL) {
  let c = Columns(folder), bar = c.d.mac.add(kAXScrollBarRole, "", CGRect(x: 780, y: 130, width: 15, height: 500), in: c.window)
  for i in 0..<4 { _ = c.d.mac.add(kAXButtonRole, "", CGRect(x: 780, y: 130 + CGFloat(i) * 100, width: 15, height: 90), in: bar) }
  let ok = c.d.mac.add(kAXButtonRole, "OK", CGRect(x: 600, y: 600, width: 60, height: 20), in: c.window)
  out["9 the parts of a scroll bar are not listed, another button is"] = c.see().map(says) == ["AXButton OK"] && c.told(ok) == "AXButton OK"

  // Each file costs what it did: the one reading of it, and no question more.
  let many = Columns(folder), files = (0..<20).map { many.file("berkas \($0).txt") }
  many.forget(); _ = many.see()
  out["speed a file is read once, and asked nothing more"] = files.allSatisfy { many.times(kAXRoleAttribute, of: $0) == 1 && many.times(kAXValueAttribute, of: $0) == 0 && many.times(kAXParentAttribute, of: $0) == 0 && many.times(kAXTitleUIElementAttribute, of: $0) == 0 }
}
