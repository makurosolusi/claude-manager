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
  panelRoads(&out, folder); finderRoads(&out, folder); lookRoads(&out, folder); stackRoads(&out); costOfAClick(&out, folder)
  do { try FileManager.default.removeItem(at: folder) } catch { log("the folder of the trial stays: \(error)") }
  print(String(decoding: try! JSONSerialization.data(withJSONObject: out, options: .sortedKeys), as: UTF8.self))
  exit(0)
}
private func same(_ a: Any?, _ b: Any) -> Bool { (a as? NSObject)?.isEqual(b) == true }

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
        do {
          let found = try d.eyes.find(Wish(["named": ["name": name] as Json, "wait": 0, "scroll": false] as Json)) {}
          return try d.eyes.look(Act((["verb": "click", "snap": (found["snap"] as? Json)?["id"] as? String ?? "", "at": ["ref": 0]] as Json).merging(more) { $1 })).json
        } catch { log("\(name): \(error)"); return [:] }
      }
      func key(_ keys: String) -> Json {
        do {
          let seen = try d.eyes.see(image: false)
          return try d.eyes.look(Act(["verb": "key", "snap": (seen["snap"] as? Json)?["id"] ?? seen["id"] ?? "", "keys": keys] as Json)).json
        } catch { log("\(keys): \(error)"); return [:] }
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
