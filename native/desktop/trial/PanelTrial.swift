// `file` on a made-up screen: the real eyes and step, and an Open or Save window that takes keys and presses as the one of macOS does.
// No real panel is shown and no key goes out.
import AppKit

private typealias M = MadeUpZones

/// A program with one window, and a panel that is a sheet of it or a window of its own.
final class PanelDesk {
  enum Answer { case goes, asks, ignores }
  let mac = MadeUpZones(), eyes = Eyes(Camera()), page: MadeUpZones.Node, panel: MadeUpZones.Node, button: MadeUpZones.Node, asSheet: Bool
  var pathSheet: MadeUpZones.Node?, nameField: MadeUpZones.Node?, there: Set<String>, answer = Answer.goes
  /// `deaf`: a field does not take a value that is written; `stubborn`: nor what is typed. `opens`: cmd+shift+g brings the sheet up.
  var deaf = false, stubborn = false, opens = true
  /// Keys and actions in their order, what the program was given, and what is to happen once a key of that name went out.
  var sent: [String] = [], given: String?, after: (String) -> Void = { _ in }
  /// Throws from the check of the brake, and from every key.
  var stopped: Refused?
  private var nodes: [AXUIElement: M.Node] = [:], went: String?

  init(_ kind: String, asSheet: Bool = false, title: String = "Upload", there: Set<String> = []) {
    self.asSheet = asSheet; self.there = there
    let app = mac.app(M.letter), at = CGRect(x: 200, y: 150, width: 500, height: 400)
    page = mac.add(kAXWindowRole, "Letter", CGRect(x: 100, y: 100, width: 700, height: 500), in: app)
    panel = mac.add(asSheet ? kAXSheetRole : kAXWindowRole, asSheet ? "" : "Open", at, in: asSheet ? page : app, [kAXIdentifierAttribute: kind as CFString, kAXSubroleAttribute: kAXDialogSubrole as CFString])
    button = mac.add(kAXButtonRole, title, CGRect(x: 600, y: 500, width: 80, height: 30), in: panel, [kAXEnabledAttribute: false as CFBoolean])
    panel.more[kAXDefaultButtonAttribute] = button.el
    _ = mac.add(kAXTextFieldRole, "", CGRect(x: 600, y: 160, width: 80, height: 20), in: panel, [kAXSubroleAttribute: kAXSearchFieldSubrole as CFString])
    let front = asSheet ? page : panel
    app.more = [kAXFocusedWindowAttribute: front.el, kAXWindowsAttribute: (asSheet ? [page.el] : [panel.el, page.el]) as CFArray]
    mac.windows = (asSheet ? [] : [mac.window(20, M.letter, "Open", at)]) + [mac.window(10, M.letter, "Letter", page.frame!)]
    if kind == "save-panel" {
      nameField = field("untitled.txt", in: panel, [kAXIdentifierAttribute: "saveAsNameTextField" as CFString])
      app.more[kAXFocusedUIElementAttribute] = nameField!.el
      button.more[kAXEnabledAttribute] = true as CFBoolean
    }
    madeUp = mac.screen; world.places = calls
  }
  private func field(_ text: String, in parent: M.Node, _ more: [String: AnyObject] = [:]) -> M.Node {
    let n = mac.add(kAXTextFieldRole, "", CGRect(x: 220, y: 200, width: 300, height: 20), in: parent, more)
    n.more[kAXValueAttribute] = text as CFString
    nodes[n.el] = n
    return n
  }
  private var calls: PlaceCalls {
    var c = mac.calls
    c.category = { $0 == M.letter ? "public.app-category.productivity" : nil }
    c.set = { [unowned self] el, name, value in
      sent.append("set \(name)")
      if name == kAXFocusedAttribute { mac.app(M.letter).more[kAXFocusedUIElementAttribute] = el }
      if name == kAXValueAttribute, !deaf { nodes[el]?.more[name] = value }
      return .success
    }
    c.press = { [unowned self] el, action in
      sent.append(CFEqual(el, button.el) ? "press button" : action)
      if action == kAXCancelAction { hideSheet() }
      if CFEqual(el, button.el) { press() }
      return .cannotComplete // as a program answers whose window ends with the press
    }
    return c
  }
  private func hideSheet() {
    guard let sheet = pathSheet else { return }
    panel.kids.removeAll { $0 === sheet }; pathSheet = nil
    mac.app(M.letter).more[kAXFocusedUIElementAttribute] = nameField?.el
  }
  private func press() {
    switch answer {
    case .goes:
      given = nameField.map { (went ?? "") + ($0.more[kAXValueAttribute] as! String) } ?? went
      if asSheet { page.kids.removeAll { $0 === panel } } else { mac.windows.removeFirst(); mac.app(M.letter).more[kAXWindowsAttribute] = [page.el] as CFArray }
    case .asks:
      let sheet = mac.add(kAXSheetRole, "", CGRect(x: 300, y: 250, width: 200, height: 100), in: panel)
      _ = mac.add(kAXStaticTextRole, "", CGRect(x: 310, y: 260, width: 180, height: 20), in: sheet, [kAXValueAttribute: "It already exists. Replace it?" as CFString])
      for (i, name) in ["Cancel", "Replace"].enumerated() { _ = mac.add(kAXButtonRole, name, CGRect(x: 310 + i * 80, y: 310, width: 70, height: 20), in: sheet) }
    case .ignores: break
    }
  }
  private func key(_ verb: String, _ what: String, _ still: () throws -> Void) throws {
    if let stopped { throw stopped }
    try still()
    sent.append(verb == "type" ? "type" : what)
    let has = mac.app(M.letter).more[kAXFocusedUIElementAttribute].flatMap { nodes[$0 as! AXUIElement] }
    switch what {
    case "cmd+shift+g" where opens:
      let sheet = mac.add(kAXSheetRole, "", CGRect(x: 210, y: 160, width: 400, height: 100), in: panel)
      mac.app(M.letter).more[kAXFocusedUIElementAttribute] = field("/old/", in: sheet).el; pathSheet = sheet
    case "enter":
      let path = has?.more[kAXValueAttribute] as! String
      // A path that is not there leaves the sheet where it is.
      if nameField != nil || there.contains(path) || path.hasSuffix(".off") { went = path; hideSheet(); if nameField == nil { button.more[kAXEnabledAttribute] = there.contains(path) as CFBoolean } }
    case "esc": hideSheet()
    default: if verb == "type", !stubborn { has?.more[kAXValueAttribute] = what as CFString }
    }
    after(verb == "type" ? "type" : what)
  }

