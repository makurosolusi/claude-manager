// Every road to the same risky result: what the helper tells of a step in an Open or Save window, of a paste, move or drop in Finder, of Quick Look
// and of a stack in the Dock. On a made-up Mac: nothing is pressed.
import AppKit

private typealias M = MadeUpZones
private let documents = URL(fileURLWithPath: NSHomeDirectory() + "/Documents", isDirectory: true), agents = URL(fileURLWithPath: NSHomeDirectory() + "/Library/LaunchAgents", isDirectory: true)

func roadsTest() -> Never {
  var out: [String: Bool] = [:]
  world.whole = WholeTree(calls: WholeTreeCalls(started: { _ in 1 }, chromeLike: { _ in false }, isOn: { _, _ in false }, set: { _, _, _ in .success }))
  world.secureInput = { false }
  let folder = FileManager.default.temporaryDirectory.appendingPathComponent("roads-\(UUID().uuidString)", isDirectory: true)
  try! FileManager.default.createDirectory(at: folder, withIntermediateDirectories: true)
  panelRoads(&out, folder); referenceRoads(&out, folder); saveRoads(&out); namelessRoads(&out); lateRoads(&out); finderRoads(&out, folder); lookRoads(&out, folder); stackRoads(&out); listRoads(&out, folder); costOfAClick(&out, folder)
  do { try FileManager.default.removeItem(at: folder) } catch { log("the folder of the trial stays: \(error)") }
  print(String(decoding: try! JSONSerialization.data(withJSONObject: out, options: .sortedKeys), as: UTF8.self))
  exit(0)
}
private func same(_ a: Any?, _ b: Any) -> Bool { (a as? NSObject)?.isEqual(b) == true }
/// The address as an Open window of macOS gives it. Swift's `NSURL.fileReferenceURL()` hands back a plain path.
func reference(_ url: URL) -> NSURL {
  let told = CFURLCreateFileReferenceURL(nil, url as CFURL, nil)!.takeRetainedValue() as NSURL
  precondition(told.isFileReferenceURL() && told.absoluteString!.hasPrefix("file:///.file/id="))
  return told
}
extension PanelDesk {
  func toClick(_ name: String, _ more: Json = [:]) throws -> Act {
    let found = try eyes.find(Wish(["named": ["name": name] as Json, "wait": 0, "scroll": false] as Json)) {}
    return try Act((["verb": "click", "snap": (found["snap"] as? Json)?["id"] as? String ?? "", "at": ["ref": 0]] as Json).merging(more) { $1 })
  }
  /// A key or a text: what goes to whatever has the keyboard.
  func toKey(_ step: Json) throws -> Act {
    let seen = try eyes.see(image: false)
    return try Act((["snap": (seen["snap"] as? Json)?["id"] ?? seen["id"] ?? ""] as Json).merging(step) { $1 })
  }
  func click(_ name: String, _ more: Json = [:]) throws -> Json { try eyes.look(toClick(name, more)).json }
  func keyed(_ step: Json) throws -> Json { try eyes.look(toKey(step)).json }
  func popUp(_ value: String, y: CGFloat, in parent: MadeUpZones.Node) -> MadeUpZones.Node {
    mac.add(kAXPopUpButtonRole, "", CGRect(x: 230, y: y, width: 200, height: 20), in: parent, [kAXValueAttribute: value as CFString])
  }
}

