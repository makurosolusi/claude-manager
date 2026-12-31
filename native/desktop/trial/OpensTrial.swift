// What a step opens in Finder or pastes, and password managers, on a made-up screen. The files are real and lie in a folder of the trial; the
// clipboard is a private one, the owner's is never asked.
import AppKit

private typealias M = MadeUpZones
private let vaultId = "com.1password.anything"

/// A window of Finder with a sidebar and a list, one of a text program, and one of a password manager behind them.
final class Desk {
  let mac = MadeUpZones(), eyes = Eyes(Camera()), folder: URL, board = NSPasteboard(name: NSPasteboard.Name("claude-manager-trial-\(UUID().uuidString)"))
  let window: MadeUpZones.Node, list: MadeUpZones.Node, side: MadeUpZones.Node, page: MadeUpZones.Node, vault: MadeUpZones.Node
  private(set) var asked = 0
  private var row: CGFloat = 160
  static let vaultFrame = CGRect(x: 850, y: 500, width: 300, height: 300)

  init(_ folder: URL) {
    self.folder = folder
    window = mac.add(kAXWindowRole, "Papers", CGRect(x: 100, y: 100, width: 700, height: 600), in: mac.app(M.finder))
    let split = mac.add(kAXSplitGroupRole, "", CGRect(x: 100, y: 130, width: 700, height: 560), in: window)
    side = mac.add(kAXOutlineRole, "", CGRect(x: 100, y: 130, width: 150, height: 550), in: mac.add(kAXScrollAreaRole, "", CGRect(x: 100, y: 130, width: 150, height: 555), in: split))
    list = mac.add(kAXOutlineRole, "", CGRect(x: 260, y: 130, width: 500, height: 550), in: mac.add(kAXScrollAreaRole, "", CGRect(x: 260, y: 130, width: 500, height: 555), in: split))
    page = mac.add(kAXWindowRole, "1Password notes", CGRect(x: 850, y: 100, width: 300, height: 300), in: mac.app(M.letter))
    vault = mac.add(kAXWindowRole, "Logins of mine", Self.vaultFrame, in: mac.app(M.other))
    _ = mac.add(kAXButtonRole, "Reveal", CGRect(x: 900, y: 600, width: 80, height: 30), in: vault)
    _ = mac.add(kAXButtonRole, "Bold", CGRect(x: 900, y: 200, width: 80, height: 30), in: page)
    for (pid, w) in [(M.finder, window), (M.letter, page), (M.other, vault)] { mac.app(pid).more[kAXFocusedWindowAttribute] = w.el; mac.app(pid).more[kAXWindowsAttribute] = [w.el] as CFArray }
    mac.windows = [mac.window(10, M.finder, "Papers", window.frame!), mac.window(20, M.letter, "1Password notes", page.frame!), mac.window(30, M.other, "Logins of mine", vault.frame!)]
    // Its row has no address, as that of a place in the sidebar.
    side.more[kAXSelectedRowsAttribute] = [mac.add(kAXRowRole, "Recents", CGRect(x: 100, y: 140, width: 150, height: 20), in: side).el] as CFArray
    list.more[kAXSelectedRowsAttribute] = [] as CFArray
    var screen = mac.screen, calls = mac.calls
    screen.bundleId = { $0 == M.other ? vaultId : nil }
    calls.onDisk = { [unowned self] in asked += 1; return PlaceCalls.macOS.onDisk($0) }
    calls.category = { $0 == M.letter ? "public.app-category.social-networking" : nil }
    calls.clipboard = { [board] in board.types ?? [] }
    madeUp = screen; world.places = calls
    front(M.finder)
  }
  func front(_ pid: pid_t) { mac.front = pid; eyes.pin = nil; eyes.on = nil }

  /// A row as Finder draws it: the address is told by what lies in its cell.
  @discardableResult
  func add(_ name: String, _ url: URL?) -> MadeUpZones.Node {
    defer { row += 24 }
    let at = CGRect(x: 260, y: row, width: 480, height: 20), line = mac.add(kAXRowRole, "", at, in: list), cell = mac.add("AXCell", "", at.insetBy(dx: 1, dy: 1), in: line)
    _ = mac.add(kAXStaticTextRole, name, at.insetBy(dx: 2, dy: 2), in: cell, url.map { [kAXURLAttribute: $0 as CFURL] } ?? [:])
    return line
  }
  /// A real file in the folder of the trial.
  @discardableResult
  func file(_ name: String, mode: Int = 0o644) -> MadeUpZones.Node {
    let url = folder.appendingPathComponent(name)
    try! Data("text".utf8).write(to: url)
    try! FileManager.default.setAttributes([.posixPermissions: mode], ofItemAtPath: url.path)
    return add(name, url)
  }
  func select(_ rows: [MadeUpZones.Node]) { list.more[kAXSelectedRowsAttribute] = rows.map(\.el) as CFArray }

