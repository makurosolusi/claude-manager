// `file` on a made-up screen: the real eyes and step, and an Open or Save window that takes keys and presses as the one of macOS does.
// No real panel is shown and no key goes out.
import AppKit

private typealias M = MadeUpZones

/// Its pictures of a window are all alike until `changed`.
final class DeskCamera: Camera {
  var changed = false
  override func glance() -> (CGWindowID, Double) throws -> Tiles {
    { [self] _, _ in Tiles(width: 160, height: 100, parts: (0..<40 * Tiles.count(100)).map { Tiles.Part(repeating: $0 == 0 && changed ? 200 : 100) }) }
  }
}

/// A program with one window, and a panel that is a sheet of it or a window of its own. As measured on macOS 15.6: each sheet is the
/// focused window of its program from the moment it comes, with a number of its own, and its parent lists it as a child a little later.
/// Both list a default and a cancel button and have no value for either: the buttons are children with an identifier.
final class PanelDesk {
  enum Answer { case goes, asks, ignores, putAway, takenOut, otherDesktop }
  /// How the folder sheet gives its Cancel: as a child, as the value of its attribute, or not at all.
  enum Cancel: CaseIterable { case child, value, none }
  enum View: CaseIterable { case columns, list, icons }
  let mac = MadeUpZones(), camera = DeskCamera(), eyes: Eyes, page: MadeUpZones.Node, panel: MadeUpZones.Node, button: MadeUpZones.Node, asSheet: Bool
  var pathSheet: MadeUpZones.Node?, nameField: MadeUpZones.Node?, there: Set<String>, answer = Answer.goes
  /// `deaf`: a field does not take a value that is written; `stubborn`: nor what is typed. `opens`: cmd+shift+g brings the sheet up.
  var deaf = false, stubborn = false, opens = true
  /// How the panel shows its files, and whether it draws the chosen one as none of its kind. Seconds until the folder sheet is there, and until it has gone.
  var view = View.columns, dimmed = false, comes = 0.0, leaves = 0.0, cancel = Cancel.child
  /// The file that is chosen already stays so for that many seconds after the folder sheet. How a name is shown, and whether each file tells its address.
  var keeps = 0.0, shows: (String) -> String = { ($0 as NSString).lastPathComponent }, tells = false
  /// What is gone to is a folder that is entered; whether the panel hears of a name that is written into its field.
  var enters = false, hears = true
  /// Another file that the panel chooses in place of the asked one, files that are chosen beside it in the same list, and the address it tells of each.
  var lands: String?, beside: [String] = [], address: (String) -> AnyObject = { NSURL(fileURLWithPath: $0) }
  /// Files in the list beside the chosen one. Set: a file in a column is a group with a picture and its name, and only the name tells an address,
  /// as GitHub's Macs with macOS 15.8 do.
  var others: Int?
  /// Windows that macOS still lists though they are not on the screen, and whether they have a place on a desktop: one that is closed and kept has none.
  var away: [Win] = [], hasDesktop = true
  /// Windows on a desktop that is not shown, and the elements macOS knows no more.
  private var elsewhere: Set<CGWindowID> = [], over: [AXUIElement] = []
  /// macOS does not answer which windows there are, or on which desktop one is.
  var listsNone = false, isMute = false
  /// Keys and actions in their order, what the program was given, and what is to happen once a key of that name went out, or "set" a text.
  var sent: [String] = [], given: String?, after: (String) -> Void = { _ in }
  /// Throws from the check of the brake, and from every key.
  var stopped: Refused?
  private var nodes: [AXUIElement: M.Node] = [:], went: String?, name: M.Node?, sheetCancel: M.Node?, files: M.Node?, now: String?, heard = "untitled.txt"
  private let noValue: [String: AnyObject] = [kAXDefaultButtonAttribute: kCFNull, kAXCancelButtonAttribute: kCFNull]
  /// What had the keyboard before, the last one on top.
  private var under: [(id: Int, window: AnyObject?)] = []