private func panelRoads(_ out: inout [String: Bool], _ there: URL) {
  let secret = there.appendingPathComponent("secret.pdf"), trips = there.appendingPathComponent("Trips", isDirectory: true)
  try! Data("text".utf8).write(to: secret); try! FileManager.default.createDirectory(at: trips, withIntermediateDirectories: true)
  for kind in ["open-panel", "save-panel"] {
    for asSheet in [false, true] {
      let how = "\(kind)\(asSheet ? " as a sheet" : "")", d = PanelDesk(kind, asSheet: asSheet, title: "Give"), app = d.mac.app(M.letter)
      d.button.more[kAXEnabledAttribute] = true as CFBoolean
      world.places.category = { $0 == M.letter ? "public.app-category.productivity" : nil }
      world.places.onDisk = PlaceCalls.macOS.onDisk
      let list = d.mac.add(kAXOutlineRole, "", CGRect(x: 220, y: 200, width: 400, height: 200), in: d.panel)
      func row(_ name: String, _ url: URL, _ y: CGFloat) -> M.Node {
        let line = d.mac.add(kAXRowRole, "", CGRect(x: 220, y: y, width: 400, height: 20), in: list)
        _ = d.mac.add(kAXStaticTextRole, name, CGRect(x: 222, y: y + 1, width: 200, height: 18), in: line, [kAXURLAttribute: url as CFURL])
        return line
      }
      let file = row("secret.pdf", secret, 210), folder = row("Trips", trips, 240)
      list.more[kAXSelectedRowsAttribute] = [file.el] as CFArray
      func look(_ name: String, _ more: Json = [:]) -> Json {
        do { return try d.click(name, more) } catch { log("\(name): \(error)"); return [:] }
      }
      func key(_ keys: String) -> Json {
        do { return try d.keyed(["verb": "key", "keys": keys]) } catch { log("\(keys): \(error)"); return [:] }
      }
      let panel: Json = ["kind": kind == "open-panel" ? "open" : "save", "button": "Give"]
      let once = look("secret.pdf"), twice = look("secret.pdf", ["count": 2]), into = look("Trips", ["count": 2]), own = look("Give"), cancel = look("Cancel")
      out["1 a click on a file says the window, its button, the program and the file, \(how)"] = same(once["panel"], panel) && same(once["paths"], [secret.path]) && once["opens"] == nil && once["category"] as? String == "public.app-category.productivity"
      out["1 a double click says whether it is a folder, \(how)"] = same(twice["opens"], ["kind": "file"]) && same(into["opens"], ["kind": "folder"]) && same(into["paths"], [trips.path])
      out["1 its own button is told, with what is chosen, and Cancel is not it, \(how)"] = same(own["panel"], panel.merging(["own": true]) { $1 }) && same(own["paths"], [secret.path]) && same(cancel["panel"], panel) && cancel["paths"] == nil
      app.more[kAXFocusedUIElementAttribute] = list.el
      let enter = key("enter"), down = key("cmd+down"), up = key("up")
      out["1 Enter and cmd+down say what is chosen, an arrow does not, \(how)"] = same(enter["panel"], panel) && same(enter["paths"], [secret.path]) && same(down["opens"], ["kind": "file"]) && same(up["panel"], panel) && up["paths"] == nil
      let first = enter["hash"] as? String
      list.more[kAXSelectedRowsAttribute] = [folder.el] as CFArray
      let other = key("enter")
      out["9 another chosen file or folder is another one in the hash, \(how)"] = first != nil && other["hash"] as? String != nil && other["hash"] as? String != first && same(other["paths"], [trips.path])
      let sheet = d.mac.add(kAXSheetRole, "", CGRect(x: 300, y: 250, width: 300, height: 100), in: d.panel), field = d.mac.add(kAXTextFieldRole, "Go to", CGRect(x: 310, y: 260, width: 200, height: 20), in: sheet)
      d.raise(sheet, 21); app.more[kAXFocusedUIElementAttribute] = field.el
      out["1 its folder sheet counts as the window it hangs on, \(how)"] = same(key("enter")["panel"], panel)
    }
  }
  let plain = PanelDesk("open-panel"); plain.panel.more[kAXIdentifierAttribute] = nil
  let seen = try? plain.eyes.see(image: false), id = (seen?["snap"] as? Json)?["id"] ?? seen?["id"] ?? ""
  let json = try? plain.eyes.look(Act(["verb": "key", "snap": id, "keys": "esc"] as Json)).json
  out["10 another window is none"] = json != nil && json?["panel"] == nil && json?["paths"] == nil && json?["category"] == nil
}