  func found(_ name: String) throws -> Json { try eyes.find(Wish(["named": ["name": name] as Json, "wait": 0, "scroll": false] as Json)) {} }
  func snap(_ v: Json) -> String { (v["snap"] as? Json ?? v)["id"] as? String ?? "" }
  func click(_ name: String, _ more: Json = ["count": 2]) throws -> Look { try eyes.look(Act((["verb": "click", "snap": snap(found(name)), "at": ["ref": 0]] as Json).merging(more) { $1 })) }
  func act(_ keys: String) throws -> Act { try Act(["verb": "key", "snap": snap(eyes.see(image: false)), "keys": keys] as Json) }
  func key(_ keys: String) throws -> Look { try eyes.look(act(keys)) }
  func choose(_ path: [String]) throws -> Look { try eyes.look(Act(["verb": "choose", "snap": snap(eyes.see(image: false)), "path": path] as Json)) }
}
private func same(_ look: Look?, _ want: Json?) -> Bool {
  guard let look else { return false }
  return (look.json["opens"] as? Json).map { NSDictionary(dictionary: $0) } == want.map { NSDictionary(dictionary: $0) }
}
private func runs(_ name: String) -> Json { ["kind": "file", "app": name, "runs": true] }

func opensTest() -> Never {
  var out: [String: Bool] = [:]
  world.whole = WholeTree(calls: WholeTreeCalls(started: { _ in 1 }, chromeLike: { _ in false }, isOn: { _, _ in false }, set: { _, _, _ in .success }))
  world.secureInput = { false }
  let folder = FileManager.default.temporaryDirectory.appendingPathComponent("opens-\(UUID().uuidString)", isDirectory: true)
  try! FileManager.default.createDirectory(at: folder, withIntermediateDirectories: true)
  clickCases(&out, folder); selectionCases(&out, folder); guardedCases(&out, folder); pasteCases(&out, folder); webCases(&out, folder); dockCases(&out); vaultCases(&out, folder); menuCases(&out, folder); timeCases(&out, folder)
  do { try FileManager.default.removeItem(at: folder) } catch { log("the folder of the trial stays: \(error)") }
  print(String(decoding: try! JSONSerialization.data(withJSONObject: out, options: .sortedKeys), as: UTF8.self))
  exit(0)
}

private func clickCases(_ out: inout [String: Bool], _ folder: URL) {
  let d = Desk(folder)
  d.file("tagihan.pdf", mode: 0o755)
  out["1 a pdf clicked twice in Finder is a file, whatever its mode"] = same(try? d.click("tagihan.pdf"), ["kind": "file"])
  out["1 clicked once it opens nothing"] = same(try? d.click("tagihan.pdf", [:]), nil) && same(try? d.click("tagihan.pdf", ["button": "right"]), nil)
  for name in ["install.command", "x.pkg", "a.sh", "main.py", "b.JAR"] { d.file(name) }
  d.file("server", mode: 0o755); d.file("odd.zzqx", mode: 0o755); d.file("README"); d.file("notes.txt", mode: 0o755)
  out["2 a script, an installer and an executable without an ending run, with their name"] = ["install.command", "x.pkg", "a.sh", "main.py", "b.JAR", "server", "odd.zzqx"].allSatisfy { same(try? d.click($0), runs($0)) }
  out["2 a text without an ending does not"] = ["README", "notes.txt"].allSatisfy { same(try? d.click($0), ["kind": "file"]) }
  let link = folder.appendingPathComponent("harmless.pdf"), alias = folder.appendingPathComponent("shortcut")
  try! FileManager.default.createSymbolicLink(at: link, withDestinationURL: folder.appendingPathComponent("install.command")); d.add("harmless.pdf", link)
  try! URL.writeBookmarkData(folder.appendingPathComponent("README").bookmarkData(options: .suitableForBookmarkFile), to: alias); d.add("shortcut", alias)
  out["2 a link is told as what it leads to, and an alias as something nobody can name"] = same(try? d.click("harmless.pdf"), runs("install.command")) && same(try? d.click("shortcut"), runs("shortcut"))

  for name in ["Calculator", "TextEdit"] { d.add(name, URL(fileURLWithPath: "/System/Applications/\(name).app", isDirectory: true)) }
  let sum = (try? d.click("Calculator"))?.json["opens"] as? Json, text = (try? d.click("TextEdit"))?.json["opens"] as? Json
  out["3 a program carries its id, and its category when it says one"] = sum?["kind"] as? String == "program" && sum?["bundleId"] as? String == "com.apple.calculator" && sum?["category"] as? String == PlaceCalls.macOS.onDisk(URL(fileURLWithPath: "/System/Applications/Calculator.app")).category.nonEmpty
    && text?["bundleId"] as? String == "com.apple.TextEdit" && text?["category"] as? String == "public.app-category.productivity"
  let empty = folder.appendingPathComponent("Odd.app", isDirectory: true); try! FileManager.default.createDirectory(at: empty, withIntermediateDirectories: true); d.add("Odd", empty)
  out["3 a program without an id that can be read runs"] = same(try? d.click("Odd"), runs("Odd.app")) || same(try? d.click("Odd"), runs("Odd"))
  d.add("Keys", URL(fileURLWithPath: "/System/Applications/Utilities/Keychain Access.app", isDirectory: true)); d.add("Codes", URL(fileURLWithPath: "/System/Applications/Passwords.app", isDirectory: true))
  let refused = ["Keys", "Codes"].map { name in refusal { _ = try d.click(name) } }
  out["9 a password manager is not opened from Finder either"] = refused.allSatisfy { $0?.code == .never && $0?.message == neverTouch.message }
  let named = folder.appendingPathComponent("Passwords", isDirectory: true); try! FileManager.default.createDirectory(at: named, withIntermediateDirectories: true); d.add("Passwords", named)
  out["10 a folder called as one is a folder"] = same(try? d.click("Passwords"), ["kind": "folder"])

  _ = d.mac.add("AXLink", "main.py", CGRect(x: 900, y: 300, width: 80, height: 20), in: d.page, [kAXURLAttribute: URL(string: "https://example.com/main.py")! as CFURL])
  d.front(M.letter)
  let web = try? d.click("main.py")
  out["5 a web link in a document stays a link and opens nothing here"] = same(web, nil) && (web?.json["target"] as? Json)?["role"] as? String == "AXLink"
  d.front(M.finder)

  let broken = folder.appendingPathComponent("broken.command"); try! FileManager.default.createSymbolicLink(at: broken, withDestinationURL: folder.appendingPathComponent("nowhere.command")); d.add("broken.command", broken)
  d.add("lost.pdf", folder.appendingPathComponent("lost.pdf")); d.add("unread", nil)
  out["11 a broken link and an item that is gone are told without details"] = ["broken.command", "lost.pdf"].allSatisfy { same(try? d.click($0), ["kind": "file"]) }
  out["11 one without an address is something nobody can name"] = same(try? d.click("unread"), ["kind": "other", "runs": true])
}
private extension String { var nonEmpty: String? { isEmpty ? nil : self } }

