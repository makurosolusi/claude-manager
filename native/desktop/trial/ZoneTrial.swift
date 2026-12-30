// The four places of macOS on a made-up screen: the real eyes look at it, and nothing here reads or touches a real one.
import AppKit

/// Programs whose elements answer as the real menu bar, Dock, desktop and Notification Center were measured to.
final class MadeUpZones {
  final class Node {
    let pid: pid_t, el: AXUIElement
    var role: String, more: [String: AnyObject] = [:], frame: CGRect?
    var kids: [Node] = [] { didSet { kids.forEach { $0.parent = self } } }
    weak var parent: Node?
    init(_ role: String, _ name: String = "", _ frame: CGRect? = nil, pid: pid_t, el: AXUIElement, _ more: [String: AnyObject] = [:]) {
      self.role = role; self.frame = frame; self.pid = pid; self.el = el; self.more = more
      if !name.isEmpty { self.more[kAXTitleAttribute] = name as CFString }
    }
  }
  static let letter: pid_t = 4_400_001, control: pid_t = 4_400_002, dock: pid_t = 4_400_003, finder: pid_t = 4_400_004, notes: pid_t = 4_400_005, drive: pid_t = 4_400_006, other: pid_t = 4_400_007, never: pid_t = 4_400_008, bell: pid_t = 4_400_009
  static let dashboard = "com.makuro.claude-manager.desktop"
  private static let base: pid_t = 34_000_000
  let programs = [Running(pid: letter, app: "TextEdit", bundleId: "com.apple.TextEdit"), Running(pid: control, app: "Control Centre", bundleId: Zone.menubar.bundleId), Running(pid: dock, app: "Dock", bundleId: Zone.dock.bundleId),
                  Running(pid: finder, app: "Finder", bundleId: Zone.desktop.bundleId), Running(pid: notes, app: "Notes", bundleId: "com.apple.Notes"), Running(pid: drive, app: "Drive", bundleId: "com.example.drive"),
                  Running(pid: other, app: "Other", bundleId: "com.example.other"), Running(pid: never, app: "SecurityAgent", bundleId: "com.apple.SecurityAgent"), Running(pid: bell, app: "Notification Centre", bundleId: Zone.notifications.bundleId)]
  private var nodes: [pid_t: Node] = [:], next: pid_t = 0
  var front: pid_t? = MadeUpZones.letter, gone: Set<pid_t> = [], windows: [Win] = [], done: [String] = [], disk: [String: OnDisk] = [:], asked: Set<String> = []
  let whole = CGRect(x: 0, y: 0, width: 1200, height: 900)

  init() { for p in programs { nodes[p.pid] = Node(kAXApplicationRole, p.app, pid: p.pid, el: AXUIElementCreateApplication(p.pid)) } }
  func app(_ pid: pid_t) -> Node { nodes[pid]! }
  func add(_ role: String, _ name: String = "", _ frame: CGRect? = nil, in parent: Node, _ more: [String: AnyObject] = [:]) -> Node {
    next += 1
    let n = Node(role, name, frame, pid: parent.pid, el: AXUIElementCreateApplication(Self.base + next), more)
    nodes[Self.base + next] = n; parent.kids.append(n)
    return n
  }
  /// The icons of one program in the menu bar.
  func bar(_ pid: pid_t, _ icons: [(name: String, x: CGFloat)]) -> [Node] {
    let bar = add(kAXMenuBarRole, "", CGRect(x: icons[0].x, y: 0, width: 300, height: 24), in: app(pid))
    app(pid).kids.removeAll { $0 === bar } // it hangs on the program without being one of its children
    bar.parent = app(pid); app(pid).more[extrasBar] = bar.el
    return icons.map { icon in
      let item = add(kAXMenuBarItemRole, icon.name, CGRect(x: icon.x, y: 0, width: 30, height: 24), in: bar, [kAXSubroleAttribute: "AXMenuExtra" as CFString])
      _ = add(kAXMenuItemRole, "Hidden command", CGRect(x: icon.x, y: 0, width: 0, height: 0), in: add(kAXMenuRole, "", .zero, in: item))
      return item
    }
  }
  func window(_ id: Int, _ pid: pid_t, _ title: String, _ frame: CGRect, layer: Int = 0) -> Win {
    Win([kCGWindowNumber as String: id, kCGWindowOwnerPID as String: Int(pid), kCGWindowBounds as String: frame.dictionaryRepresentation, kCGWindowLayer as String: layer,
         kCGWindowName as String: title, kCGWindowOwnerName as String: programs.first { $0.pid == pid }!.app] as Json)!
  }