/// Files that are told by a reference: the rules get the path they lie at, and none for one that is gone.
private func referenceRoads(_ out: inout [String: Bool], _ folder: URL) {
  for onPart in [false, true] {
    // Another one each time: macOS remembers which file a path was.
    let hidden = folder.appendingPathComponent(onPart ? ".hidden" : ".other", isDirectory: true), file = hidden.appendingPathComponent("a.plist")
    try! FileManager.default.createDirectory(at: hidden, withIntermediateDirectories: true); try! Data("text".utf8).write(to: file)
    let at = String(cString: realpath(file.path, nil)), d = PanelDesk("open-panel", title: "Give"), app = d.mac.app(M.letter), told = reference(file), how = onPart ? "a part of the row" : "the row"
    world.places.onDisk = PlaceCalls.macOS.onDisk
    d.button.more[kAXEnabledAttribute] = true as CFBoolean
    let list = d.mac.add(kAXOutlineRole, "", CGRect(x: 220, y: 200, width: 400, height: 200), in: d.panel), row = d.mac.add(kAXRowRole, "", CGRect(x: 220, y: 210, width: 400, height: 20), in: list)
    let text = d.mac.add(kAXStaticTextRole, "a.plist", CGRect(x: 222, y: 211, width: 200, height: 18), in: row)
    (onPart ? text : row).more[kAXURLAttribute] = told
    list.more[kAXSelectedRowsAttribute] = [row.el] as CFArray
    app.more[kAXFocusedUIElementAttribute] = list.el
    let steps: [() throws -> Json] = [{ try d.click("a.plist") }, { try d.click("a.plist", ["count": 2]) }, { try d.click("Give") }, { try d.keyed(["verb": "key", "keys": "enter"]) }]
    out["R a file told by a reference is told by its real path, on \(how)"] = steps.allSatisfy { same(try? $0()["paths"], [at]) }
    try! FileManager.default.removeItem(at: hidden)
    out["R one that is gone has no address, on \(how)"] = realURL(told) == nil && steps.allSatisfy {
      do { let json = try $0(); return json["paths"] == nil && !"\(json)".contains("file-reference") && !"\(json)".contains("/.file") } catch { log("a file that is gone: \(error)"); return false }
    }
  }
}

/// The folder a Save window saves into, by the values of its pop-ups.
private func saveRoads(_ out: inout [String: Bool]) {
  func folders(_ step: () throws -> Json) -> Any? {
    do { return (try step()["panel"] as? Json)?["folders"] ?? "none" } catch { log("a Save window: \(error)"); return nil }
  }
  func rows(_ d: PanelDesk) { _ = d.mac.add(kAXStaticTextRole, "old.txt", CGRect(x: 222, y: 211, width: 200, height: 18), in: d.panel, [kAXURLAttribute: documents.appendingPathComponent("old.txt") as CFURL]) }
  for asSheet in [false, true] {
    let how = asSheet ? "as a sheet" : "alone", d = PanelDesk("save-panel", asSheet: asSheet, title: "Give")
    rows(d)
    // A file, Cancel, a name, an arrow.
    let steps: [() throws -> Act] = [{ try d.toClick("old.txt") }, { try d.toClick("Cancel") }, { try d.toKey(["verb": "type", "text": "Report"]) }, { try d.toKey(["verb": "key", "keys": "up"]) }]
    let ends: [() throws -> Json] = [{ try d.click("Give") }, { try d.keyed(["verb": "key", "keys": "enter"]) }, { try d.keyed(["verb": "type", "text": "Report\n"]) }]
    /// How much the look right before a step reads.
    func reads(_ step: () throws -> Act) -> Int {
      guard let act = try? step() else { return -1 }
      let was = madeUp!, calls = world.places; defer { madeUp = was; world.places = calls }
      var n = 0
      madeUp!.value = { n += 1; return was.value($0, $1) }
      world.places.value = { n += 1; return calls.value($0, $1) }
      return (try? d.eyes.look(act)) == nil ? -1 : n
    }
    out["S without a pop-up no folder is told and nothing fails, \(how)"] = ends.allSatisfy { same(folders($0), "none") }
    let group = d.mac.add(kAXGroupRole, "", CGRect(x: 220, y: 230, width: 300, height: 60), in: d.panel)
    let place = d.popUp("LaunchAgents", y: 235, in: group)
    _ = d.popUp("Plain Text", y: 260, in: group)
    out["S its button, Enter and a text with Enter say the folder, \(how)"] = ends.allSatisfy { same(folders($0), ["LaunchAgents", "Plain Text"]) }
    out["S a file, Cancel, a name and an arrow say none, \(how)"] = steps.allSatisfy { step in same(folders { try d.eyes.look(step()).json }, "none") }
    /// Whether the step says that not all was read.
    func cuts(_ step: () throws -> Json) -> Any? {
      do { return (try step()["panel"] as? Json).map { $0["foldersCut"] ?? "none" } } catch { log("a long Save window: \(error)"); return nil }
    }
    out["S a window that was read whole says so by nothing, \(how)"] = ends.allSatisfy { same(cuts($0), "none") }
    // More parts than are read, and the folder comes after them.
    let many = d.mac.add(kAXGroupRole, "", CGRect(x: 220, y: 400, width: 300, height: 60), in: d.panel)
    for _ in 0..<1_000 { _ = d.mac.add(kAXGroupRole, "", CGRect(x: 220, y: 400, width: 10, height: 10), in: many) }
    d.panel.kids.removeAll { $0 === many }; d.panel.kids.insert(many, at: 0)
    out["S one that was not says so, and no folder, \(how)"] = ends.allSatisfy { same(cuts($0), true) && same(folders($0), "none") }
    out["S but not for a step that saves nothing, \(how)"] = steps.allSatisfy { step in same(cuts { try d.eyes.look(step()).json }, "none") }
    d.panel.kids.removeAll { $0 === many }
    let give = try? d.toClick("Give"), hash = { give.flatMap { try? d.eyes.look($0).hash } }, first = hash(), again = hash()
    place.more[kAXValueAttribute] = "Documents" as CFString
    let other = hash()
    out["S another folder is another step in the hash, \(how)"] = first != nil && other != nil && first == again && first != other
    // An Open window has no folder to tell, so whatever is read for it shows as a difference.
    let inSave = steps.map(reads), end = reads { try d.toClick("Give") }
    d.panel.more[kAXIdentifierAttribute] = "open-panel" as CFString
    let inOpen = steps.map(reads), openEnd = reads { try d.toClick("Give") }
    log("reads in a Save window \(how): \(inSave), its button \(end); in an Open window \(inOpen), its button \(openEnd)")
    out["C a step that saves nothing reads nothing more for the folder, \(how)"] = !inSave.contains(-1) && inSave == inOpen
    out["S only the end of it does, \(how)"] = openEnd > 0 && end > openEnd
  }
  let d = PanelDesk("open-panel", title: "Give"); d.button.more[kAXEnabledAttribute] = true as CFBoolean
  _ = d.popUp("LaunchAgents", y: 235, in: d.panel)
  out["S an Open window says no folder"] = same(folders { try d.click("Give") }, "none")
}