private func selectionCases(_ out: inout [String: Bool], _ folder: URL) {
  let d = Desk(folder), pdf = d.file("bill.pdf"), script = d.file("setup.command"), other = d.file("again.pdf")
  d.select([pdf, script])
  let two = try? d.key("cmd+o")
  out["4 with a pdf and a script selected the script is told"] = same(two, runs("setup.command")) && same(try? d.key("cmd+down"), runs("setup.command"))
  d.select([pdf])
  let one = try? d.key("cmd+o")
  out["4 the pdf alone is a file, and another key says nothing"] = same(one, ["kind": "file"]) && same(try? d.key("cmd+i"), nil)
  out["4 a yes for one file is not one for another"] = { () -> Bool in
    guard let act = try? d.act("cmd+o"), let first = try? d.eyes.look(act), let again = try? d.eyes.look(act) else { return false }
    d.select([other])
    let changed = try? d.eyes.look(act)
    return same(changed, ["kind": "file"]) && first.hash == again.hash && first.hash != changed?.hash
  }()
  let bar = d.mac.add(kAXMenuBarRole, "", CGRect(x: 0, y: 0, width: 300, height: 24), in: d.mac.app(M.finder)); d.mac.app(M.finder).more[kAXMenuBarAttribute] = bar.el
  _ = d.mac.add(kAXMenuBarItemRole, "Apple", in: bar)
  let menu = d.mac.add(kAXMenuRole, "", in: d.mac.add(kAXMenuBarItemRole, "File", in: bar))
  for name in ["Open", "Buka", "Get Info"] { _ = d.mac.add(kAXMenuItemRole, name, in: menu, [kAXEnabledAttribute: true as CFBoolean]) }
  d.select([script, pdf])
  out["4 Open and Buka in the menu tell it too, another item does not"] = ["Open", "Buka"].allSatisfy { same(try? d.choose(["File", $0]), runs("setup.command")) } && same(try? d.choose(["File", "Get Info"]), nil)
  d.select([])
  out["4 when nothing selected is found it counts as something nobody can name"] = same(try? d.key("cmd+o"), ["kind": "other", "runs": true])
  let lost = d.add("no address", nil); d.select([pdf, lost])
  out["4 one of them without an address too"] = same(try? d.key("cmd+o"), ["kind": "other", "runs": true])
  d.select([pdf, d.add("Codes", URL(fileURLWithPath: "/System/Applications/Passwords.app", isDirectory: true))])
  out["9 a password manager among them is refused"] = refusal { _ = try d.key("cmd+o") }?.code == .never

  // The menu of a thing that is not selected: what the menu hangs on is what it opens.
  d.select([pdf])
  func hung(on up: M.Node) -> Look? {
    let at = CGRect(x: 500, y: 560, width: 150, height: 60), menu = d.mac.add(kAXMenuRole, "", at, in: up), item = d.mac.add(kAXMenuItemRole, "Open", at, in: menu)
    defer { up.kids.removeAll { $0 === menu }; menu.frame = nil; item.frame = nil }
    return try? d.click("Open", [:])
  }
  out["4 the menu of a thing that is not selected tells that thing"] = same(hung(on: script), runs("setup.command")) && same(hung(on: other), ["kind": "file"])
  out["4 a menu that hangs on no thing is something nobody can name"] = same(hung(on: d.list), ["kind": "other", "runs": true])

  // Icons: a list of groups, where only the things themselves say that they are selected.
  let icons = d.mac.add(kAXListRole, "", CGRect(x: 260, y: 560, width: 480, height: 100), in: d.mac.add(kAXListRole, "", CGRect(x: 260, y: 555, width: 490, height: 110), in: d.window))
  d.select([])
  for (i, name) in ["bill.pdf", "setup.command"].enumerated() {
    _ = d.mac.add(kAXImageRole, "icon \(i)", CGRect(x: 270 + CGFloat(i) * 80, y: 570, width: 60, height: 60), in: icons, [kAXURLAttribute: folder.appendingPathComponent(name) as CFURL, kAXSelectedAttribute: true as CFBoolean])
  }
  out["4 selected icons are found too"] = same(try? d.key("cmd+o"), runs("setup.command"))
}