  /// The step as main.swift gets it. The look before it is the one of `file` too.
  func step() throws -> PanelStep {
    let snap = try eyes.see(image: false)
    let one = try Act(["verb": "file", "snap": (snap["snap"] as? Json)?["id"] ?? snap["id"] ?? "", "path": "/x"] as Json)
    probe = try eyes.look(one).json
    return try eyes.panelStep(send: { [unowned self] in try key($0, $1, $2) }, still: { [unowned self] in try eyes.still(one, dragging: false) }, check: { [unowned self] in if let stopped { throw stopped } })
  }
  /// For the trial of the socket: our own keys go out first, and then this panel takes them.
  func step(send: @escaping PanelStep.Send, still: @escaping () throws -> Void, check: @escaping () throws -> Void) throws -> PanelStep {
    try PanelStep(panel.el, id: 20, pid: MadeUpZones.letter, world.places, send: { [self] in try send($0, $1, $2); try key($0, $1) {} }, still: still, check: check)
  }
  var probe: Json = [:]
  func run(_ path: String) -> (got: WindowResult?, no: Refused?, began: Bool) {
    do {
      let step = try step()
      do { return (try step.run(path), nil, step.began) } catch { return (nil, error as? Refused, step.began) }
    } catch { return (nil, error as? Refused, false) }
  }
  var presses: Int { sent.filter { $0 == "press button" }.count }
  var isUp: Bool { asSheet ? page.kids.contains { $0 === panel } : mac.windows.contains { $0.id == 20 } }
}