  private func node(_ el: AXUIElement) -> Node? { var p: pid_t = 0; AXUIElementGetPid(el, &p); return nodes[p] }
  /// The smallest element at a point, or what the trial put on top.
  var above: Node?
  private func hit(_ p: CGPoint) -> AXUIElement? {
    if let above, above.frame?.contains(p) == true { return above.el }
    return nodes.values.filter { $0.frame.map { $0.contains(p) && $0.width > 1 } == true }.min { $0.frame!.width * $0.frame!.height < $1.frame!.width * $1.frame!.height }?.el
  }
  var screen: MadeUpScreen {
    MadeUpScreen(value: { [self] el, name in
      guard let n = node(el) else { return nil }
      switch name {
      case kAXRoleAttribute: return n.role as CFString
      case kAXChildrenAttribute: return n.kids.map(\.el) as CFArray
      case kAXParentAttribute: return n.parent?.el
      case kAXPositionAttribute: return n.frame.map { var p = $0.origin; return AXValueCreate(.cgPoint, &p)! }
      case kAXSizeAttribute: return n.frame.map { var s = $0.size; return AXValueCreate(.cgSize, &s)! }
      default: return n.more[name]
      }
    }, pid: { [self] in node($0)?.pid ?? 0 }, hit: { [self] in hit($0) }, windows: { [self] in windows }, displays: [Display(id: 1, frame: whole, pxW: 1200, pxH: 900)])
  }
  var calls: PlaceCalls {
    var c = PlaceCalls.macOS
    c.running = { [self] in programs.filter { !gone.contains($0.pid) } }
    c.program = { [self] pid in programs.first { $0.pid == pid && !gone.contains(pid) } }
    c.front = { [self] in programs.first { $0.pid == front } }
    c.keeps = { _ in true }; c.isHere = { _ in true }
    c.set = { [self] _, name, _ in done.append("set \(name)"); return .success }
    c.press = { [self] _, action in done.append(action); return .success }
    c.activate = { [self] _ in done.append("activate") }
    c.onDisk = { [self] in disk[$0.lastPathComponent] ?? OnDisk(folder: false, app: "", bundleId: "", file: "") }
    return c
  }
}

/// All that an answer says, as text: nothing in it may name what is forbidden.
private func said(_ v: Json?, _ e: Refused?) -> String {
  let json = v.flatMap { try? JSONSerialization.data(withJSONObject: $0) }.map { String(decoding: $0, as: UTF8.self) } ?? ""
  return "\(json) \(e?.message ?? "") \(e?.near ?? [])".lowercased()
}