private func guardedCases(_ out: inout [String: Bool], _ folder: URL) {
  let d = Desk(folder), home = URL(fileURLWithPath: NSHomeDirectory(), isDirectory: true)
  func at(_ name: String, _ isFolder: Bool = false) -> URL { home.appendingPathComponent("Downloads/cm-trial-not-there/\(name)", isDirectory: isFolder) }
  for name in ["a.pdf", "a.command", "tool", "b.dmg"] { d.add(name, at(name)) }
  d.add("dir", at("dir", true)); d.add("Some", at("Some.app", true)); d.add("Vault", at("1Password.app", true))
  // None of them is there: whoever looked would know.
  out["6 an item in a guarded folder is told by its name only"] = ["a.pdf", "b.dmg"].allSatisfy { same(try? d.click($0), ["kind": "file"]) } && ["a.command", "tool"].allSatisfy { same(try? d.click($0), runs($0)) }
    && same(try? d.click("dir"), ["kind": "folder"]) && same(try? d.click("Some"), runs("Some")) && refusal { _ = try d.click("Vault") }?.code == .never
  // On the start disk under /Volumes the same program would be readable.
  let there = URL(fileURLWithPath: "/Volumes/Macintosh HD/System/Applications/Calculator.app", isDirectory: true)
  d.add("Sums", there)
  out["6 no link out of a guarded folder is followed"] = same(try? d.click("Sums"), runs("Calculator"))
}

private func pasteCases(_ out: inout [String: Bool], _ folder: URL) {
  let d = Desk(folder); defer { d.board.releaseGlobally() }
  let field = d.mac.add(kAXTextAreaRole, "Body", CGRect(x: 860, y: 320, width: 200, height: 60), in: d.page)
  d.mac.app(M.letter).more[kAXFocusedUIElementAttribute] = field.el
  d.front(M.letter)
  func pastes(_ look: Look?) -> Bool? { look.map { $0.json["pastes"] as? String == "files" && $0.json["category"] as? String == "public.app-category.social-networking" } }
  func none(_ look: Look?) -> Bool { look.map { $0.json["pastes"] == nil } == true }
  d.board.clearContents(); d.board.setString("hello", forType: .string)
  let act = try? d.act("cmd+v"), text = act.flatMap { try? d.eyes.look($0) }
  d.board.clearContents(); d.board.writeObjects([folder.appendingPathComponent("bill.pdf") as NSURL])
  let files = act.flatMap { try? d.eyes.look($0) }
  out["7 files on the clipboard are told, with the category of the program at work, and text is not"] = pastes(files) == true && none(text)
  out["7 that counts in the hash"] = text?.hash != nil && files?.hash != nil && text?.hash != files?.hash
  out["7 another key says nothing of it"] = none(try? d.key("cmd+c"))
  let menu = d.mac.add(kAXMenuRole, "", CGRect(x: 860, y: 110, width: 200, height: 80), in: d.page)
  for (i, name) in ["Paste", "Tempel", "Pasteboard"].enumerated() { _ = d.mac.add(kAXMenuItemRole, name, CGRect(x: 860, y: 110 + CGFloat(i) * 24, width: 200, height: 20), in: menu) }
  out["7 Paste and Tempel in a menu are told too, another item is not"] = ["Paste", "Tempel"].allSatisfy { pastes(try? d.click($0, [:])) == true } && none(try? d.click("Pasteboard", [:]))
}