/// A window that does not tell its own button, or not what it is called: any button may be it, so what is chosen comes along.
private func namelessRoads(_ out: inout [String: Bool]) {
  let hidden = agents.appendingPathComponent("a.plist"), old = documents.appendingPathComponent("old.txt")
  for kind in ["open-panel", "save-panel"] {
    let d = PanelDesk(kind, title: "Give"), isSave = kind == "save-panel", folders: Any = isSave ? ["LaunchAgents"] : "none"
    d.button.more[kAXEnabledAttribute] = true as CFBoolean
    _ = d.mac.add(kAXButtonRole, "New Folder", CGRect(x: 230, y: 505, width: 100, height: 20), in: d.panel, [kAXEnabledAttribute: true as CFBoolean])
    let place = d.popUp("LaunchAgents", y: 235, in: d.panel), list = d.mac.add(kAXOutlineRole, "", CGRect(x: 220, y: 270, width: 400, height: 150), in: d.panel)
    place.more[kAXTitleAttribute] = "Where" as CFString
    func row(_ url: URL, _ y: CGFloat) -> M.Node {
      let line = d.mac.add(kAXRowRole, "", CGRect(x: 220, y: y, width: 400, height: 20), in: list)
      _ = d.mac.add(kAXStaticTextRole, url.lastPathComponent, CGRect(x: 222, y: y + 1, width: 200, height: 18), in: line, [kAXURLAttribute: url as CFURL])
      return line
    }
    _ = row(old, 280); list.more[kAXSelectedRowsAttribute] = [row(hidden, 310).el] as CFArray
    /// Whether a click says this folder, these paths and that it is the window's own button; and what it asked for: the chosen rows, the pop-ups.
    func says(_ name: String, _ folders: Any, _ paths: [String], own: Bool = false, opens: Bool = false, more: Json = [:]) -> Bool {
      let calls = world.places; defer { world.places = calls }
      do {
        let act = try d.toClick(name, more)
        var asked = false
        world.places.value = { if $1 == kAXSelectedRowsAttribute || $1 == kAXValueAttribute && CFEqual($0, place.el) { asked = true }; return calls.value($0, $1) }
        let json = try d.eyes.look(act).json, panel = json["panel"] as? Json
        log("\(name), \(kind): \(panel ?? [:]), \((json["paths"] as? [String])?.count ?? 0) paths")
        return panel != nil && same(panel?["folders"] ?? "none", folders) && same(json["paths"] ?? [String](), paths) && (panel?["own"] != nil) == own && (json["opens"] != nil) == opens && asked == (own || opens)
      } catch { log("\(name), \(kind): \(error)"); return false }
    }
    /// What is no button, or not pressed as one, stays as it is.
    func others() -> Bool { says("old.txt", "none", [old.path]) && says("Where", "none", []) && says("New Folder", "none", [], more: ["button": "right"]) }
    out["B beside a known button another one says nothing, \(kind)"] = says("New Folder", "none", []) && says("Give", folders, [hidden.path], own: true, opens: true) && others()
    let identifier = d.button.more.removeValue(forKey: kAXIdentifierAttribute)
    out["B without a known button each one says what is chosen, \(kind)"] = says("Give", folders, [hidden.path], opens: true) && says("New Folder", folders, [hidden.path], opens: true)
    out["B but no row, pop-up or right click does, \(kind)"] = others()
    d.button.more[kAXIdentifierAttribute] = identifier; d.button.more[kAXTitleAttribute] = nil
    out["B the same beside one without a name, \(kind)"] = says("New Folder", folders, [hidden.path], opens: true) && others()
    if isSave {
      d.button.more[kAXIdentifierAttribute] = nil; place.more[kAXValueAttribute] = "Documents" as CFString
      out["B the folder is the one of now"] = says("New Folder", ["Documents"], [hidden.path], opens: true)
    }
  }
}