  init(_ kind: String, asSheet: Bool = false, title: String = "Open", there: Set<String> = []) {
    self.asSheet = asSheet; self.there = there; eyes = Eyes(camera)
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
    let screen = mac.screen
    madeUp = screen; world.places = calls
    madeUp!.value = { [weak self] el, name in self?.over.contains { CFEqual($0, el) } == true ? nil : screen.value(el, name) }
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
  /// The panel goes, or is not there yet.
  func close() {
    lower(20)
    let app = mac.app(M.letter)
    for parent in [page, app] { parent.kids.removeAll { $0 === panel } }
    app.more[kAXWindowsAttribute] = [page.el] as CFArray
  }
  /// It comes up, drawn by its own program or by a host.
  func open(by pid: pid_t = MadeUpZones.letter) {
    let app = mac.app(M.letter)
    away.removeAll { $0.id == 20 }; over.removeAll { CFEqual($0, panel.el) }
    (asSheet ? page : app).kids.append(panel)
    if !asSheet { app.more[kAXWindowsAttribute] = [panel.el, page.el] as CFArray }
    raise(panel, 20)
    mac.windows[0] = mac.window(20, pid, "Open", panel.frame!)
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
    if enters { now = path; panel.kids.removeAll { $0 === files } } else { choose(lands ?? path, beside) }
  }
  /// The file as the panel shows it once it is chosen, in place of the one before. `beside`: chosen with it.
  func choose(_ path: String, _ beside: [String] = []) {
    panel.kids.removeAll { $0 === files }
    let list = mac.add(view == .list ? kAXOutlineRole : kAXListRole, "", CGRect(x: 210, y: 190, width: 400, height: 250), in: panel)
    files = list; now = path
    let items = ([path] + beside).enumerated().map { i, path in
      let at = CGRect(x: 220, y: 200 + i * 20, width: 200, height: 20), title: [String: AnyObject] = [kAXValueAttribute: shows(path) as CFString]
      let item: M.Node, named: M.Node
      switch view {
      case .columns where others != nil: (item, named) = parted(path, at, in: list)
      case .columns: item = mac.add(kAXTextFieldRole, "", at, in: list, title); named = item
      case .list: item = mac.add(kAXRowRole, "", at, in: list); named = mac.add(kAXTextFieldRole, "", at, in: mac.add(kAXCellRole, "", at, in: item), title)
      case .icons: item = mac.add(kAXGroupRole, "", at, in: list, [kAXEnabledAttribute: !dimmed as CFBoolean]); named = mac.add(kAXStaticTextRole, "", at, in: item, title)
      }
      if i == 0, view != .icons { name = named }
      if tells { item.more[kAXURLAttribute] = address(path) }
      return item
    }
    list.more[view == .list ? kAXSelectedRowsAttribute : kAXSelectedChildrenAttribute] = items.map(\.el) as CFArray
    for i in 0..<(others ?? 0) { _ = parted("/hidden-file \(i)", CGRect(x: 220, y: 240 + i, width: 200, height: 1), in: list) }
    if view == .list { list.more[kAXColumnsAttribute] = [items[0].el, panel.el] as CFArray } // the name and the date; a sidebar has one
  }
  private func parted(_ path: String, _ at: CGRect, in list: M.Node) -> (item: M.Node, name: M.Node) {
    let item = mac.add(kAXGroupRole, "", at, in: list)
    _ = mac.add(kAXImageRole, "", at, in: item)
    return (item, mac.add(kAXTextFieldRole, "", at, in: item, [kAXValueAttribute: shows(path) as CFString, kAXURLAttribute: address(path)]))
  }
  /// All of the recorded window but its last column: the sidebar with nothing chosen in it, buttons and bars, and each folder on the way with what lies beside it.
  func recorded(_ way: [(folder: String, kids: Int)]) {
    let at = CGRect(x: 202, y: 190, width: 6, height: 20), side = mac.add(kAXOutlineRole, "", at, in: panel), bars = mac.add(kAXGroupRole, "", at, in: panel)
    for i in 0..<17 { _ = mac.add(kAXStaticTextRole, "", at, in: mac.add(kAXCellRole, "", at, in: mac.add(kAXRowRole, "", at, in: side)), [kAXValueAttribute: "Favourite \(i)" as CFString]) }
    for _ in 0..<80 { _ = mac.add(kAXButtonRole, "", at, in: bars) }
    for (folder, kids) in way {
      let list = mac.add(kAXListRole, "", CGRect(x: 208, y: 190, width: 2, height: 250), in: panel), small = CGRect(x: 208, y: 200, width: 2, height: 2)
      let all = (0..<kids).map { parted($0 == kids / 2 ? folder : "/hidden-folder \($0)", small, in: list).item }
      list.more[kAXSelectedChildrenAttribute] = [all[kids / 2].el] as CFArray
    }
  }
  /// The file that was chosen is chosen no more.
  func unchoose() { panel.kids.removeAll { $0 === files } }
  /// The column before the files, with a folder chosen in it.
  func column(_ folder: String) {
    let at = CGRect(x: 208, y: 190, width: 2, height: 250), list = mac.add(kAXListRole, "", at, in: panel)
    let item = mac.add(kAXTextFieldRole, "", CGRect(x: 208, y: 200, width: 2, height: 20), in: list, [kAXValueAttribute: shows(folder) as CFString])
    if tells { item.more[kAXURLAttribute] = address(folder) }
    list.more[kAXSelectedChildrenAttribute] = [item.el] as CFArray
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
    c.all = { [unowned self] in listsNone ? [] : mac.windows + away }
    c.keeps = { [unowned self] id in !isMute && (hasDesktop || mac.windows.contains { $0.id == id }) }
    let keeps = c.keeps
    c.isHere = { [unowned self] id in keeps(id) && !elsewhere.contains(id) }
    c.onDisk = PlaceCalls.macOS.onDisk // the folder that is entered is a real one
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
      close()
    case .asks:
      let sheet = mac.add(kAXSheetRole, "", CGRect(x: 300, y: 250, width: 200, height: 100), in: panel)
      raise(sheet, 22)
      _ = mac.add(kAXStaticTextRole, "", CGRect(x: 310, y: 260, width: 180, height: 20), in: sheet, [kAXValueAttribute: "It already exists. Replace it?" as CFString])
      for (i, name) in ["Cancel", "Replace"].enumerated() { _ = mac.add(kAXButtonRole, name, CGRect(x: 310 + i * 80, y: 310, width: 70, height: 20), in: sheet) }
    case .ignores: break
    case .putAway: putAway()
    case .takenOut:
      given = now
      let own = mac.windows.filter { $0.id == 20 }
      close(); away += own; over.append(panel.el)
    case .otherDesktop:
      otherDesktop(); names([]); page.kids.removeAll { $0 === panel }; over.append(panel.el)
    }
  }
  /// The program closes its window as AppKit does an Open window: off the screen and out of its names, and held on to. macOS lists it still, with its
  /// desktop, as measured on macOS 15.6.
  func takeOut() {
    away += mac.windows.filter { $0.id == 10 }; mac.windows.removeAll { $0.id == 10 }
    names([]); over.append(page.el)
  }
  /// The owner goes to another desktop or hides the program: its windows leave the screen and stay in the list of all.
  func putAway() {
    away += mac.windows.filter { $0.pid == M.letter }
    mac.windows.removeAll { $0.pid == M.letter }
  }
  /// As the program names only its windows on this desktop, and none that it closed and keeps.
  func names(_ windows: [MadeUpZones.Node]) { mac.app(M.letter).more[kAXWindowsAttribute] = windows.map(\.el) as CFArray }
  /// Another desktop, on which the program has a window as well.
  func otherDesktop() {
    putAway(); elsewhere.formUnion(away.map(\.id))
    mac.windows = [mac.window(88, M.letter, "Second", page.frame!), mac.window(89, M.notes, "Notes", page.frame!)]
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

/// "Choose file" is pressed in the page, and what it opens comes late: told by the watch that the real eyes build.
private func lateWindows(_ out: inout [String: Bool], _ file: String) {
  typealias Told = (verdict: Verdict?, ms: Int, ended: String?)
  func desk(asSheet: Bool = false) -> PanelDesk {
    let desk = PanelDesk("open-panel", asSheet: asSheet, there: [file])
    desk.close()
    let app = desk.mac.app(M.letter), screen = madeUp!
    // Some window is always there: a list without any is no answer.
    desk.mac.windows.append(desk.mac.window(90, M.notes, "Notes", CGRect(x: 20, y: 620, width: 60, height: 60)))
    app.more[kAXFocusedUIElementAttribute] = desk.mac.add(kAXButtonRole, "Choose file", CGRect(x: 110, y: 560, width: 120, height: 30), in: desk.page, [kAXEnabledAttribute: true as CFBoolean]).el
    // The watch asks the whole Mac who has the keys.
    madeUp!.value = { el, name in CFEqual(el, AXUIElementCreateSystemWide()) ? app.more[name] : screen.value(el, name) }
    return desk
  }
  func press(_ desk: PanelDesk, _ seconds: Double, _ change: @escaping (PanelDesk) -> Void) -> Told {
    do {
      let act = try desk.toClick("Choose file")
      _ = try desk.eyes.look(act)
      let watch = try desk.eyes.watch(act) {}, began = nowNs()
      TrialClock.after(seconds) { change(desk) }
      let verdict = try withExtendedLifetime(desk) { try watch.verdict(left: true) }
      return (verdict, Int((nowNs() - began) / 1_000_000), watch.why?.json["ended"] as? String)
    } catch { log("a press with a late window: \(error)"); return (nil, 0, nil) }
  }
  func isOpened(_ told: Told, _ ms: Int) -> Bool { told.verdict == .done(.newWindow) && (ms...ms + 60).contains(told.ms) }
  func isSent(_ told: Told) -> Bool { told.verdict == .sent && told.ended == "time" && (1_100...1_300).contains(told.ms) }
  /// One more window on the screen, which the program does not name as its own.
  func draw(_ pid: pid_t, layer: Int = 0) -> (PanelDesk) -> Void { { $0.mac.windows.insert($0.mac.window(77, pid, "", $0.panel.frame!, layer: layer), at: 0) } }

  for (asSheet, seconds) in [(false, 0.7), (true, 0.9)] {
    let desk = desk(asSheet: asSheet), told = press(desk, seconds) { $0.open() }, next = desk.run(file)
    out["20 a \(asSheet ? "sheet" : "window") after \(seconds) s proves the press: \(told)"] = isOpened(told, Int(seconds * 1_000))
    out["20 the next step works in that \(asSheet ? "sheet" : "window")"] = next.got?.verdict == .done(.windowGone) && desk.given == file && !desk.isUp
  }
  let early = press(desk(), 0.2) { $0.open() }, none = press(desk(), 0.7) { _ in }
  out["20 one after 0.2 s is told as it comes: \(early)"] = isOpened(early, 200)
  out["20 nothing ever comes: \(none)"] = isSent(none)

  let soon = press(desk(), 0.1) { $0.camera.changed = true }, tile = press(desk(), 0.8) { $0.camera.changed = true }
  let clock = press(desk(), 0.8) { $0.page.more[kAXTitleAttribute] = "10:43" as CFString; $0.mac.app(M.letter).more[kAXFocusedUIElementAttribute] = $0.button.el }
  out["21 a tile, a text or the keys that change after 0.8 s prove nothing: \(tile), \(clock)"] = isSent(tile) && isSent(clock)
  out["21 that tile is seen in time: \(soon)"] = soon.verdict != nil && soon.ended != "time"

  let foreign = press(desk(), 0.8, draw(M.notes)), menu = press(desk(), 0.8, draw(M.letter, layer: Int(CGWindowLevelForKey(.popUpMenuWindow))))
  out["22 a window of another program, or a help tag, after 0.8 s proves nothing: \(foreign), \(menu)"] = isSent(foreign) && isSent(menu)
  for asSheet in [false, true] {
    let host = press(desk(asSheet: asSheet), 0.8) { $0.open(by: M.other) }
    out["22 a \(asSheet ? "sheet" : "window") that the program names as its own and a host draws does: \(host)"] = isOpened(host, 800)
  }

  // On a second display another desktop comes up, with a window of the program that was there all along.
  for seconds in [0.2, 0.8] {
    let desk = desk(), there = desk.mac.window(77, M.letter, "Second", CGRect(x: 900, y: 100, width: 300, height: 300))
    desk.away = [there]
    let shown = press(desk, seconds) { $0.away = []; $0.mac.windows.insert(there, at: 0) }
    out["36 a window that only comes into view after \(seconds) s proves nothing: \(shown)"] = isSent(shown)
  }

  // Of a window that leaves the screen only one that is closed counts, however soon the owner puts his away.
  func isClosed(_ told: Told, _ ms: Int) -> Bool { told.verdict == .done(.windowGone) && (ms...ms + 60).contains(told.ms) }
  for (seconds, ms) in [(0.2, 200), (0.8, 800)] {
    let hidden = press(desk(), seconds) { $0.putAway() }, other = press(desk(), seconds) { $0.otherDesktop() }
    out["29 the owner hides the program after \(seconds) s: that proves nothing: \(hidden)"] = isSent(hidden)
    out["29 he goes to another desktop with a window of the program after \(seconds) s: nor does that: \(other)"] = isSent(other)
    let closed = press(desk(), seconds) { $0.mac.windows.removeAll { $0.id == 10 } }, kept = press(desk(), seconds) { $0.putAway(); $0.names([]); $0.hasDesktop = false }
    let beside = press(desk(), seconds) { desk in let own = desk.mac.windows.filter { $0.id == 10 }; desk.raise(desk.panel, 20); desk.mac.windows.removeAll { $0.id == 10 }; desk.away = own; desk.names([desk.panel]); desk.hasDesktop = false }
    let dead = press(desk(), seconds) { desk in desk.putAway(); let screen = madeUp!; madeUp!.value = { CFEqual($0, desk.page.kids.last!.el) ? nil : screen.value($0, $1) } }
    out["30 its window closes after \(seconds) s: \(closed)"] = isClosed(closed, ms)
    out["30 its program closes it and keeps it: \(kept), another one stays: \(beside)"] = isClosed(kept, ms) && isClosed(beside, ms)
    out["30 what was pressed is gone with it: \(dead)"] = isClosed(dead, ms)
    // He goes to another desktop, and macOS does not say what became of the window: that is no answer, not a closed one.
    let empty = press(desk(), seconds) { $0.otherDesktop(); $0.names([]); $0.listsNone = true }, mute = press(desk(), seconds) { $0.otherDesktop(); $0.names([]); $0.isMute = true }
    let named = press(desk(), seconds) { $0.otherDesktop(); $0.hasDesktop = false }
    let takenOut = press(desk(), seconds) { $0.takeOut() }
    out["46 its program closes it after \(seconds) s and holds on to it, and it has its desktop still: \(takenOut)"] = isClosed(takenOut, ms)
    out["37 it leaves the screen after \(seconds) s and the list of all windows is empty: \(empty), no window has a desktop: \(mute), or it has none and its program names it: \(named)"] = isSent(empty) && isSent(mute) && isSent(named)
  }

  let elsewhere = press(desk(), 0.2) { $0.takeOut(); $0.otherDesktop() }, silent = press(desk(), 0.2) { $0.takeOut(); $0.isMute = true }, unsure = press(desk(), 0.2) { $0.takeOut(); $0.names([$0.page]) }
  out["46 not when that desktop is not shown: \(elsewhere), macOS tells no desktops: \(silent), or the program names it: \(unsure)"] = isSent(elsewhere) && isSent(silent) && isSent(unsure)

  // From behind: what was pressed is gone, alone or with its window, which macOS lists still.
  func dies(whole: Bool) -> Told {
    let desk = desk()
    desk.eyes.pin = Pin(pid: M.letter, windowId: 10)
    return press(desk, 0.2) { desk in
      let screen = madeUp!, gone = [desk.page.kids.last!.el] + (whole ? [desk.page.el] : [])
      madeUp!.value = { el, name in gone.contains { CFEqual($0, el) } ? nil : screen.value(el, name) }
    }
  }
  let withIt = dies(whole: true), alone = dies(whole: false)
  out["41 from behind the target is gone with its window: that window is gone: \(withIt)"] = isClosed(withIt, 200)
  out["41 it is gone and its window stays: the target is: \(alone)"] = alone.verdict == .done(.targetGone)

  // A help tag comes up under a pointer that only rests. A menu that opens is what was pressed for.
  let tag = press(desk(), 0.3, draw(M.letter, layer: Int(CGWindowLevelForKey(.helpWindow)))), opens = press(desk(), 0.3, draw(M.letter, layer: Int(CGWindowLevelForKey(.popUpMenuWindow))))
  out["38 a help tag after 0.3 s proves nothing: \(tag)"] = isSent(tag)
  out["38 a menu after 0.3 s does: \(opens)"] = isOpened(opens, 300)

  /// Looks of half a second at a window that was looked at for a while, so that a change of its picture is proof.
  func slowly(_ seconds: Double) -> Told {
    do {
      let desk = desk(), act = try desk.toClick("Choose file"), calm = desk.eyes.calm()
      for _ in 0..<20 { _ = calm(0.5); usleep(150_000) }
      _ = try desk.eyes.look(act)
      let watch = try desk.eyes.watch(act) {}, began = nowNs(), drawn = madeUp!.windows
      madeUp!.windows = { usleep(500_000); return drawn() }
      TrialClock.after(seconds) { desk.camera.changed = true }
      let verdict = try withExtendedLifetime(desk) { try watch.verdict(left: true) }
      return (verdict, Int((nowNs() - began) / 1_000_000), watch.why?.json["ended"] as? String)
    } catch { log("a press with slow looks: \(error)"); return (nil, 0, nil) }
  }
  // The second look is over after 1 s, and what is there by then counts.
  let own = slowly(1.1), effect = slowly(0.15), second = slowly(0.6)
  out["39 looks of half a second: a known part that changes by itself after 1.1 s proves nothing: \(own)"] = own.verdict == .sent
  out["39 and one that changed after 0.15 s does: \(effect), also seen only in the second look: \(second)"] = effect.verdict == .done(.picture) && second.verdict == .done(.picture)
  for asSheet in [false, true] {
    let desk = PanelDesk("open-panel", asSheet: asSheet, there: [file]); desk.answer = .putAway
    desk.mac.windows.append(desk.mac.window(90, M.notes, "Notes", CGRect(x: 20, y: 620, width: 60, height: 60)))
    let end = desk.run(file)
    out["31 the owner puts the Open window away while its button is pressed, \(asSheet ? "as a sheet" : "as a window"): it is not told as closed: \(String(describing: end.got?.verdict))"] = end.got?.verdict == .sent && desk.presses == 1
  }
  // One program opens it again and again: AppKit frees the closed window at times and holds on to it at others.
  for asSheet in [false, true] {
    let how = asSheet ? "as a sheet" : "as a window", desk = PanelDesk("open-panel", asSheet: asSheet, there: [file])
    desk.mac.windows.append(desk.mac.window(90, M.notes, "Notes", CGRect(x: 20, y: 620, width: 60, height: 60)))
    for (i, answer) in [PanelDesk.Answer.goes, .takenOut, .takenOut].enumerated() {
      if i > 0 { desk.unchoose(); desk.open() }
      desk.answer = answer; desk.given = nil
      let end = desk.run(file)
      out["47 an Open window closes by its button for time \(i + 1) in one program, \(how): \(String(describing: end.got?.verdict)) \(end.no?.message ?? "")"] = end.got?.verdict == .done(.windowGone) && desk.given == file && desk.presses == i + 1
    }
  }
  let moved = PanelDesk("open-panel", there: [file]); moved.answer = .otherDesktop
  let end = moved.run(file)
  out["47 one that goes with its desktop after the press is not closed: \(String(describing: end.got?.verdict))"] = end.got?.verdict == .sent && moved.presses == 1
}

func panelTest() -> Never {
  var out: [String: Bool] = [:], refusals: [Refused] = []
  world.whole = WholeTree(calls: WholeTreeCalls(started: { _ in nil }, chromeLike: { _ in false }, isOn: { _, _ in false }, set: { _, _, _ in .success }))
  world.secureInput = { false }
  world.front = { M.letter } // the real one waits for the main loop, which this trial holds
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
  // Only a folder on the disk can be entered, and only a file on it has a reference.
  let real = FileManager.default.temporaryDirectory.appendingPathComponent("cm-hidden-name-\(getpid())").resolvingSymlinksInPath(), folder = real.path
  try! FileManager.default.createDirectory(at: real, withIntermediateDirectories: true)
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
    for enters in [true, false] {
      let end = open(view, tells: true, there: folder) { stays(0)($0); $0.enters = enters }
      out["17 a folder is \(enters ? "entered" : "chosen"): \(view)"] = end.got?.verdict == .done(.windowGone) && end.desk.given == folder
    }
  }
  // Rows of an outline without an address can say that the asked file is chosen, by its name, and never that another one is.
  let unsure = "The Open window does not show which file is chosen, so its button was not pressed."
  let turns = open(.list, tells: false, stays(1)), old = open(.list, tells: false, stays(60)), mute = open(.list, tells: false) { stays(0)($0); $0.shows = { _ in "" } }
  out["19 a list without addresses, another file chosen before: the right one is waited for by its name"] = turns.got?.verdict == .done(.windowGone) && turns.desk.given == file && turns.desk.presses == 1
  out["19 the old one stays chosen: its button is not pressed, after \(old.ms) ms"] = old.no?.message == "This file cannot be chosen here." && old.desk.presses == 0 && old.desk.isUp
  out["19 nor when no row says a name"] = mute.no?.message == unsure && mute.desk.presses == 0 && mute.desk.isUp

  // What the panel says before the step says nothing of the file that is asked, and what it says after it may not speak against that file.
  func refuses(_ end: (got: WindowResult?, no: Refused?, desk: PanelDesk, ms: UInt64), _ why: String) -> Bool { end.no?.message == why && end.desk.presses == 0 && end.desk.isUp }
  func gives(_ end: (got: WindowResult?, no: Refused?, desk: PanelDesk, ms: UInt64)) -> Bool { end.got?.verdict == .done(.windowGone) && end.desk.given == end.desk.there.first && end.desk.presses == 1 }
  func isOn(_ desk: PanelDesk) { desk.button.more[kAXEnabledAttribute] = true as CFBoolean }
  let kind = "This file cannot be chosen here.", bare: (String) -> String = { (($0 as NSString).lastPathComponent as NSString).deletingPathExtension }
  for view in PanelDesk.View.allCases {
    for (what, old) in [("another ending", "/Users/x/hidden-name.txt"), ("the same name in another folder", "/Users/y/hidden-name.png")] {
      let stays = open(view, tells: false) { $0.shows = bare; $0.choose(old); isOn($0); $0.keeps = 60 }, told = open(view, tells: true) { $0.shows = bare; $0.choose(old); isOn($0); $0.keeps = 1 }
      out["23 a file of \(what) was chosen before: its name says nothing: \(view)"] = refuses(stays, unsure)
      out["23 by their addresses the asked one is told from it: \(view), \(what)"] = gives(told)
    }
    for (tells, other) in [(true, "hidden-other.png"), (false, "hidden-other.png"), (true, "hidden-name.txt")] {
      let fresh = open(view, tells: tells) { $0.shows = bare; $0.lands = "/Users/x/\(other)" }
      out["24 the button was off, and another file is chosen now, \(tells ? "by its address" : "by its name"), \(other): \(view)"] = refuses(fresh, kind)
    }
    let mute = open(view, tells: false) { $0.shows = { _ in "" } }, none = open(view, tells: false) { $0.enters = true }
    out["25 the button comes on and nothing says which file is chosen: it is pressed: \(view)"] = gives(mute) && gives(none)
    for tells in [true, false] {
      let how = "\(view), \(tells ? "by its address" : "by its name")", old = "/Users/x/hidden-old.png"
      let both = open(view, tells: tells) { $0.beside = [old] }, was = open(view, tells: tells) { stays(0)($0); $0.beside = [old] }
      out["26 two files are chosen in its list: \(how)"] = [both, was].allSatisfy { refuses($0, unsure) }
      let columns = open(view, tells: tells) { $0.column("/Users/x") }, on = open(view, tells: tells) { stays(0)($0); $0.column("/Users/x") }
      out["26 one in each column and one in the sidebar are as they should be: \(how)"] = gives(columns) && gives(on)
      let nothing = open(view, tells: tells) { stays(0)($0); $0.enters = true }
      out["27 a file was asked and nothing is chosen any more: \(how)"] = refuses(nothing, unsure)
    }
    let gone = real.appendingPathComponent("hidden-name.png")
    try! Data("x".utf8).write(to: gone)
    let dead = reference(gone)
    try! FileManager.default.removeItem(at: gone)
    for on in [false, true] {
      let end = open(view, tells: true) { if on { stays(0)($0) }; $0.address = { _ in dead } }
      out["28 its address leads nowhere, though its name fits, the button \(on ? "was on" : "was off"): \(view)"] = refuses(end, unsure)
    }
  }
  let package = real.appendingPathComponent("hidden-name.app")
  try! FileManager.default.createDirectory(at: package, withIntermediateDirectories: true)
  out["27 a program is a folder on the disk that is not entered"] = refuses(open(.columns, tells: true, there: package.path) { stays(0)($0); $0.enters = true }, unsure)
  let below = open(.columns, tells: true, there: folder) { $0.choose(folder + "/hidden-old.png"); isOn($0); $0.keeps = 60; $0.column(folder) }
  out["23 a folder is asked and a file in it is chosen still"] = refuses(below, unsure)
  // The button and what is chosen do not change at once: only the asked file says yes on one look.
  for tells in [true, false] {
    let how = tells ? "by its address" : "by its name"
    for seconds in [0.8, 60] {
      let end = open(.columns, tells: tells) { desk in desk.column("/Users/x"); desk.keeps = seconds; desk.after = { [unowned desk] in if $0 == "enter" { isOn(desk) } } }
      out["32 the button comes on while only the folder is chosen, the file \(seconds < 60 ? "after \(seconds) s" : "never"), \(how)"] = seconds < 60 ? gives(end) : refuses(end, unsure)
      let list = open(.list, tells: tells) { desk in desk.choose("/Users/x/hidden-old.png"); desk.keeps = seconds; desk.after = { [unowned desk] in if $0 == "enter" { isOn(desk) } } }
      out["34 a list: the button comes on while the old file is chosen, the asked one \(seconds < 60 ? "after \(seconds) s" : "never"), \(how)"] = seconds < 60 ? gives(list) : refuses(list, kind)
    }
    for view in PanelDesk.View.allCases {
      let next = open(view, tells: tells, there: folder) { desk in stays(0.5)(desk); desk.after = { [unowned desk] in if $0 == "enter" { desk.unchoose() } } }
      out["33 the old file is chosen no more, the asked folder not yet: it is waited for: \(view), \(how), \(next.ms) ms"] = gives(next)
    }
  }
  // A part of the panel that answers too slowly cuts the look short. `first`: it lies before the files, so none of them is seen.
  func cut(_ view: PanelDesk.View, tells: Bool, first: Bool, _ change: @escaping (PanelDesk) -> Void = { _ in }) -> (got: WindowResult?, no: Refused?, desk: PanelDesk, ms: UInt64) {
    open(view, tells: tells) { desk in
      change(desk)
      var slow: AXUIElement?
      // What lies in it is never reached: one more list, with another file chosen.
      func add() {
        let at = CGRect(x: 220, y: 450, width: 80, height: 20), part = desk.mac.add(kAXGroupRole, "", at, in: desk.panel), list = desk.mac.add(kAXListRole, "", at, in: part)
        list.more[kAXSelectedChildrenAttribute] = [desk.mac.add(kAXTextFieldRole, "", at, in: list, [kAXValueAttribute: "hidden-unread.png" as CFString]).el] as CFArray
        slow = part.el
      }
      if first { add() }
      let screen = madeUp!
      madeUp!.value = { [unowned desk] el, name in
        if let slow, name == kAXRoleAttribute, desk.sent.contains("enter"), CFEqual(el, slow) { usleep(900_000) }
        return screen.value(el, name)
      }
      desk.after = { if $0 == "enter", !first { add() } }
    }
  }
  for view in PanelDesk.View.allCases {
    let other = cut(view, tells: true, first: true) { $0.lands = "/Users/x/hidden-other.png" }, named = cut(view, tells: false, first: false), asked = cut(view, tells: true, first: false)
    out["40 the look at the files is cut short, and another one is chosen: \(view), \(String(describing: other.no?.message))"] = refuses(other, unsure)
    out["40 nor does the name of the asked one do then: \(view), \(String(describing: named.no?.message))"] = refuses(named, unsure)
    out["40 its address does: \(view)"] = gives(asked)
  }
  /// The folder is asked, and the slow part lies between its column and the next one, where a file in it is chosen still for so many seconds.
  func inner(_ seconds: Double) -> (got: WindowResult?, no: Refused?, desk: PanelDesk, ms: UInt64) {
    open(.columns, tells: true, there: folder) { desk in
      desk.column(folder)
      let slow = desk.mac.add(kAXGroupRole, "", CGRect(x: 220, y: 450, width: 80, height: 20), in: desk.panel).el, screen = madeUp!
      desk.choose(folder + "/hidden-old.png"); isOn(desk); desk.keeps = seconds
      var isSlow = false
      madeUp!.value = { el, name in
        if isSlow, name == kAXRoleAttribute, CFEqual(el, slow) { usleep(900_000) }
        return screen.value(el, name)
      }
      desk.after = { if $0 == "enter" { isSlow = true; TrialClock.after(seconds) { isSlow = false } } }
    }
  }
  let held = inner(60), freed = inner(1.5)
  out["42 a folder is asked and the look does not reach the file in it that is chosen still: \(String(describing: held.no?.message))"] = refuses(held, unsure)
  out["42 once a whole look says so its button is pressed, after \(freed.ms) ms"] = gives(freed) && freed.ms >= 1_500
  // Another file is chosen, and its name comes after more parts than are read of one thing.
  let deep = open(.icons, tells: false) { desk in
    desk.lands = "/Users/x/hidden-other.png"
    desk.after = { [unowned desk] in
      guard $0 == "enter", let item = desk.panel.kids.last?.kids.first else { return }
      for _ in 0..<25 { _ = desk.mac.add(kAXGroupRole, "", item.frame, in: item) }
      item.kids.reverse()
    }
  }
  out["43 the name of what is chosen is not reached: \(String(describing: deep.no?.message))"] = refuses(deep, unsure)
  // The Open window as GitHub's Macs with macOS 15.8 kept it: 641 parts, each read in 2.0 ms at the median and 3.2 ms at the slowest, and only names.
  let lost = real.appendingPathComponent("hidden-lost.txt")
  try! Data("x".utf8).write(to: lost)
  let nowhere = reference(lost)
  try! FileManager.default.removeItem(at: lost)
  let way = ["/private", "/private/var", "/private/var/folders", "/private/var/folders/q5", "/private/var/folders/q5/x0", "/private/var/folders/q5/x0/T", "/private/var/folders/q5/x0/T/work", "/private/var/folders/q5/x0/T/work/files"]
  let asked = way.last! + "/hidden-name.txt"
  func recorded(_ ms: Double, _ change: (PanelDesk) -> Void = { _ in }) -> (end: (got: WindowResult?, no: Refused?, desk: PanelDesk, ms: UInt64), parts: Int) {
    let desk = PanelDesk("open-panel", there: [asked])
    desk.others = 3; desk.address = { _ in nowhere }
    desk.recorded(Array(zip(way, [5, 4, 31, 2, 1, 4, 108, 3])))
    desk.choose(way.last! + "/hidden-wrong.txt"); isOn(desk); change(desk)
    var parts = 0
    walk([desk.panel.el], limit: 5_000, ms: 1_000) { _ in parts += 1; return true }
    // Asked once for each part that is read whole, and for nothing else.
    let screen = madeUp!
    madeUp!.value = { el, name in if name == kAXServesAsTitleForUIElementsAttribute { usleep(UInt32(ms * 1_000)) }; return screen.value(el, name) }
    let began = nowNs(), end = run(desk, asked)
    return ((end.got, end.no, desk, (nowNs() - began) / 1_000_000), parts)
  }
  for ms in [2.0, 3.2] {
    let took = recorded(ms), other = recorded(ms) { $0.lands = way.last! + "/hidden-other.txt" }, old = recorded(ms) { $0.keeps = 60 }, first = recorded(ms) { $0.unchoose(); $0.button.more[kAXEnabledAttribute] = false as CFBoolean }
    out["44 a window of \(took.parts) parts with the asked file chosen, \(ms) ms for each: its button is pressed, \(String(describing: took.end.no?.message))"] = took.parts > 600 && gives(took.end)
    out["44 the same with nothing chosen before, \(ms) ms: \(String(describing: first.end.no?.message))"] = gives(first.end)
    out["44 the same with another file chosen, \(ms) ms: \(String(describing: other.end.no?.message))"] = refuses(other.end, kind)
    out["44 the same with the old file chosen still, \(ms) ms: \(String(describing: old.end.no?.message))"] = refuses(old.end, kind)
  }
  let tooSlow = recorded(9)
  out["44 a window that cannot be read in time stays unsure: \(String(describing: tooSlow.end.no?.message))"] = refuses(tooSlow.end, unsure)
  // A list of lists that names the inner one as chosen, whose first file is the asked one: the one that is chosen in it counts.
  let nested = open(.icons, tells: false) { desk in
    desk.lands = "/Users/x/hidden-other.png"
    desk.after = { [unowned desk] in
      guard $0 == "enter", let inner = desk.panel.kids.last else { return }
      let at = inner.frame!, outer = desk.mac.add(kAXListRole, "", at, in: desk.panel), first = desk.mac.add(kAXGroupRole, "", at, in: inner)
      _ = desk.mac.add(kAXStaticTextRole, "", at, in: first, [kAXValueAttribute: name as CFString])
      inner.kids.reverse(); desk.panel.kids.removeAll { $0 === inner }; outer.kids = [inner]
      outer.more[kAXSelectedChildrenAttribute] = [inner.el] as CFArray
    }
  }
  out["45 a list in a list is read too: \(String(describing: nested.no?.message))"] = nested.no != nil && nested.desk.presses == 0 && nested.desk.isUp
  do { try FileManager.default.removeItem(at: real) } catch { log("the folder of the trial stays") }
  // The panel or its folder sheet is still arriving: what is drawn moves, and the keyboard is with another window for a moment.
  for asSheet in [false, true] {
    let how = asSheet ? "as a sheet" : "as a window", slides = PanelDesk("open-panel", asSheet: asSheet, there: [file]), late = PanelDesk("open-panel", asSheet: asSheet, there: [file])
    slides.after = { [unowned slides] in
      guard $0 == "cmd+shift+g", let i = slides.mac.windows.firstIndex(where: { $0.id == 20 }) else { return }
      let there = slides.mac.windows[i]
      slides.mac.windows[i] = slides.mac.window(20, M.letter, "Open", slides.panel.frame!.offsetBy(dx: 0, dy: 40))
      TrialClock.after(0.4) { [unowned slides] in if let i = slides.mac.windows.firstIndex(where: { $0.id == 20 }) { slides.mac.windows[i] = there } }
    }
    late.after = { [unowned late] in
      guard $0 == "set" else { return }
      let app = late.mac.app(M.letter), sheet = app.more[kAXFocusedWindowAttribute]
      app.more[kAXFocusedWindowAttribute] = late.page.el
      TrialClock.after(0.4) { app.more[kAXFocusedWindowAttribute] = sheet }
    }
    slides.show(); let slid = run(slides)
    late.show(); let came = run(late)
    out["35 the window is still sliding as the folder sheet takes Enter, \(how): \(slid)"] = slid.got?.verdict == .done(.windowGone) && slides.given == file && slides.presses == 1
    out["35 the folder sheet has the keyboard a little later, \(how): \(came)"] = came.got?.verdict == .done(.windowGone) && late.given == file && late.presses == 1
  }
  lateWindows(&out, file)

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

  // What the sweep on GitHub's Macs keeps of a panel that ended "could not": another file chosen than the one asked, and once more with a slow part.
  for (view, slow) in [(PanelDesk.View.columns, false), (.list, false), (.columns, true)] {
    let desk = PanelDesk("open-panel", there: [file]), other = "/Users/x/hidden-other.png"
    desk.view = view; desk.tells = true; desk.lands = other; desk.column("/Users/x"); desk.sidebar()
    let end = run(desk)
    if slow {
      let part = desk.mac.add(kAXGroupRole, "", CGRect(x: 220, y: 450, width: 80, height: 20), in: desk.panel).el, screen = madeUp!
      _ = desk.mac.add(kAXStaticTextRole, "", CGRect(x: 220, y: 480, width: 80, height: 20), in: desk.panel)
      madeUp!.value = { el, name in if name == kAXRoleAttribute, CFEqual(el, part) { usleep(900_000) }; return screen.value(el, name) }
    }
    let kept = PanelLook.json(in: desk.panel.el, world.places) { _ in [kAXURLAttribute, kAXSelectedRowsAttribute, kAXSelectedChildrenAttribute, kAXSelectedTextAttribute] } ?? [:]
    let looks = kept["looks"] as? [Json] ?? [], parts = kept["parts"] as? Json, holders = parts?["holders"] as? [Json] ?? []
    let addresses = (looks.first?["chosen"] as? [Json] ?? []).map { $0["address"] as? String ?? "none" }.sorted(), raw = "\(holders)"
    out["look: what was kept of a panel says each chosen thing, its address and its button, \(view)\(slow ? ", a part of it slow" : "")"] = end.no != nil && desk.isUp && looks.count == 3 && holders.count == 3
      && addresses == ["/Users/x", other, "none"] && raw.contains("file://\(other)") && raw.contains("Favourite") && (kept["button"] as? Json)?["on"] as? Bool == true && kept["kind"] as? String == "open"
      && looks.allSatisfy { ($0["read"] as? Bool) == !slow && ($0["ms"] as? Double).map { ($0 > 800) == slow } == true } && parts?["whole"] as? Bool == true && JSONSerialization.isValidJSONObject(kept)
  }
  out["look: another window is none"] = PanelLook.json(in: PanelDesk("open-panel").page.el, world.places) { _ in [] } == nil

  out["no refusal says the path"] = !refusals.isEmpty && refusals.allSatisfy { !"\($0.message) \($0.near ?? []) \($0.app ?? "")".contains("hidden-name") }
  print(String(decoding: try! JSONSerialization.data(withJSONObject: out, options: .sortedKeys), as: UTF8.self))
  exit(0)
}