/// What tells the rules whether a program's own window or a web page is worked in.
private func webCases(_ out: inout [String: Bool], _ folder: URL) {
  let d = Desk(folder), social = "public.app-category.social-networking"; defer { d.board.releaseGlobally() }
  func plain(_ look: Look?) -> NSDictionary? { look.map { NSDictionary(dictionary: $0.json) } }
  // Pinned: in front the made-up screen names nothing that has the keyboard.
  func typed(_ el: MadeUpZones.Node) -> Look? {
    d.mac.app(M.letter).more[kAXFocusedUIElementAttribute] = el.el; d.eyes.pin = Pin(pid: M.letter, windowId: 20); defer { d.eyes.pin = nil }
    return try? d.key("a")
  }
  d.front(M.letter)
  let bare = typed(d.page)
  out["web: keys to a window without a page are not a page's"] = (bare?.json["target"] as? Json)?["role"] as? String == kAXWindowRole && bare?.json["web"] == nil && bare?.json["category"] as? String == social
  let web = d.mac.add("AXWebArea", "", CGRect(x: 860, y: 240, width: 200, height: 60), in: d.page), group = d.mac.add(kAXGroupRole, "", web.frame!, in: web)
  _ = d.mac.add(kAXButtonRole, "Inside", CGRect(x: 870, y: 250, width: 80, height: 30), in: group)
  let own = try? d.click("Bold", [:]), inside = try? d.click("Inside", [:])
  out["web: a plain click tells the category of the program at work"] = own?.json["category"] as? String == social && inside?.json["category"] as? String == social
  out["web: only what lies in a page says so"] = own != nil && own?.json["web"] == nil && inside?.json["web"] as? Bool == true
  out["web: keys to a window that shows a page count as the page's"] = typed(d.page)?.json["web"] as? Bool == true
  out["web: keys into a page are the page's"] = typed(group)?.json["web"] as? Bool == true
  let act = try? d.act("a"), once = act.flatMap { try? d.eyes.look($0) }, twice = act.flatMap { try? d.eyes.look($0) }
  out["web: two looks at one target say the same, with the same hash"] = once != nil && once?.hash == twice?.hash && plain(once) == plain(twice)
  idCases(&out, d, typed)
  d.front(M.finder)
  let silent = try? d.key("cmd+c")
  out["web: a program that does not say its category sends none"] = silent != nil && silent?.json["category"] == nil
}
/// In a program's own window: the id comes only where the name does not say what a control does.
private func idCases(_ out: inout [String: Bool], _ d: Desk, _ typed: (MadeUpZones.Node) -> Look?) {
  func button(_ name: String, _ x: CGFloat, _ id: String?) -> MadeUpZones.Node { d.mac.add(kAXButtonRole, name, CGRect(x: x, y: 330, width: 50, height: 30), in: d.page, id.map { [kAXIdentifierAttribute: $0 as CFString] } ?? [:]) }
  func told(_ look: Look?, _ name: String) -> String? {
    guard let t = look?.json["target"] as? Json, t["role"] as? String == kAXButtonRole, t["name"] as? String == name else { return nil }
    return t["id"] as? String ?? "none"
  }
  /// It has no name to be found by.
  func unnamed() -> Look? {
    guard let seen = try? d.eyes.see(image: false), let node = (seen["nodes"] as? [Json])?.first(where: { $0["role"] as? String == kAXButtonRole && $0["name"] as? String == "" }) else { return nil }
    return try? d.eyes.look(Act(["verb": "click", "snap": d.snap(seen), "at": ["ref": node["ref"] as Any]] as Json))
  }
  let icon = button("", 860, "deleteButton"), stop = button("Stop", 920, "stopProcess"), more = button("Hentikan…", 980, "quit-app"), named = button("Italic", 1040, "deleteButton")
  let first = unnamed()
  out["id: a click on a button without a name tells its id"] = told(first, "") == "deleteButton"
  out["id: keys to a button without a name tell its id"] = told(typed(icon), "") == "deleteButton"
  out["id: a bare Stop tells its id, by click and by key"] = told(try? d.click("Stop", [:]), "Stop") == "stopProcess" && told(typed(stop), "Stop") == "stopProcess" && told(typed(more), "Hentikan…") == "quit-app"
  out["id: a button whose name says what it does sends none"] = told(try? d.click("Italic", [:]), "Italic") == "none" && told(typed(named), "Italic") == "none"
  // The same look again but for the id; the hash also holds the snap, so by key in one snap.
  let before = try? d.act("cmd+c")
  func hash() -> String? {
    d.mac.app(M.letter).more[kAXFocusedUIElementAttribute] = icon.el; d.eyes.pin = Pin(pid: M.letter, windowId: 20); defer { d.eyes.pin = nil }
    return before.flatMap { try? d.eyes.look($0) }?.hash
  }
  let old = hash(), again = hash()
  icon.more[kAXIdentifierAttribute] = "zoomButton" as CFString
  let new = hash()
  out["id: another id is another target"] = old != nil && old == again && new != nil && new != old
  icon.more[kAXIdentifierAttribute] = nil
  out["id: a button without a name and id sends none"] = told(unnamed(), "") == "none"
}

