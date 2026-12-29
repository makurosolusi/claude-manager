// `file` on a made-up screen: the real eyes and step, and an Open or Save window that takes keys and presses as the one of macOS does.
// No real panel is shown and no key goes out.
import AppKit

private typealias M = MadeUpZones

/// A program with one window, and a panel that is a sheet of it or a window of its own. As measured on macOS 15.6: each sheet is the
/// focused window of its program from the moment it comes, with a number of its own, and its parent lists it as a child a little later.
/// Both list a default and a cancel button and have no value for either: the buttons are children with an identifier.
final class PanelDesk {
  enum Answer { case goes, asks, ignores }
  /// How the folder sheet gives its Cancel: as a child, as the value of its attribute, or not at all.
  enum Cancel: CaseIterable { case child, value, none }
  enum View: CaseIterable { case columns, list, icons }
  let mac = MadeUpZones(), eyes = Eyes(Camera()), page: MadeUpZones.Node, panel: MadeUpZones.Node, button: MadeUpZones.Node, asSheet: Bool
  var pathSheet: MadeUpZones.Node?, nameField: MadeUpZones.Node?, there: Set<String>, answer = Answer.goes
  /// `deaf`: a field does not take a value that is written; `stubborn`: nor what is typed. `opens`: cmd+shift+g brings the sheet up.
  var deaf = false, stubborn = false, opens = true
  /// How the panel shows its files, and whether it draws the chosen one as none of its kind. Seconds until the folder sheet is there, and until it has gone.
  var view = View.columns, dimmed = false, comes = 0.0, leaves = 0.0, cancel = Cancel.child
  /// The file that is chosen already stays so for that many seconds after the folder sheet. How a name is shown, and whether each file tells its address.
  var keeps = 0.0, shows: (String) -> String = { ($0 as NSString).lastPathComponent }, tells = false
  /// What is gone to is a folder that is entered; whether the panel hears of a name that is written into its field.
  var enters = false, hears = true
  /// Keys and actions in their order, what the program was given, and what is to happen once a key of that name went out, or "set" a text.
  var sent: [String] = [], given: String?, after: (String) -> Void = { _ in }
  /// Throws from the check of the brake, and from every key.
  var stopped: Refused?
  private var nodes: [AXUIElement: M.Node] = [:], went: String?, name: M.Node?, sheetCancel: M.Node?, files: M.Node?, now: String?, heard = "untitled.txt"
  private let noValue: [String: AnyObject] = [kAXDefaultButtonAttribute: kCFNull, kAXCancelButtonAttribute: kCFNull]
  /// What had the keyboard before, the last one on top.
  private var under: [(id: Int, window: AnyObject?)] = []