/// A program that answers late in an Open or Save window: no answer, never a window without its button or its folder.
private func lateRoads(_ out: inout [String: Bool]) {
  for kind in ["open-panel", "save-panel"] {
    let d = PanelDesk(kind, title: "Give"), place = d.popUp("LaunchAgents", y: 235, in: d.panel), calls = world.places
    d.button.more[kAXEnabledAttribute] = true as CFBoolean
    /// Whether the step ends in "no answer" while this one attribute comes late.
    func isLate(_ el: AXUIElement, _ name: String, _ step: () throws -> Json) -> Bool {
      world.places.value = { if CFEqual($0, el), $1 == name { Late.note(.cannotComplete); return nil }; return calls.value($0, $1) }
      defer { world.places = calls }
      do { let json = try step(); log("late \(name), \(kind): \(json["panel"] ?? "no window")"); return false } catch { return (error as? Refused)?.message == noAnswer.message }
    }
    let give = { try d.click("Give") }, cancel = { try d.click("Cancel") }, enter = { try d.keyed(["verb": "key", "keys": "enter"]) }
    out["N a button that answers late is no window without its button, \(kind)"] = [kAXRoleAttribute, kAXIdentifierAttribute, kAXTitleAttribute].allSatisfy { isLate(d.button.el, $0, give) && isLate(d.button.el, $0, cancel) }
    let file: () throws -> Json = { try d.keyed(["verb": "file", "path": "/tmp/a.txt"]) }
    out["N nor for a file that is given whole, \(kind)"] = isLate(d.button.el, kAXTitleAttribute, file)
    if kind == "save-panel" { out["N nor a folder that is not told"] = isLate(place.el, kAXValueAttribute, give) && isLate(place.el, kAXValueAttribute, enter) }
    out["N once it answers all is told, \(kind)"] = same((try? give()["panel"] as? Json)?["own"], true) && (try? file()["panel"]) != nil
  }
}