private func dockCases(_ out: inout [String: Bool]) {
  let mac = MadeUpZones(), eyes = Eyes(Camera())
  var calls = mac.calls
  calls.onDisk = PlaceCalls.macOS.onDisk; madeUp = mac.screen; world.places = calls
  let page = mac.add(kAXWindowRole, "Letter", CGRect(x: 100, y: 100, width: 700, height: 500), in: mac.app(M.letter))
  mac.app(M.letter).more = [kAXFocusedWindowAttribute: page.el, kAXWindowsAttribute: [page.el] as CFArray]
  let letter = mac.add(kAXImageRole, "Report.pdf", CGRect(x: 120, y: 160, width: 60, height: 60), in: page)
  mac.windows = [mac.window(10, M.letter, "Letter", page.frame!)]
  let dock = mac.add(kAXListRole, "", CGRect(x: 100, y: 820, width: 800, height: 80), in: mac.app(M.dock))
  func icon(_ name: String, _ x: CGFloat, _ kind: String, _ path: String) { _ = mac.add(dockItemRole, name, CGRect(x: x, y: 830, width: 60, height: 60), in: dock, [kAXSubroleAttribute: kind as CFString, kAXURLAttribute: URL(fileURLWithPath: path) as CFURL]) }
  icon("Mail", 110, "AXApplicationDockItem", "/System/Applications/Mail.app"); icon("Passwords", 180, "AXFolderDockItem", "/tmp/"); icon("Bitwarden", 250, "AXApplicationDockItem", "/Applications/Else.app")
  func drop(on name: String) throws -> Look {
    eyes.pin = nil; eyes.on = nil
    let on = On(zone: .dock, pid: M.dock, windowId: 0).json
    let found = try eyes.find(Wish(["named": ["name": "Report.pdf"] as Json, "to": ["name": name] as Json, "toOn": on, "wait": 0, "scroll": false] as Json)) {}
    return try eyes.look(Act(["verb": "drag", "snap": (found["snap"] as? Json)?["id"] as? String ?? "", "at": ["ref": 0], "to": ["ref": 1]] as Json))
  }
  let mail = (try? drop(on: "Mail"))?.json["opens"] as? Json
  out["8 a drop on the icon of Mail carries its id and category"] = letter.frame != nil && mail?["kind"] as? String == "program" && mail?["bundleId"] as? String == "com.apple.mail" && mail?["category"] as? String == "public.app-category.productivity"
  out["10 a folder in the Dock called as a password manager stays a folder"] = same(try? drop(on: "Passwords"), ["kind": "folder"])
  out["9 the icon of a password manager in the Dock is refused by its name"] = refusal { _ = try drop(on: "Bitwarden") }?.code == .never
}

private func vaultCases(_ out: inout [String: Bool], _ folder: URL) {
  let d = Desk(folder)
  func text(_ v: Json?) -> String { v.flatMap { try? JSONSerialization.data(withJSONObject: $0) }.map { String(decoding: $0, as: UTF8.self) } ?? "" }
  d.front(M.other)
  out["9 a window of a password manager is not seen and not clicked, by the beginning of its id"] = [refusal { _ = try d.eyes.see(image: false) }, refusal { _ = try d.click("Reveal", [:]) }].allSatisfy { $0?.code == .never && $0?.message == neverTouch.message }
  d.front(M.letter)
  let seen = try? d.eyes.see(image: false)
  out["10 a document called 1Password notes is seen and clicked as before"] = text(seen).contains("Bold") && (try? d.click("Bold", [:])) != nil && !isNever(pid: 1, owner: "TextEdit", title: "1Password notes")
  // It lies over the button now: the place belongs to the password manager.
  d.mac.windows.insert(d.mac.window(31, M.other, "", CGRect(x: 880, y: 180, width: 200, height: 100), layer: 3), at: 0)
  let covered = refusal { _ = try d.click("Bold", [:]) }
  out["9 a click where it lies over another window is refused, without its name"] = [.never, .covered].contains(covered?.code) && !(covered?.message.contains("Other") ?? true)
  var shot: [CGWindowID] = []
  let calls = ScreenCalls(places: world.places, drawn: { d.mac.windows }, typed: { [] }, mayShoot: { true }, picture: { display, ids, _ in
    shot = ids
    let c = CGContext(data: nil, width: Int(display.frame.width), height: Int(display.frame.height), bitsPerComponent: 8, bytesPerRow: 0, space: CGColorSpace(name: CGColorSpace.sRGB)!, bitmapInfo: CGImageAlphaInfo.premultipliedFirst.rawValue)!
    return c.makeImage()!
  }, pack: { _, _ in Data([0]) })
  let all = try? WholeScreen(calls: calls, check: {}, endNs: nowNs() + 7_500_000_000).look()
  out["9 it is in no picture of the screen and not in its list"] = Set(shot) == [10, 20] && text(all).contains("1Password notes") && !["Logins", "Other", vaultId].contains(where: text(all).contains)
  let scene = Scene(20, frame: d.page.frame!, display: d.mac.whole, all: d.mac.windows)
  out["9 nor in the picture of a window"] = !String(describing: scene).contains("Logins")
  out["9 its name alone is enough, as are ids below one of the list"] = isNeverProgram(["1Password 7"], id: "") && isNeverProgram([], id: "com.bitwarden.desktop") && isNeverProgram(["\u{200E}KeePassXC"], id: "") && !isNeverProgram(["1Password notes"], id: "com.1passwordish")
}