  init(_ kind: String, asSheet: Bool = false, title: String = "Open", there: Set<String> = []) {
    self.asSheet = asSheet; self.there = there
    let app = mac.app(M.letter), at = CGRect(x: 200, y: 150, width: 500, height: 400)
    page = mac.add(kAXWindowRole, "Letter", CGRect(x: 100, y: 100, width: 700, height: 500), in: app)
    panel = mac.add(asSheet ? kAXSheetRole : kAXWindowRole, asSheet ? "" : "Open", at, in: asSheet ? page : app, [kAXIdentifierAttribute: kind as CFString, kAXSubroleAttribute: kAXDialogSubrole as CFString])
    _ = mac.add(kAXButtonRole, "Cancel", CGRect(x: 510, y: 500, width: 80, height: 30), in: panel, [kAXIdentifierAttribute: "CancelButton" as CFString])
    button = mac.add(kAXButtonRole, title, CGRect(x: 600, y: 500, width: 80, height: 30), in: panel, [kAXIdentifierAttribute: "OKButton" as CFString, kAXEnabledAttribute: false as CFBoolean])
    panel.more.merge(noValue) { $1 }
    _ = mac.add(kAXTextFieldRole, "", CGRect(x: 600, y: 160, width: 80, height: 20), in: panel, [kAXSubroleAttribute: kAXSearchFieldSubrole as CFString])
    app.more = [kAXFocusedWindowAttribute: page.el, kAXWindowsAttribute: (asSheet ? [page.el] : [panel.el, page.el]) as CFArray]
    mac.windows = [mac.window(10, M.letter, "Letter", page.frame!)]
    raise(panel, 20)
    if kind == "save-panel" {
      nameField = field("untitled.txt", in: panel, [kAXIdentifierAttribute: "saveAsNameTextField" as CFString])
      app.more[kAXFocusedUIElementAttribute] = nameField!.el
      button.more[kAXEnabledAttribute] = true as CFBoolean
    }
    show()
  }
  /// One more button that could be pressed.
  func add(_ identifier: String, in parent: MadeUpZones.Node) {
    _ = mac.add(kAXButtonRole, "Open", CGRect(x: 220, y: 450, width: 80, height: 30), in: parent, [kAXIdentifierAttribute: identifier as CFString, kAXEnabledAttribute: true as CFBoolean])
  }
  /// Puts this one on the screen, where only one is at a time.
  func show() {
    madeUp = mac.screen; world.places = calls
    askPanel = { [weak self] el, _, _, _ in
      guard let self, let name, CFEqual(el, name.el) else { return nil }
      return NSAttributedString(string: "h", attributes: [textColor: CGColor(gray: 1, alpha: dimmed ? 0.25 : 0.85)])
    }
  }
  /// It comes in front, with the keyboard and a number of its own.
  func raise(_ window: MadeUpZones.Node, _ id: Int) {
    under.append((id, mac.app(M.letter).more[kAXFocusedWindowAttribute]))
    mac.windows.insert(mac.window(id, M.letter, window.more[kAXTitleAttribute] as? String ?? "", window.frame!), at: 0)
    mac.app(M.letter).more[kAXFocusedWindowAttribute] = window.el
  }
  private func lower(_ id: Int) {
    mac.windows.removeAll { Int($0.id) == id }
    guard let i = under.firstIndex(where: { $0.id == id }) else { return }
    if i == under.count - 1 { mac.app(M.letter).more[kAXFocusedWindowAttribute] = under[i].window }
    under.remove(at: i)
  }
  /// It becomes one of the children only after a while, where the trial has a clock.
  private func listedLate(_ sheet: M.Node) {
    guard TrialClock.now() != nil else { return }
    let parent = sheet.parent!
    parent.kids.removeAll { $0 === sheet }
    TrialClock.after(0.15) { [weak self] in if self?.pathSheet === sheet { parent.kids.append(sheet) } }
  }
  /// A sidebar beside the files, with one of its rows chosen.
  func sidebar() {
    let at = CGRect(x: 202, y: 190, width: 6, height: 20), side = mac.add(kAXOutlineRole, "", CGRect(x: 202, y: 190, width: 6, height: 250), in: panel), row = mac.add(kAXRowRole, "", at, in: side)
    _ = mac.add(kAXStaticTextRole, "", at, in: mac.add(kAXCellRole, "", at, in: row), [kAXValueAttribute: "Favourite" as CFString])
    side.more[kAXSelectedRowsAttribute] = [row.el] as CFArray
  }
  /// What the panel makes of a path that was gone to.
  private func take(_ path: String) {
    button.more[kAXEnabledAttribute] = there.contains(path) as CFBoolean
    if enters { now = path; panel.kids.removeAll { $0 === files } } else { choose(path) }
  }
  /// The file as the panel shows it once it is chosen, in place of the one before.
  func choose(_ path: String) {
    let at = CGRect(x: 220, y: 200, width: 200, height: 20), title: [String: AnyObject] = [kAXValueAttribute: shows(path) as CFString]
    panel.kids.removeAll { $0 === files }
    let list = mac.add(view == .list ? kAXOutlineRole : kAXListRole, "", CGRect(x: 210, y: 190, width: 400, height: 250), in: panel)
    files = list; now = path
    defer { if tells { list.kids[0].more[kAXURLAttribute] = URL(fileURLWithPath: path) as CFURL } }
    let item: M.Node
    switch view {
    case .columns: item = mac.add(kAXTextFieldRole, "", at, in: list, title); name = item
    case .list: item = mac.add(kAXRowRole, "", at, in: list); name = mac.add(kAXTextFieldRole, "", at, in: mac.add(kAXCellRole, "", at, in: item), title)
    case .icons: item = mac.add(kAXGroupRole, "", at, in: list, [kAXEnabledAttribute: !dimmed as CFBoolean]); _ = mac.add(kAXStaticTextRole, "", at, in: item, title)
    }
    list.more[view == .list ? kAXSelectedRowsAttribute : kAXSelectedChildrenAttribute] = [item.el] as CFArray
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
      if name == kAXValueAttribute, !deaf { nodes[el]?.more[name] = (value as! String).decomposedStringWithCanonicalMapping as CFString } // as the panel gives paths back
      if name == kAXValueAttribute, !deaf, hears, nameField.map({ CFEqual($0.el, el) }) == true { heard = value as! String }
      if name == kAXValueAttribute { after("set") }
      return .success
    }
    c.press = { [unowned self] el, action in
      let cancels = sheetCancel.map { CFEqual(el, $0.el) } == true
      sent.append(CFEqual(el, button.el) ? "press button" : cancels ? "press the sheet's Cancel" : action)
      if cancels || action == kAXCancelAction { hideSheet() }
      if CFEqual(el, button.el) { press() }
      return .cannotComplete // as a program answers whose window ends with the press
    }
    return c
  }
  private func hideSheet() {
    guard let sheet = pathSheet else { return }
    panel.kids.removeAll { $0 === sheet }; pathSheet = nil
    lower(21)
    mac.app(M.letter).more[kAXFocusedUIElementAttribute] = nameField?.el
  }
  private func press() {
    switch answer {
    case .goes:
      given = nameField == nil ? now : (went ?? "") + heard
      lower(20)
      if asSheet { page.kids.removeAll { $0 === panel } } else { mac.app(M.letter).more[kAXWindowsAttribute] = [page.el] as CFArray }
    case .asks:
      let sheet = mac.add(kAXSheetRole, "", CGRect(x: 300, y: 250, width: 200, height: 100), in: panel)
      raise(sheet, 22)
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
      if comes > 0 { TrialClock.after(comes) { [weak self] in self?.showSheet() } } else { showSheet() }
    case "enter":
      let path = has?.more[kAXValueAttribute] as! String
      // A path that is not there leaves the sheet where it is.
      guard nameField != nil || there.contains(path) || path.hasSuffix(".off") else { break }
      let goes = { [unowned self] in
        went = path; hideSheet()
        guard nameField == nil else { return }
        if keeps > 0 { TrialClock.after(keeps) { [weak self] in self?.take(path) } } else { take(path) }
      }
      if leaves > 0 { TrialClock.after(leaves, goes) } else { goes() }
    case "esc": hideSheet()
    default:
      guard verb == "type", !stubborn else { break }
      has?.more[kAXValueAttribute] = what as CFString
      if let has, has === nameField { heard = what }
    }
    after(verb == "type" ? "type" : what)
  }

  private func showSheet() {
    let sheet = mac.add(kAXSheetRole, "", CGRect(x: 210, y: 160, width: 400, height: 100), in: panel, [kAXIdentifierAttribute: "GoToWindow" as CFString].merging(noValue) { $1 })
    if cancel != .none {
      let button = mac.add(kAXButtonRole, "Cancel", CGRect(x: 420, y: 230, width: 80, height: 20), in: sheet, cancel == .child ? [kAXIdentifierAttribute: "CancelButton" as CFString] : [:])
      if cancel == .value { sheet.more[kAXCancelButtonAttribute] = button.el }
      sheetCancel = button
    }
    mac.app(M.letter).more[kAXFocusedUIElementAttribute] = field("/old/", in: sheet, [kAXIdentifierAttribute: "PathTextField" as CFString]).el; pathSheet = sheet
    raise(sheet, 21); listedLate(sheet)
  }

  /// The step as main.swift gets it: the quick look comes before each key and before the button. The look before it is the one of `file` too.
  func step() throws -> PanelStep {
    let snap = try eyes.see(image: false)
    let one = try Act(["verb": "file", "snap": (snap["snap"] as? Json)?["id"] ?? snap["id"] ?? "", "path": "/x"] as Json)
    probe = try eyes.look(one).json
    return try eyes.panelStep(send: { [unowned self] verb, what, look in try key(verb, what) { try eyes.still(one, dragging: false); try look() } }, still: { [unowned self] in try eyes.still(one, dragging: false) }, check: { [unowned self] in if let stopped { throw stopped } })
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
  TrialClock.start()
  let file = "/Users/x/hidden-name.png", name = "hidden-name.png"
  func run(_ desk: PanelDesk, _ path: String = file) -> (got: WindowResult?, no: Refused?, began: Bool) { let r = desk.run(path); if let no = r.no { refusals.append(no) }; return r }

  for asSheet in [false, true] {
    let how = asSheet ? "as a sheet" : "as a window"
    let open = PanelDesk("open-panel", asSheet: asSheet, there: [file]), got = run(open)
    out["1 a file is chosen in an Open window, \(how)"] = got.got?.verdict == .done(.windowGone) && got.got?.asks == nil && open.given == file && !open.isUp && open.presses == 1 && open.sent == ["cmd+shift+g", "set AXValue", "enter", "press button"]
    out["1 the probe says what the window is, its button and what the program is for, \(how)"] = NSDictionary(dictionary: open.probe["panel"] as? Json ?? [:]).isEqual(to: ["kind": "open", "button": "Open"])
      && open.probe["category"] as? String == "public.app-category.productivity" && open.probe["owner"] == nil && (open.probe["target"] as? Json)?["name"] as? String == ""

    let save = PanelDesk("save-panel", asSheet: asSheet, title: "Save"), saved = run(save, "~/Documents/\(name)")
    out["3 a name and a folder are set in a Save window, \(how)"] = saved.got?.verdict == .done(.windowGone) && save.given == "~/Documents/\(name)" && save.presses == 1 && NSDictionary(dictionary: save.probe["panel"] as? Json ?? [:]).isEqual(to: ["kind": "save", "button": "Save"])

    let there = PanelDesk("save-panel", asSheet: asSheet); there.answer = .asks
    let asks = run(there).got
    out["4 what the Save window asks is told and not answered, \(how)"] = asks?.verdict == .sent && asks?.asks?["text"] as? String == "It already exists. Replace it?" && asks?.asks?["buttons"] as? [String] == ["Cancel", "Replace"]
      && there.isUp && there.presses == 1 && there.sent.last == "press button"
    let again = run(there) // the question is the window in front now
    there.mac.app(M.letter).more[kAXFocusedWindowAttribute] = there.panel.el
    let back = run(there)
    out["4 while it asks, nothing goes out, \(how)"] = again.no?.code == .badInput && back.no?.code == .helper && !again.began && !back.began && there.presses == 1 && there.sent.last == "press button"

    // A window that says which button is its default one: that one, though another has the identifier too.
    let says = PanelDesk("open-panel", asSheet: asSheet, title: "Upload", there: [file])
    says.button.more[kAXIdentifierAttribute] = nil; says.panel.more[kAXDefaultButtonAttribute] = says.button.el
    says.add("OKButton", in: says.panel)
    let told = run(says)
    out["13 a default button that the window names itself is the one, \(how)"] = told.got?.verdict == .done(.windowGone) && says.given == file && says.sent == ["cmd+shift+g", "set AXValue", "enter", "press button"] && (says.probe["panel"] as? Json)?["button"] as? String == "Upload"
    // Neither: also with a button of that identifier in what the program put into the window, and one of that title.
    for (what, more) in [("no such button", false), ("one only deeper down, and one of that title", true)] {
      let desk = PanelDesk("open-panel", asSheet: asSheet, there: [file])
      desk.button.more[kAXIdentifierAttribute] = nil
      if more { desk.add("OKButton", in: desk.mac.add(kAXGroupRole, "", CGRect(x: 210, y: 440, width: 300, height: 50), in: desk.panel)) } else { desk.panel.kids.removeAll { $0 === desk.button } }
      let end = run(desk)
      out["14 with \(what) nothing is pressed, \(how)"] = end.no?.message == "This file cannot be chosen here." && desk.sent == ["cmd+shift+g", "set AXValue", "enter"] && desk.isUp && (desk.probe["panel"] as? Json)?["button"] as? String == ""
    }

    // The name lies on the disk with its marks apart, in a folder below, and another file is chosen when the window opens.
    let far = "/Users/x/hidden-name/Übersicht – akhir.txt", chosen = PanelDesk("open-panel", asSheet: asSheet, there: [far]), late = PanelDesk("open-panel", asSheet: asSheet, there: [file])
    chosen.button.more[kAXEnabledAttribute] = true as CFBoolean
    late.comes = 2.5; late.leaves = 2.5
    chosen.show(); let other = run(chosen, far)
    late.show(); let slow = run(late)
    out["7 a file far below takes the place of the one that was chosen, \(how)"] = other.got?.verdict == .done(.windowGone) && chosen.given == far && chosen.presses == 1 && !chosen.isUp
    out["7 a folder sheet that comes late and leaves late is waited for, \(how)"] = slow.got?.verdict == .done(.windowGone) && late.given == file && late.presses == 1

    // Enter is not pressed for anything else that has come in front of the folder sheet.
    for (what, come) in [("another program", { $0.mac.front = M.notes }), ("another window of the program", { desk in
      desk.raise(desk.mac.add(kAXWindowRole, "Second", CGRect(x: 120, y: 300, width: 400, height: 300), in: desk.mac.app(M.letter)), 30)
    }), ("the window under the panel", { $0.mac.app(M.letter).more[kAXFocusedWindowAttribute] = $0.page.el })] as [(String, (PanelDesk) -> Void)] {
      let desk = PanelDesk("open-panel", asSheet: asSheet, there: [file])
      desk.after = { [unowned desk] in if $0 == "set" { come(desk) } }
      let end = run(desk)
      out["9 with \(what) in front no Enter goes out, \(how)"] = end.no?.code == .changed && end.began && desk.presses == 0 && !desk.sent.contains("enter") && desk.pathSheet == nil && desk.isUp
    }
    for field in [true, false] {
      let desk = PanelDesk("open-panel", asSheet: asSheet, there: [file])
      desk.after = { [unowned desk] in
        guard $0 == "set" else { return }
        if field { desk.mac.app(M.letter).more[kAXFocusedUIElementAttribute] = desk.mac.add(kAXTextFieldRole, "", CGRect(x: 220, y: 230, width: 300, height: 20), in: desk.pathSheet!, [kAXSubroleAttribute: kAXSecureTextFieldSubrole as CFString]).el }
        else { world.secureInput = { true } }
      }
      let end = run(desk)
      world.secureInput = { false }
      // The quick look asks macOS itself what kind of field it is, which knows no made-up one: the step's own look refuses that one.
      out["10 \(field ? "a password field with the keyboard" : "a password typed anywhere") gets no Enter, \(how)"] = end.no?.code == (field ? .changed : .secure) && desk.presses == 0 && !desk.sent.contains("enter") && desk.isUp
    }
  }
  for view in PanelDesk.View.allCases {
    let desk = PanelDesk("open-panel", there: [file]), right = PanelDesk("open-panel", there: [file])
    desk.view = view; desk.dimmed = true; right.view = view
    // Each has the screen for itself while it runs.
    right.show(); let took = run(right)
    desk.show(); let end = run(desk)
    out["8 a file of a kind the window does not take is not chosen though its button is on: \(view)"] = end.no?.message == "This file cannot be chosen here." && desk.presses == 0 && desk.isUp && desk.pathSheet == nil
    out["8 one that it takes is chosen: \(view)"] = took.got?.verdict == .done(.windowGone) && right.given == file
  }

  // The file that was chosen when the folder sheet went is still chosen for a while, and the button is on for it. A row of an outline that tells no file
  // could be one of the sidebar.
  func open(_ view: PanelDesk.View, tells: Bool, there: String = file, _ change: (PanelDesk) -> Void) -> (got: WindowResult?, no: Refused?, desk: PanelDesk, ms: UInt64) {
    let desk = PanelDesk("open-panel", there: [there])
    desk.view = view; desk.tells = tells; change(desk); desk.sidebar()
    let began = nowNs(), end = run(desk, there)
    return (end.got, end.no, desk, (nowNs() - began) / 1_000_000)
  }
  func stays(_ seconds: Double) -> (PanelDesk) -> Void { { $0.choose("/Users/x/hidden-old.png"); $0.button.more[kAXEnabledAttribute] = true as CFBoolean; $0.keeps = seconds } }
  for view in PanelDesk.View.allCases {
    for tells in view == .list ? [true] : [true, false] {
      let how = "\(view), \(tells ? "by its address" : "by its name")", plain = open(view, tells: tells) { _ in }, late = open(view, tells: tells, stays(1)), never = open(view, tells: tells, stays(60))
      out["15 the old file is still chosen for a second: the right one is waited for, \(how), \(late.ms - plain.ms) ms more"] = late.got?.verdict == .done(.windowGone) && late.desk.given == file && late.desk.presses == 1 && late.ms - plain.ms < 1_500
      out["15 the old file stays chosen: refused, \(how), after \(never.ms) ms"] = never.no?.message == "This file cannot be chosen here." && never.desk.presses == 0 && never.desk.isUp
    }
    for (what, shown) in [("without its ending", "hidden-name"), ("in the language of the Mac", "Bild")] {
      let real = shownName
      shownName = { _ in "Bild.png" }
      defer { shownName = real }
      let end = open(view, tells: false) { $0.shows = { _ in shown } }
      out["16 a name \(what) is not refused: \(view)"] = end.got?.verdict == .done(.windowGone) && end.desk.given == file
    }
    let folder = "/Users/x/hidden-folder"
    for enters in [true, false] {
      let end = open(view, tells: true, there: folder) { stays(0)($0); $0.enters = enters }
      out["17 a folder is \(enters ? "entered" : "chosen"): \(view)"] = end.got?.verdict == .done(.windowGone) && end.desk.given == folder
    }
  }
  for hears in [true, false] {
    let save = PanelDesk("save-panel"); save.hears = hears
    let began = nowNs(), end = run(save), ms = (nowNs() - began) / 1_000_000
    out["18 a name in a Save window whose button was on before, the panel \(hears ? "hears" : "does not hear") of what is written: \(save.given == file) after \(ms) ms"] = end.got?.verdict == .done(.windowGone) && save.given == file && save.presses == 1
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
    for cancel in PanelDesk.Cancel.allCases {
      let desk = PanelDesk("open-panel", there: [file]); desk.deaf = true; desk.cancel = cancel
      desk.after = { [unowned desk] in if $0 == key { desk.stopped = code } }
      let end = run(desk)
      out["12 stopped after \(key), Cancel of the sheet: \(cancel): the folder sheet goes, the window stays"] = end.no?.code == code.code && end.began && desk.pathSheet == nil && desk.isUp && desk.presses == 0
        && desk.sent.last == (cancel == .none ? kAXCancelAction : "press the sheet's Cancel") && !desk.sent.contains("esc")
    }
  }
  let moved = PanelDesk("save-panel", there: [file])
  moved.after = { [unowned moved] in if $0 == "enter" { moved.mac.front = M.notes } }
  let away = run(moved)
  out["with another program in front the button is not pressed"] = away.no != nil && moved.presses == 0

  out["no refusal says the path"] = !refusals.isEmpty && refusals.allSatisfy { !"\($0.message) \($0.near ?? []) \($0.app ?? "")".contains("hidden-name") }
  print(String(decoding: try! JSONSerialization.data(withJSONObject: out, options: .sortedKeys), as: UTF8.self))
  exit(0)
}