private func finderRoads(_ out: inout [String: Bool], _ folder: URL) {
  let d = Desk(folder); defer { d.board.releaseGlobally() }
  _ = d.file("note.txt"); _ = d.add("LaunchAgents", agents); _ = d.add("Places", nil)
  d.mac.app(M.finder).more[kAXFocusedUIElementAttribute] = d.list.el
  func paths(_ look: Look?) -> [String]? { look.map { $0.json["paths"] as? [String] ?? [] } }
  func drop(on name: String) -> [String]? {
    do {
      let found = try d.eyes.find(Wish(["named": ["name": "note.txt"] as Json, "to": ["name": name] as Json, "wait": 0, "scroll": false] as Json)) {}
      return paths(try d.eyes.look(Act(["verb": "drag", "snap": (found["snap"] as? Json)?["id"] as? String ?? "", "at": ["ref": 0], "to": ["ref": 1]] as Json)))
    } catch { log("drop on \(name): \(error)"); return nil }
  }
  let menu = d.mac.add(kAXMenuRole, "", CGRect(x: 600, y: 610, width: 150, height: 60), in: d.window)
  for (i, name) in ["Paste Item", "Move Item Here", "Get Info"].enumerated() { _ = d.mac.add(kAXMenuItemRole, name, CGRect(x: 600, y: 610 + CGFloat(i) * 20, width: 150, height: 18), in: menu) }
  out["4 without a document the window tells no path"] = paths(try? d.key("cmd+v")) == [] && paths(try? d.click("Move Item Here", [:])) == []
  for (place, url) in [("Documents", documents), ("LaunchAgents", agents)] {
    d.window.more[kAXDocumentAttribute] = url.absoluteString as CFString
    out["4 a paste and a move say the folder of the window, \(place)"] = [try? d.key("cmd+v"), try? d.key("cmd+alt+v"), try? d.click("Paste Item", [:]), try? d.click("Move Item Here", [:])].allSatisfy { paths($0) == [url.path] }
  }
  let hidden = folder.appendingPathComponent(".place", isDirectory: true)
  try! FileManager.default.createDirectory(at: hidden, withIntermediateDirectories: true)
  let at = String(cString: realpath(hidden.path, nil))
  d.window.more[kAXDocumentAttribute] = reference(hidden).absoluteString! as CFString
  out["R a window of a folder told by a reference says its real path"] = paths(try? d.key("cmd+v")) == [at]
  try! FileManager.default.removeItem(at: hidden)
  out["R and none once that folder is gone"] = paths(try? d.key("cmd+v")) == []
  out["4 another key or item says none"] = paths(try? d.key("cmd+c")) == [] && paths(try? d.click("Get Info", [:])) == []
  d.window.more[kAXDocumentAttribute] = documents.absoluteString as CFString
  out["4 a drop on a folder says that folder, not the window's"] = drop(on: "LaunchAgents") == [agents.path]
  out["4 a drop on a thing without an address says no path, so its name decides"] = drop(on: "Places") == []
  d.front(M.letter)
  out["11 a paste in another program says no folder"] = paths(try? d.key("cmd+v")) == []
}

private func lookRoads(_ out: inout [String: Bool], _ folder: URL) {
  let d = Desk(folder); defer { d.board.releaseGlobally() }
  let script = d.file("run.command"), note = d.file("note.txt"), app = d.mac.app(M.finder)
  let look = d.mac.add(kAXWindowRole, "run", CGRect(x: 200, y: 150, width: 400, height: 400), in: app)
  _ = d.mac.add(kAXButtonRole, "Open with Terminal", CGRect(x: 400, y: 160, width: 150, height: 20), in: look)
  _ = d.mac.add(kAXButtonRole, "Share", CGRect(x: 300, y: 160, width: 80, height: 20), in: look)
  d.mac.windows.insert(d.mac.window(11, M.finder, "run", look.frame!), at: 0)
  app.more.merge([kAXFocusedWindowAttribute: look.el, kAXMainWindowAttribute: d.window.el, kAXWindowsAttribute: [look.el, d.window.el] as CFArray]) { $1 }
  func opens(_ row: M.Node, _ name: String = "Open with Terminal") -> Any? { d.select([row]); return (try? d.click(name, [:]))?.json["opens"] }
  out["6 the button of Quick Look says what it opens"] = same(opens(script), ["kind": "file", "app": "run.command", "runs": true]) && same(opens(note), ["kind": "file"])
  d.select([script])
  let share = try? d.click("Share", [:])
  out["6 another button there opens nothing"] = share != nil && share?.json["opens"] == nil
  d.select([])
  out["6 with nothing told as chosen nobody can name it"] = same((try? d.click("Open with Terminal", [:]))?.json["opens"], ["kind": "other", "runs": true])
}