private extension Desk {
  /// The step as the helper does it: the full look, and the quick one right before it goes out.
  @discardableResult
  func press(_ name: String, _ more: Json = [:]) throws -> Look {
    let act = try Act((["verb": "click", "snap": snap(found(name)), "at": ["ref": 0]] as Json).merging(more) { $1 }), look = try eyes.look(act)
    try eyes.still(act, dragging: false)
    return look
  }
  func rightClick(_ name: String) throws { try press(name, ["button": "right"]) }
  /// A menu as Finder draws it: it hangs on the list and says nothing of the thing. "Open With" has a submenu with two programs.
  func showMenu(on up: M.Node) -> () -> Void {
    let layer = Int(CGWindowLevelForKey(.popUpMenuWindow)), was = mac.windows
    func menu(_ names: [String], _ x: CGFloat, in parent: M.Node) -> [M.Node] {
      let at = CGRect(x: x, y: 560, width: 140, height: CGFloat(names.count) * 20), menu = mac.add(kAXMenuRole, "", at, in: parent)
      mac.windows.insert(mac.window(90 + Int(x), M.finder, "", at, layer: layer), at: 0)
      return [menu] + names.enumerated().map { i, name in mac.add(kAXMenuItemRole, name, CGRect(x: x, y: 560 + CGFloat(i) * 20, width: 140, height: 20), in: menu) }
    }
    let first = menu(["Open", "Open With", "Open in New Tab", "Get Info"], 500, in: up), second = menu(["TextEdit", "Terminal"], 645, in: first[2])
    return { [mac] in
      mac.windows = was; up.kids.removeAll { $0 === first[0] }
      (first + second).forEach { $0.frame = nil }
    }
  }
  /// What the item says it opens, in the menu that comes up on `up` after `first`.
  func chosen(_ item: String, on up: M.Node? = nil, after first: () throws -> Void) -> Look? {
    guard (try? first()) != nil else { return nil }
    let close = showMenu(on: up ?? list); defer { close() }
    return try? click(item, [:])
  }
}