func zoneTest() -> Never {
  var out: [String: Bool] = [:]
  typealias M = MadeUpZones
  world.whole = WholeTree(calls: WholeTreeCalls(started: { _ in nil }, chromeLike: { _ in false }, isOn: { _, _ in false }, set: { _, _, _ in .success }))
  world.secureInput = { false }
  let mac = MadeUpZones(), eyes = Eyes(Camera())
  madeUp = mac.screen; world.places = mac.calls
  // A window of the program in front, and one that agents may not touch over a part of the screen where nothing of ours is.
  let page = mac.add(kAXWindowRole, "Letter", CGRect(x: 100, y: 100, width: 700, height: 500), in: mac.app(M.letter))
  mac.app(M.letter).more = [kAXFocusedWindowAttribute: page.el, kAXWindowsAttribute: [page.el] as CFArray]
  mac.windows = [mac.window(10, M.letter, "Letter", page.frame!)]

  /// As the server asks: where, and then each request with what `place` answered.
  func go(_ at: String) throws -> Json { eyes.pin = nil; eyes.on = nil; return try eyes.place(PlaceAsk(["place": ["at": at] as Json, "raise": true])) }
  func find(_ name: String, _ more: Json = [:]) throws -> Json { try eyes.find(Wish(["named": (["name": name] as Json).merging(more) { $1 }, "wait": 0, "scroll": false])) {} }
  func nodes(_ v: Json?) -> [Json] { ((v?["snap"] as? Json)?["nodes"] ?? v?["nodes"]) as? [Json] ?? [] }
  func click(_ found: Json) throws -> Act { try Act(["verb": "click", "snap": (found["snap"] as? Json)?["id"] as? String ?? "", "at": ["ref": 0]] as Json) }
  func probe(_ name: String) throws -> Json { try eyes.look(click(find(name))).json }
  func opens(_ name: String) -> Json { (try? probe(name))?["opens"] as? Json ?? [:] }
  func isAt(_ zone: String, _ pid: pid_t, _ v: Json?) -> Bool {
    let on = v?["on"] as? Json ?? [:], front = v?["front"] as? Json ?? [:]
    return on["at"] as? String == zone && integer(on["pid"]) == Int(pid) && integer(on["windowId"]) == 0 && front["app"] as? String == "TextEdit" && integer(front["windowId"]) == 10 && front["title"] as? String == "Letter"
  }

  // The menu bar.
  let clock = mac.bar(M.control, [("Clock", 1100), ("Wi-Fi", 1060)]), drive = mac.bar(M.drive, [("", 900)])[0]
  _ = mac.bar(M.notes, [("Sync", 940)]); _ = mac.bar(M.other, [("Sync", 980)]); _ = mac.bar(M.never, [("Secret icon", 1020), ("", 860)])
  clock[1].more[kAXIdentifierAttribute] = "com.apple.menuextra.wifi" as CFString
  let menubar = try? go("menubar")
  out["3 the menu bar answers with its place, and the program in front stays the one at work"] = isAt("menubar", M.control, menubar)
  let named = try? find("drive"), first = try? probe("Drive")
  out["3 an icon without a name is found by its program's name, and the probe carries that program"] = nodes(named).count == 1 && nodes(named).first?["name"] as? String == "Drive" && integer(first?["pid"]) == Int(M.drive)
    && first?["app"] as? String == "Drive" && first?["bundleId"] as? String == "com.example.drive" && (first?["target"] as? Json)?["name"] as? String == "Drive"
  let wifi = (try? probe("Wi-Fi"))?["target"] as? Json
  out["3 an icon says its identifier"] = wifi?["id"] as? String == "com.apple.menuextra.wifi" && wifi?["role"] as? String == kAXMenuBarItemRole
  let two = refusal { _ = try find("Sync") }
  out["4 two icons with one name are ambiguous, and both are told"] = two?.code == .ambiguous && two?.near?.map { $0["name"] as? String } == ["Sync", "Sync"]
  out["4 a number tells them apart, with the program of each"] = [(1, M.notes), (2, M.other)].allSatisfy { nth, pid in
    (try? eyes.look(click(find("Sync", ["nth": nth])))).map { integer($0.json["pid"]) == Int(pid) } == true
  }
  let secret = refusal { _ = try find("Secret icon") }, agent = refusal { _ = try find("SecurityAgent") }, seen = try? eyes.see(image: false)
  out["5 the icon of what agents may not touch is not there, and no word tells of it"] = [secret, agent].allSatisfy { e in e?.code == .notFound && !["secret", "securityagent"].contains(where: said(nil, e).contains) }
  out["5 a look at the menu bar lists the icons, without closed menus and without that one"] = Set(nodes(seen).compactMap { $0["name"] as? String }) == ["Clock", "Wi-Fi", "Drive", "Sync"] && nodes(seen).count == 5 && !said(seen, nil).contains("secret")
  let menu = clock[1].kids[0]
  menu.frame = CGRect(x: 1000, y: 24, width: 150, height: 60); menu.kids[0].frame = CGRect(x: 1000, y: 24, width: 150, height: 30); (menu.parent!.parent!).more[kAXSelectedChildrenAttribute] = [clock[1].el] as CFArray
  out["5 what is in an open menu of an icon can be pressed"] = integer((try? probe("Hidden command"))?["pid"]) == Int(M.control)
  menu.frame = .zero; menu.kids[0].frame = .zero; menu.parent!.parent!.more[kAXSelectedChildrenAttribute] = nil
  out["10 a place that is not the one from before is refused"] = { () -> Bool in
    guard let at = try? find("Drive"), let act = try? click(at), let on = eyes.on else { return false }
    eyes.on = On(zone: .menubar, pid: on.pid, windowId: 77)
    let number = refusal { _ = try eyes.look(act) }, search = refusal { _ = try find("Drive") }
    eyes.on = On(zone: .menubar, pid: M.dock, windowId: 0)
    let program = refusal { _ = try eyes.look(act) }
    eyes.on = on; mac.gone = [M.control]
    let gone = refusal { _ = try eyes.look(act) }
    mac.gone = []
    return [number, search, program, gone].allSatisfy { $0?.code == .changed } && (try? eyes.look(act)) != nil
  }()
  out["12 the same icon has the same spot and hash in each look, and one that moved is refused"] = { () -> Bool in
    guard let at = try? find("Drive"), let act = try? click(at), let a = try? eyes.look(act), let b = try? eyes.look(act), let c = try? probe("Drive"), let was = drive.frame else { return false }
    guard let again = try? find("Drive"), let press = try? click(again), let judged = try? eyes.look(press), (try? eyes.still(press, dragging: false)) != nil else { return false }
    drive.frame = was.offsetBy(dx: -50, dy: 0)
    let moved = refusal { _ = try eyes.look(press) }, late = refusal { try eyes.still(press, dragging: false) }
    drive.frame = was
    return a.hash == b.hash && a.json["spot"] as? String == b.json["spot"] as? String && c["spot"] as? String == a.json["spot"] as? String && judged.json["spot"] as? String == a.json["spot"] as? String && moved?.code == .changed && late?.code == .changed
  }()
  out["12 an icon that now is of another program is refused"] = { () -> Bool in
    guard let at = try? find("Drive"), let act = try? click(at) else { return false }
    drive.more[kAXTitleAttribute] = "Quit" as CFString; defer { drive.more[kAXTitleAttribute] = nil }
    return refusal { _ = try eyes.look(act) }?.code == .changed
  }()
  out["3 a window over the icons covers them, and one agents may not touch is not named"] = { () -> Bool in
    let sheet = mac.add(kAXWindowRole, "", CGRect(x: 800, y: 0, width: 300, height: 200), in: mac.app(M.never)); mac.above = sheet
    mac.windows.insert(mac.window(90, M.never, "", sheet.frame!, layer: 1000), at: 0)
    defer { mac.above = nil; mac.windows.removeFirst(); mac.app(M.never).kids.removeAll { $0 === sheet }; sheet.frame = nil }
    let e = refusal { _ = try find("Drive") }
    return e?.code == .covered && !said(nil, e).contains("security")
  }()
  out["3 without a window in front, or with one agents may not touch, the menu bar still works"] = { () -> Bool in
    defer { mac.front = M.letter }
    mac.front = M.never
    let v = try? go("menubar"), found = try? find("Drive")
    mac.front = nil
    let none = try? go("menubar")
    return v?["on"] != nil && !said(v, nil).contains("security") && found != nil && none?["on"] != nil
  }()
  out["3 settling and the result of a step know that the place is still there"] = { () -> Bool in
    _ = try? go("menubar")
    guard let at = try? find("Drive"), let act = try? click(at), (try? eyes.look(act)) != nil, let front = try? Front(nil, eyes.on) else { return false }
    let before = Witness(front.windowsWithPlace(M.drive), 0, M.drive)
    mac.windows.insert(mac.window(91, M.drive, "", CGRect(x: 800, y: 30, width: 200, height: 200), layer: 25), at: 0); defer { mac.windows.removeFirst() }
    let after = Witness(front.windowsWithPlace(M.drive), 0, M.drive)
    return before.windowThere == true && after.windowThere == true && after.windows != before.windows && eyes.calm()(1) == eyes.calm()(1) && eyes.calm()(1) != nil && (try? eyes.watch(act) {}) != nil
  }()
  out["3 a step for a window is refused in a place"] = refusal { _ = try eyes.look(Act(["verb": "choose", "snap": click(find("Drive")).snap, "path": ["File", "New"]] as Json)) }?.code == .badInput

  // The Dock.
  let dock = mac.add(kAXListRole, "", CGRect(x: 100, y: 820, width: 800, height: 80), in: mac.app(M.dock))
  var x: CGFloat = 110
  func icon(_ name: String, _ kind: String, _ path: String?) -> MadeUpZones.Node {
    defer { x += 70 }
    return mac.add(dockItemRole, name, CGRect(x: x, y: 830, width: 60, height: 60), in: dock, [kAXSubroleAttribute: kind as CFString].merging(path.map { [kAXURLAttribute: URL(fileURLWithPath: $0) as CFURL] } ?? [:]) { $1 })
  }
  let safari = icon("Safari", "AXApplicationDockItem", "/Applications/Safari.app")
  _ = icon("", "AXSeparatorDockItem", nil); _ = icon("Downloads", "AXFolderDockItem", "/Users/x/Downloads"); _ = icon("Trash", "AXTrashDockItem", nil)
  _ = icon("Manager window", "AXApplicationDockItem", "/Applications/CM.app"); _ = icon("SecurityAgent", "AXApplicationDockItem", nil)
  mac.disk = ["Safari.app": OnDisk(folder: false, app: "Safari", bundleId: "com.apple.Safari", file: "Safari"), "Downloads": OnDisk(folder: true, app: "Downloads", bundleId: "", file: ""),
              "CM.app": OnDisk(folder: false, app: "Manager window", bundleId: M.dashboard, file: "cm")]
  out["6 the Dock answers with its place, and the program in front stays the one at work"] = isAt("dock", M.dock, try? go("dock"))
  let web = opens("Safari")
  out["6 an icon of the Dock tells what it opens: a program with its id, a folder, and the Trash as something else"] = web["kind"] as? String == "program" && web["bundleId"] as? String == "com.apple.Safari"
    && opens("Downloads")["kind"] as? String == "folder" && opens("Trash")["kind"] as? String == "other" && ((try? probe("Trash"))?["target"] as? Json)?["trash"] as? Bool == true
  let onDisk = PlaceCalls.macOS.onDisk, framework = onDisk(URL(fileURLWithPath: "/System/Library/Frameworks/AppKit.framework", isDirectory: true))
  let home = URL(fileURLWithPath: NSHomeDirectory(), isDirectory: true), own = home.appendingPathComponent("Downloads/Some.app", isDirectory: true)
  out["6 only a program is looked into, and none where macOS would ask the owner for access"] = framework.bundleId.isEmpty && onDisk(URL(fileURLWithPath: "/System/Library/CoreServices/Finder.app", isDirectory: true)).bundleId == "com.apple.finder"
    && isGuarded(own) && isGuarded(home.appendingPathComponent("Downloads")) && !isGuarded(home.appendingPathComponent("Downloads2/Some.app")) && onDisk(own).app == "Some"
    && onDisk(home.appendingPathComponent("Downloads", isDirectory: true)).folder && !onDisk(home.appendingPathComponent("Documents/a.rtfd", isDirectory: true)).folder
  out["6 a program nobody can tell is given as a file, which is asked about"] = { () -> Bool in
    let was = safari.more[kAXURLAttribute]; defer { safari.more[kAXURLAttribute] = was }
    safari.more[kAXURLAttribute] = own as CFURL
    return opens("Safari")["kind"] as? String == "file"
  }()
  let forbidden = ["Manager window", "SecurityAgent"].map{ name in refusal { _ = try find(name) } }
  out["7 an icon of what agents may not touch is refused by find, without its name"] = forbidden.allSatisfy { $0?.code == .never && $0?.message == neverTouch.message && $0?.near == nil }
  out["7 it is refused by probe too, when it turned into that between the two"] = { () -> Bool in
    guard let at = try? find("Safari"), let act = try? click(at) else { return false }
    let was = safari.more[kAXURLAttribute]; defer { safari.more[kAXURLAttribute] = was }
    safari.more[kAXURLAttribute] = URL(fileURLWithPath: "/Applications/CM.app") as CFURL
    let e = refusal { _ = try eyes.look(act) }
    return e?.code == .never && e?.message == neverTouch.message
  }()
  let missing = refusal { _ = try find("Manager") }, listed = try? eyes.see(image: true)
  out["7 neither what is near nor a look names it"] = missing?.code == .notFound && !said(nil, missing).contains("manager window") && nodes(listed).compactMap { $0["name"] as? String } == ["Safari", "Downloads", "Trash"]
  let shortcut = mac.add(kAXMenuRole, "", CGRect(x: 110, y: 700, width: 150, height: 100), in: safari); _ = mac.add(kAXMenuItemRole, "Show in Finder", CGRect(x: 110, y: 700, width: 150, height: 30), in: shortcut)
  out["6 the open menu of an icon is part of the Dock"] = ((try? probe("Show in Finder"))?["target"] as? Json)?["role"] as? String == kAXMenuItemRole
  safari.kids = []; shortcut.frame = nil; shortcut.kids[0].frame = nil
  /// The role of an item in a menu with a window of its own, which nothing else tells of: not the tree of its program, and nobody has the keyboard.
  func alone(_ pid: pid_t, _ item: String, in up: MadeUpZones.Node? = nil) -> String? {
    let frame = CGRect(x: 400, y: 640, width: 150, height: 60), menu = mac.add(kAXMenuRole, "", frame, in: up ?? mac.app(pid)), it = mac.add(kAXMenuItemRole, item, frame, in: menu)
    menu.parent!.kids.removeAll { $0 === menu }
    mac.windows.insert(mac.window(92, pid, "", frame, layer: Int(CGWindowLevelForKey(.popUpMenuWindow))), at: 0)
    defer { mac.windows.removeFirst(); menu.frame = nil; it.frame = nil }
    return ((try? probe(item))?["target"] as? Json)?["role"] as? String
  }
  out["6 a menu of the Dock that hangs nowhere and has no keyboard is found, one of another program is not"] = alone(M.dock, "Keep in Dock") == kAXMenuItemRole && alone(M.other, "Erase all") == nil
  out["12 an icon of the Dock keeps its spot and hash, and one that moved is refused"] = { () -> Bool in
    guard let at = try? find("Safari"), let act = try? click(at), let a = try? eyes.look(act), let b = try? eyes.look(act), let was = safari.frame else { return false }
    safari.frame = was.offsetBy(dx: 5, dy: 0); defer { safari.frame = was }
    return a.hash == b.hash && a.json["spot"] as? String == b.json["spot"] as? String && refusal { _ = try eyes.look(act) }?.code == .changed
  }()

  // The desktop.
  let finder = mac.app(M.finder), browser = mac.add(kAXWindowRole, "Documents", CGRect(x: 820, y: 300, width: 200, height: 200), in: finder)
  _ = mac.add(kAXImageRole, "Private.txt", CGRect(x: 830, y: 350, width: 60, height: 60), in: browser)
  finder.more[kAXWindowsAttribute] = [browser.el] as CFArray
  let area = mac.add(kAXGroupRole, "", mac.whole, in: mac.add(kAXScrollAreaRole, "", mac.whole, in: finder))
  let report = mac.add(kAXImageRole, "Report.pdf", CGRect(x: 1100, y: 100, width: 64, height: 64), in: area, [kAXURLAttribute: URL(fileURLWithPath: "/Users/x/Desktop/Report.pdf") as CFURL])
  _ = mac.add(kAXImageRole, "Helper", CGRect(x: 1100, y: 200, width: 64, height: 64), in: area, [kAXURLAttribute: URL(fileURLWithPath: "/Users/x/Desktop/CM.app") as CFURL])
  _ = mac.add(kAXImageRole, "Under", CGRect(x: 840, y: 400, width: 64, height: 64), in: area)
  mac.windows.append(mac.window(12, M.finder, "Documents", browser.frame!))
  out["8 the desktop answers with its place, and the program in front stays the one at work"] = isAt("desktop", M.finder, try? go("desktop"))
  let paper = try? probe("Report.pdf"), inWindow = refusal { _ = try find("Private.txt") }, desk = try? eyes.see(image: true)
  out["8 an icon on the desktop is found while a window of Finder is open"] = (paper?["target"] as? Json)?["role"] as? String == kAXImageRole && paper?["bundleId"] as? String == Zone.desktop.bundleId
  out["8 a menu of the desktop that hangs nowhere and has no keyboard is found, one of a window of Finder is not"] = alone(M.finder, "New Folder") == kAXMenuItemRole && alone(M.finder, "Close Tab", in: browser) == nil
  out["8 nothing of that window is found or told"] = inWindow?.code == .notFound && !["private", "documents"].contains(where: (said(nil, inWindow) + said(desk, nil) + said(paper, nil)).contains)
  mac.above = browser
  out["8 an icon under the window is covered"] = refusal { _ = try find("Under") }?.code == .covered
  mac.above = nil
  out["7 an icon on the desktop of what agents may not touch is refused, and a look leaves it out"] = refusal { _ = try find("Helper") }?.code == .never && Set(nodes(desk).compactMap { $0["name"] as? String }) == ["Report.pdf", "Under"]
  out["12 an icon on the desktop that moved is refused"] = { () -> Bool in
    guard let at = try? find("Report.pdf"), let act = try? click(at), let a = try? eyes.look(act), let b = try? eyes.look(act), let was = report.frame else { return false }
    report.frame = was.offsetBy(dx: 0, dy: 30); defer { report.frame = was }
    return a.hash == b.hash && refusal { _ = try eyes.look(act) }?.code == .changed
  }()

  // Notifications.
  let bell = mac.app(M.bell), unread = refusal { _ = try go("notifications") }
  bell.more[kAXWindowsAttribute] = [] as CFArray
  let empty = try? go("notifications"), nothing = refusal { _ = try find("Close") }
  mac.windows.insert(mac.window(13, M.bell, "", CGRect(x: 850, y: 30, width: 340, height: 100), layer: 23), at: 0)
  let unnamed = refusal { _ = try eyes.see(image: true) }
  out["9 notifications that cannot be read are refused in these words, never an empty list"] = [unread, unnamed].allSatisfy { $0?.code == .notFound && $0?.message == "The notifications cannot be read." }
  out["9 where none is shown nothing is found"] = isAt("notifications", M.bell, empty) && nothing?.code == .notFound
  let banner = mac.add(kAXWindowRole, "", mac.whole, in: bell, [kAXSubroleAttribute: kAXSystemDialogSubrole as CFString])
  _ = mac.add(kAXButtonRole, "Close", CGRect(x: 860, y: 40, width: 80, height: 30), in: banner, [kAXIdentifierAttribute: "close" as CFString]); _ = mac.add(kAXStaticTextRole, "Mail", CGRect(x: 950, y: 40, width: 80, height: 30), in: banner)
  _ = mac.add(kAXMenuBarItemRole, "Ignored", CGRect(x: 0, y: 0, width: 40, height: 24), in: mac.add(kAXMenuBarRole, "", nil, in: bell))
  bell.more[kAXWindowsAttribute] = [banner.el] as CFArray
  let shown = try? go("notifications"), close = (try? probe("Close"))?["target"] as? Json
  out["9 what is shown can be pressed, and the program in front stays the one at work"] = isAt("notifications", M.bell, shown) && close?["id"] as? String == "close" && refusal { _ = try find("Ignored") }?.code == .notFound
  mac.gone = [M.bell]
  out["9 without its program they cannot be read"] = refusal { _ = try go("notifications") }?.message == "The notifications cannot be read."
  mac.gone = []

  out["1 no place was raised, and nothing on the screen was changed"] = mac.done.isEmpty
  out["11 behind reaches none of these places"] = ["menubar", "dock", "desktop", "notifications"].allSatisfy { at in
    let on = Zone(rawValue: at).flatMap { z in mac.programs.first { $0.bundleId == z.bundleId } }.map { On(zone: Zone(rawValue: at), pid: $0.pid, windowId: 0) }
    return refusal { _ = try PlaceAsk(["place": ["at": at] as Json, "raise": false, "behind": ["pid": 1] as Json]) }?.message == frontOnly.message && refusal { _ = try Front(Pin(pid: M.letter, windowId: 10), on) }?.message == frontOnly.message
  }
  hiddenCases(&out)
  print(String(decoding: try! JSONSerialization.data(withJSONObject: out, options: .sortedKeys), as: UTF8.self))
  exit(0)
}