private func stackRoads(_ out: inout [String: Bool]) {
  let mac = MadeUpZones(), eyes = Eyes(Camera())
  var calls = mac.calls
  calls.onDisk = PlaceCalls.macOS.onDisk; madeUp = mac.screen; world.places = calls
  let page = mac.add(kAXWindowRole, "Letter", CGRect(x: 100, y: 100, width: 700, height: 500), in: mac.app(M.letter))
  mac.app(M.letter).more = [kAXFocusedWindowAttribute: page.el, kAXWindowsAttribute: [page.el] as CFArray]
  mac.windows = [mac.window(10, M.letter, "Letter", page.frame!)]
  let dock = mac.add(kAXListRole, "", CGRect(x: 100, y: 620, width: 800, height: 280), in: mac.app(M.dock))
  for (i, name) in ["run.command", "note.txt"].enumerated() {
    _ = mac.add(kAXButtonRole, name, CGRect(x: 110 + CGFloat(i) * 80, y: 830, width: 60, height: 60), in: dock, [kAXURLAttribute: documents.appendingPathComponent(name) as CFURL])
  }
  func opens(_ name: String) -> Any? {
    do {
      eyes.pin = nil; eyes.on = On(zone: .dock, pid: M.dock, windowId: 0)
      let found = try eyes.find(Wish(["named": ["name": name] as Json, "wait": 0, "scroll": false] as Json)) {}
      return try eyes.look(Act(["verb": "click", "snap": (found["snap"] as? Json)?["id"] as? String ?? "", "at": ["ref": 0]] as Json)).json["opens"]
    } catch { log("\(name) in the stack: \(error)"); return nil }
  }
  out["6 a thing in an open stack of the Dock says what it opens"] = same(opens("run.command"), ["kind": "file", "app": "run.command", "runs": true]) && same(opens("note.txt"), ["kind": "file"])
}