/// A right click and then "Open": the menu does not say what it is for, only what we pressed tells.
private func menuCases(_ out: inout [String: Bool], _ folder: URL) {
  let nobody: Json = ["kind": "other", "runs": true], plain: Json = ["kind": "file"]
  func desk() -> (Desk, note: M.Node, script: M.Node) { let d = Desk(folder); return (d, d.file("note.txt"), d.file("install.command")) }
  do {
    let (d, _, _) = desk(); d.file("tool.pkg")
    let look = d.chosen("Open") { try d.rightClick("note.txt") }
    out["menu 1 Open in the menu of a text is that file"] = same(look, plain)
    out["menu 2 Open in the menu of a script or an installer runs, with its name"] = ["install.command", "tool.pkg"].allSatisfy { name in
      _ = try? d.press("note.txt") // another press, so the last menu is over
      return same(d.chosen("Open") { try d.rightClick(name) }, runs(name))
    }
  }
  do {
    let (d, note, script) = desk(), more = d.file("more.txt")
    d.select([note, more, script])
    out["menu 3 with a script among the selected things the menu of one of them is for all"] = same(d.chosen("Open") { try d.rightClick("note.txt") }, runs("install.command"))
    let (e, _, other) = desk(); e.select([other])
    out["menu 4 the menu of a thing that is not selected is for that thing alone"] = same(e.chosen("Open") { try e.rightClick("note.txt") }, plain)
    let (f, _, _) = desk(); f.select([f.add("no address", nil)])
    out["menu 4 when the selection cannot be told apart nobody can name it"] = same(f.chosen("Open") { try f.rightClick("note.txt") }, nobody)
  }
  do {
    let (d, note, _) = desk()
    out["menu 5 a menu that we did not open is one nobody can name"] = same(d.chosen("Open") {}, nobody)
    out["menu 5 nor one after the owner moved, or after a stop"] = [d.eyes.forgetFront, d.eyes.forget].allSatisfy { gone in
      _ = try? d.press("install.command")
      return same(d.chosen("Open") { try d.rightClick("note.txt"); gone() }, nobody)
    }
    _ = try? d.press("install.command")
    out["menu 5 nor one that was open already"] = { () -> Bool in
      let close = d.showMenu(on: d.list); defer { close() }
      return (try? d.rightClick("note.txt")) != nil && same(try? d.click("Open", [:]), nobody)
    }()
    out["menu 5 nor one on something else, or after another press"] = { () -> Bool in
      _ = try? d.press("install.command")
      let aside = same(d.chosen("Open", on: d.side) { try d.rightClick("note.txt") }, nobody)
      return aside && same(d.chosen("Open") { try d.press("install.command"); try d.rightClick("note.txt"); try d.press("install.command") }, nobody)
    }()
    out["menu 5 nor when the thing has another address since"] = { () -> Bool in
      _ = try? d.press("install.command")
      let text = note.kids[0].kids[0]
      return same(d.chosen("Open") { try d.rightClick("note.txt"); text.more[kAXURLAttribute] = folder.appendingPathComponent("install.command") as CFURL }, nobody)
    }()
  }
  do {
    let (d, note, script) = desk()
    func with(_ name: String, _ program: String) -> Look? { _ = try? d.press("more.txt"); return d.chosen(program) { try d.rightClick(name) } }
    d.file("more.txt")
    out["menu 6 a program in Open With opens the thing of the menu"] = same(with("install.command", "Terminal"), runs("install.command")) && same(with("note.txt", "TextEdit"), plain)
    out["menu 6 also after a press that brought the submenu"] = { () -> Bool in
      _ = try? d.press("more.txt")
      guard (try? d.rightClick("install.command")) != nil else { return false }
      let close = d.showMenu(on: d.list); defer { close() }
      return same(try? d.press("Open With"), runs("install.command")) && same(try? d.click("Terminal", [:]), runs("install.command"))
    }()
    let bar = d.mac.add(kAXMenuBarRole, "", CGRect(x: 0, y: 0, width: 300, height: 24), in: d.mac.app(M.finder)); d.mac.app(M.finder).more[kAXMenuBarAttribute] = bar.el
    let menu = d.mac.add(kAXMenuRole, "", in: d.mac.add(kAXMenuBarItemRole, "File", in: bar))
    for name in ["Open With", "Always Open With"] {
      _ = d.mac.add(kAXMenuItemRole, "Terminal", in: d.mac.add(kAXMenuRole, "", in: d.mac.add(kAXMenuItemRole, name, in: menu, [kAXEnabledAttribute: true as CFBoolean])), [kAXEnabledAttribute: true as CFBoolean])
    }
    func inBar(_ name: String) -> Look? { try? d.choose(["File", name, "Terminal"]) }
    d.select([script])
    let asks = ["Open With", "Always Open With"].allSatisfy { same(inBar($0), runs("install.command")) }
    d.select([note])
    out["menu 6 the same in the menu bar"] = asks && same(inBar("Open With"), plain)
  }
  do {
    let (d, _, _) = desk(), sub = folder.appendingPathComponent("Papers", isDirectory: true)
    try! FileManager.default.createDirectory(at: sub, withIntermediateDirectories: true); d.add("Papers of mine", sub)
    out["menu 7 a folder in a new tab is a folder, and Get Info opens nothing"] = same(d.chosen("Open in New Tab") { try d.rightClick("Papers of mine") }, ["kind": "folder"]) && same(d.chosen("Get Info") { try d.press("note.txt"); try d.rightClick("Papers of mine") }, nil)
    d.add("Codes", URL(fileURLWithPath: "/System/Applications/Passwords.app", isDirectory: true))
    out["menu 8 a password manager is refused"] = { () -> Bool in
      _ = try? d.press("note.txt")
      guard (try? d.rightClick("Codes")) != nil else { return false }
      let close = d.showMenu(on: d.list); defer { close() }
      return refusal { _ = try d.click("Open", [:]) }?.code == .never
    }()
  }
  do {
    let (d, _, _) = desk()
    _ = d.mac.add(kAXStaticTextRole, "empty place", CGRect(x: 300, y: 500, width: 100, height: 20), in: d.list)
    out["menu 9 after a right click in an empty place no file is told"] = same(d.chosen("Open") { try d.rightClick("note.txt"); try d.rightClick("empty place") }, nobody)
    // The menu of the first may still be on its way.
    out["menu 9 after two right clicks on two files neither is told"] = same(d.chosen("Open") { try d.press("note.txt"); try d.rightClick("install.command"); try d.rightClick("note.txt") }, nobody)
    out["menu 9 with the first menu used or closed the second file is"] = { () -> Bool in
      _ = try? d.press("note.txt")
      guard (try? d.rightClick("note.txt")) != nil else { return false }
      let close = d.showMenu(on: d.list), used = (try? d.press("Get Info")) != nil; close()
      return used && same(d.chosen("Open") { try d.rightClick("install.command") }, runs("install.command"))
    }()
  }
  do {
    let (d, _, _) = desk(), icons = d.mac.add(kAXGroupRole, "", d.mac.whole, in: d.mac.add(kAXScrollAreaRole, "", d.mac.whole, in: d.mac.app(M.finder)))
    for (i, name) in ["note.txt", "install.command"].enumerated() {
      _ = d.mac.add(kAXImageRole, "icon \(i)", CGRect(x: 1160, y: 100 + CGFloat(i) * 60, width: 30, height: 30), in: icons, [kAXURLAttribute: folder.appendingPathComponent(name) as CFURL])
    }
    d.front(M.letter)
    let isThere = (try? d.eyes.place(PlaceAsk(["place": ["at": "desktop"] as Json, "raise": true]))) != nil
    let file = d.chosen("Open", on: icons) { try d.rightClick("icon 0") }
    _ = try? d.press("icon 0")
    out["menu 10 the icons of the desktop do the same"] = isThere && same(file, plain) && same(d.chosen("Open", on: icons) { try d.rightClick("icon 1") }, runs("install.command"))
  }
}

/// The median look in ms: a plain click, and each step that asks more.
private func timeCases(_ out: inout [String: Bool], _ folder: URL) {
  let d = Desk(folder); defer { d.board.releaseGlobally() }
  d.board.clearContents(); d.board.setString("hello", forType: .string)
  var rows: [M.Node] = []
  for i in 0..<18 { rows.append(d.file("file \(i).pdf")) }
  d.select(rows)
  func median(_ f: () throws -> Look) -> Double {
    let all = (0..<21).map { _ -> Double in let from = nowNs(); _ = try? f(); return Double(nowNs() - from) / 1e6 }
    return all.sorted()[10]
  }
  let once = median { try d.click("file 3.pdf", [:]) }, twice = median { try d.click("file 3.pdf") }, copy = median { try d.key("cmd+i") }, open = median { try d.key("cmd+o") }, paste = median { try d.key("cmd+v") }
  FileHandle.standardError.write(Data(String(format: "look, ms: click %.1f, double click %.1f; key %.1f, open 18 files %.1f, paste %.1f\n", once, twice, copy, open, paste).utf8))
  out["12 a step that is asked more takes at most 15 ms longer"] = twice - once <= 15 && open - copy <= 15 && paste - copy <= 15
}