func panelTest() -> Never {
  var out: [String: Bool] = [:], refusals: [Refused] = []
  world.whole = WholeTree(calls: WholeTreeCalls(started: { _ in nil }, chromeLike: { _ in false }, isOn: { _, _ in false }, set: { _, _, _ in .success }))
  world.secureInput = { false }
  let file = "/Users/x/hidden-name.png", name = "hidden-name.png"
  func run(_ desk: PanelDesk, _ path: String = file) -> (got: WindowResult?, no: Refused?, began: Bool) { let r = desk.run(path); if let no = r.no { refusals.append(no) }; return r }

  for asSheet in [false, true] {
    let how = asSheet ? "as a sheet" : "as a window"
    let open = PanelDesk("open-panel", asSheet: asSheet, there: [file]), got = run(open)
    out["1 a file is chosen in an Open window, \(how)"] = got.got?.verdict == .done(.windowGone) && got.got?.asks == nil && open.given == file && !open.isUp && open.presses == 1 && open.sent == ["cmd+shift+g", "set AXValue", "enter", "press button"]
    out["1 the probe says what the window is, its button and what the program is for, \(how)"] = NSDictionary(dictionary: open.probe["panel"] as? Json ?? [:]).isEqual(to: ["kind": "open", "button": "Upload"])
      && open.probe["category"] as? String == "public.app-category.productivity" && open.probe["owner"] == nil && (open.probe["target"] as? Json)?["name"] as? String == ""

    let save = PanelDesk("save-panel", asSheet: asSheet, title: "Save"), saved = run(save, "~/Documents/\(name)")
    out["3 a name and a folder are set in a Save window, \(how)"] = saved.got?.verdict == .done(.windowGone) && save.given == "~/Documents/\(name)" && save.presses == 1 && (save.probe["panel"] as? Json)?["kind"] as? String == "save"

    let there = PanelDesk("save-panel", asSheet: asSheet); there.answer = .asks
    let asks = run(there).got
    out["4 what the Save window asks is told and not answered, \(how)"] = asks?.verdict == .sent && asks?.asks?["text"] as? String == "It already exists. Replace it?" && asks?.asks?["buttons"] as? [String] == ["Cancel", "Replace"]
      && there.isUp && there.presses == 1 && there.sent.last == "press button"
    let again = run(there)
    out["4 while it asks, nothing goes out, \(how)"] = again.no?.code == .helper && !again.began && there.presses == 1 && there.sent.last == "press button"
  }

  let off = PanelDesk("open-panel", there: [file]), cannot = run(off, "/Users/x/hidden-name.off")
  out["2 a file the window does not take: its button is off, and it stays open"] = cannot.no?.code == .helper && cannot.no?.message == "This file cannot be chosen here." && cannot.began && off.isUp && off.presses == 0 && off.pathSheet == nil
  let missing = PanelDesk("open-panel", there: []), none = run(missing)
  out["2 a path that is not there: the folder sheet is closed again, and the window stays"] = none.no?.message == "This file cannot be chosen here." && missing.isUp && missing.presses == 0 && missing.pathSheet == nil && missing.sent.last == "esc"

  let plain = PanelDesk("open-panel"); plain.panel.more[kAXIdentifierAttribute] = nil
  let no = run(plain)
  out["5 without such a window the probe has no panel and no category, and nothing goes out"] = !plain.probe.isEmpty && plain.probe["panel"] == nil && plain.probe["category"] == nil && no.no?.code == .badInput && plain.sent.isEmpty

  func said(_ path: Any?) -> String? {
    var v: Json = ["verb": "file", "snap": "s"]
    v["path"] = path
    let no = refusal { _ = try Act(v) }
    return no?.code == .badInput ? no?.message : nil
  }
  let whole = "file takes a whole path, from / or ~/: file \"~/Pictures/a.png\""
  let wrong: [Any?] = [nil, 7, "", "a.png", "./a", "~", "~x/a", "/", "//", "/ ", "~/", "~/ /", "/a\nb", "/a\tb", "/a\u{7F}", "/a\u{2028}b", "/" + String(repeating: "a", count: 1_024)]
  out["6 a path that cannot be is refused in the words of the dashboard"] = wrong.allSatisfy { said($0) == whole }
  out["6 a path that can be goes on"] = ["/a", "~/a", "/a/", "/~", "/a b/é.txt", "/" + String(repeating: "😀", count: 1_023)].allSatisfy { p in refusal { _ = try Act(["verb": "file", "snap": "s", "path": p] as Json) } == nil }
  out["6 a path is a folder and a name"] = [("/a/b.txt", "/a/", "b.txt"), ("/b", "/", "b"), ("~/b", "~/", "b"), ("/a/b//", "/a/", "b")].allSatisfy { path, folder, name in let got = folderAndName(path); return got.folder == folder && got.name == name }
  out["6 it is for the window in front only"] = refusal { _ = try Deed(Act(["verb": "file", "snap": "s", "path": "/a"] as Json)) }?.code == frontOnly.code

  let deaf = PanelDesk("save-panel"); deaf.deaf = true
  let typed = run(deaf)
  out["a field that takes no value is typed into, and read back"] = typed.got?.verdict == .done(.windowGone) && deaf.given == file && deaf.sent.filter { $0 == "type" }.count == 2 && deaf.presses == 1
  let stubborn = PanelDesk("open-panel", there: [file]); stubborn.deaf = true; stubborn.stubborn = true
  let not = run(stubborn)
  out["a path that cannot be read back is not sent off"] = not.no?.code == .helper && stubborn.presses == 0 && !stubborn.sent.contains("enter") && stubborn.pathSheet == nil && stubborn.isUp
  let quiet = PanelDesk("open-panel", there: [file]); quiet.opens = false
  let nothing = run(quiet)
  out["without the folder sheet nothing is written"] = nothing.no?.code == .helper && quiet.sent == ["cmd+shift+g"] && quiet.isUp
  let still = PanelDesk("open-panel", there: [file]); still.answer = .ignores
  let stays = run(still)
  out["a window that stays is never done, and is not pressed twice"] = stays.got?.verdict == .sent && stays.got?.asks == nil && still.presses == 1 && still.isUp

  // Stopped half way: only the sheet that was opened goes, without a key.
  for (key, code) in [("cmd+shift+g", Refused(.stopped, "Stopped.")), ("type", Refused(.paused, "The owner has the mouse."))] {
    let desk = PanelDesk("open-panel", there: [file]); desk.deaf = true
    desk.after = { [unowned desk] in if $0 == key { desk.stopped = code } }
    let end = run(desk)
    out["stopped after \(key): the folder sheet goes, the window stays"] = end.no?.code == code.code && end.began && desk.pathSheet == nil && desk.isUp && desk.presses == 0 && desk.sent.last == kAXCancelAction && !desk.sent.contains("esc")
  }
  let moved = PanelDesk("save-panel", there: [file])
  moved.after = { [unowned moved] in if $0 == "enter" { moved.mac.front = M.notes } }
  let away = run(moved)
  out["with another program in front the button is not pressed"] = away.no != nil && moved.presses == 0

  out["no refusal says the path"] = !refusals.isEmpty && refusals.allSatisfy { !"\($0.message) \($0.near ?? []) \($0.app ?? "")".contains("hidden-name") }
  print(String(decoding: try! JSONSerialization.data(withJSONObject: out, options: .sortedKeys), as: UTF8.self))
  exit(0)
}