/// The same stack shown as a list: a menu under its icon, as the one of a right click is.
private func listRoads(_ out: inout [String: Bool], _ folder: URL) {
  let mac = MadeUpZones(), eyes = Eyes(Camera()), there = folder.appendingPathComponent("List", isDirectory: true), papers = there.appendingPathComponent("Papers", isDirectory: true)
  try! FileManager.default.createDirectory(at: papers, withIntermediateDirectories: true)
  for (name, mode) in [("run.command", 0o644), ("tool", 0o755), ("note.txt", 0o644)] { FileManager.default.createFile(atPath: there.appendingPathComponent(name).path, contents: Data("x".utf8), attributes: [.posixPermissions: mode]) }
  var calls = mac.calls
  calls.onDisk = PlaceCalls.macOS.onDisk; madeUp = mac.screen; world.places = calls
  let page = mac.add(kAXWindowRole, "Letter", CGRect(x: 100, y: 100, width: 300, height: 300), in: mac.app(M.letter))
  mac.app(M.letter).more = [kAXFocusedWindowAttribute: page.el, kAXWindowsAttribute: [page.el] as CFArray]
  mac.windows = [mac.window(10, M.letter, "Letter", page.frame!)]
  let dock = mac.add(kAXListRole, "", CGRect(x: 100, y: 820, width: 800, height: 80), in: mac.app(M.dock)), bare = mac.windows
  func icon(_ name: String, _ x: CGFloat, _ url: URL) -> M.Node {
    mac.add(dockItemRole, name, CGRect(x: x, y: 830, width: 60, height: 60), in: dock, [kAXSubroleAttribute: "AXFolderDockItem" as CFString, kAXURLAttribute: url as CFURL])
  }
  let stack = icon("Stack", 500, there), own = icon("Own files", 600, documents)
  func step(_ name: String, _ more: Json = [:], goes: Bool = false) throws -> Json {
    eyes.pin = nil; eyes.on = On(zone: .dock, pid: M.dock, windowId: 0)
    let found = try eyes.find(Wish(["named": ["name": name] as Json, "wait": 0, "scroll": false] as Json)) {}
    let act = try Act((["verb": "click", "snap": (found["snap"] as? Json)?["id"] as? String ?? "", "at": ["ref": 0]] as Json).merging(more) { $1 }), json = try eyes.look(act).json
    if goes { try eyes.still(act, dragging: false) }
    return json
  }
  /// What each item says it opens, in a menu that comes up under this icon; "nothing" when it says nothing.
  func menu(_ up: M.Node, _ items: [(name: String, more: [String: AnyObject])]) -> [String: Any] {
    let at = CGRect(x: 500, y: 500, width: 200, height: CGFloat(items.count) * 20), menu = mac.add(kAXMenuRole, "", at, in: up)
    let kids = items.enumerated().map { i, it in mac.add(kAXMenuItemRole, it.name, CGRect(x: 500, y: 500 + CGFloat(i) * 20, width: 200, height: 20), in: menu, it.more) }
    for (item, kid) in zip(items, kids) where item.name == "Papers" { _ = mac.add(kAXMenuRole, "", in: kid) }
    mac.windows.insert(mac.window(90, M.dock, "", at, layer: Int(CGWindowLevelForKey(.popUpMenuWindow))), at: 0)
    defer { mac.windows = bare; up.kids = []; menu.frame = nil; kids.forEach { $0.frame = nil } }
    return Dictionary(uniqueKeysWithValues: items.map { item in
      do { return (item.name, try step(item.name)["opens"] ?? "nothing") } catch { log("\(item.name) in the list: \(error)"); return (item.name, "failed") }
    })
  }
  func plain(_ names: [String]) -> [(name: String, more: [String: AnyObject])] { names.map { ($0, [:]) } }
  func runs(_ name: String) -> Json { ["kind": "file", "app": name, "runs": true] }
  let names = ["run.command", "tool", "note.txt", "Papers"]
  out["L a thing in a list says what it opens by the folder of its icon and its name"] = [stack, own].allSatisfy { same(menu($0, plain(names)), ["run.command": runs("run.command"), "tool": runs("tool"), "note.txt": ["kind": "file"], "Papers": ["kind": "folder"]] as Json) }
  let named: [(name: String, more: [String: AnyObject])] = [("Start", "run.command"), ("Helper", "tool"), ("Letter to Ann", "note.txt")].map { ($0.0, [kAXURLAttribute: there.appendingPathComponent($0.1) as CFURL]) }
  out["L with an address of its own that one counts"] = same(menu(own, named + [("My papers", [kAXURLAttribute: papers as CFURL])]), ["Start": runs("run.command"), "Helper": runs("tool"), "Letter to Ann": ["kind": "file"], "My papers": ["kind": "folder"]] as Json)
  let its = plain(["Remove from Dock", "Options"]), none: Json = ["Remove from Dock": "nothing", "Options": "nothing"]
  /// The menu of a right click on `at` that went out, as it is on `up`.
  func right(_ at: String, on up: M.Node, _ more: Json = ["button": "right"], then: () -> Void = {}) -> [String: Any] {
    do { _ = try step(at, more, goes: true) } catch { log("a right click on \(at): \(error)") }
    then()
    return menu(up, its)
  }
  out["L the menu of our right click says nothing"] = same(right("Own files", on: own), none) && same(right("Own files", on: own, ["hold": ["ctrl"]]), none)
  func isTold(_ all: [String: Any]) -> Bool { same(all["Options"], runs("Options")) }
  out["L a list after another click, on another icon or after a stop is told again"] = isTold(right("Own files", on: own) { _ = try? step("Own files", goes: true) }) && isTold(right("Stack", on: own))
    && [eyes.forget, eyes.forgetFront].allSatisfy { isTold(right("Own files", on: own, then: $0)) }
}

/// An ordinary click must not pay for the rules of the others.
private func costOfAClick(_ out: inout [String: Bool], _ folder: URL) {
  let d = Desk(folder); defer { d.board.releaseGlobally() }
  d.front(M.letter)
  for i in 0..<40 { _ = d.mac.add(kAXGroupRole, "", CGRect(x: 860, y: 230 + CGFloat(i), width: 20, height: 1), in: d.page) }
  var asked = 0, lists = 0
  let calls = world.places
  world.places.value = { if [kAXSelectedRowsAttribute, kAXSelectedChildrenAttribute, kAXDocumentAttribute].contains($1) { lists += 1 }; asked += 1; return calls.value($0, $1) }
  _ = FilePanel(around: d.page.el, world.places)
  let extra = asked
  asked = 0; lists = 0
  let look = try? d.click("Bold", [:]), whole = asked
  var ms: [Double] = []
  for _ in 0..<50 { let t = nowNs(); _ = FilePanel(around: d.page.el, world.places); ms.append(Double(nowNs() - t) / 1e6) }
  log("an ordinary click: \(extra) of \(whole) reads and \(ms.sorted()[25]) ms look for an Open or Save window")
  // The window, its children and nothing below them.
  out["C an ordinary click asks the window and its children only, and no list"] = look != nil && look?.json["panel"] == nil && lists == 0 && extra <= d.page.kids.count + 3
}
