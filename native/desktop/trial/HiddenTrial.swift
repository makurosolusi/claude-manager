// A Dock and a menu bar that hide by themselves, on a made-up screen: their icons lie beside the display until the pointer stays at its edge.
import AppKit

private typealias M = MadeUpZones

private final class Hiding {
  let mac = MadeUpZones(), eyes = Eyes(Camera()), brake = Brake(), record = Recorder(), held: Held
  let dock: M.Node, calculator: M.Node, editor: M.Node, note: M.Node, clock: M.Node, bars: [M.Node]
  /// How far below or above the display the two lie now, in steps of the slide; 0 is out.
  private var dockStep = 0, barStep = 0
  /// Whether they come out at all, and how far the icons of the Dock have moved along it then.
  var comes = true, shift: CGFloat = 0
  var during: (CGEvent) -> Void = { _ in }
  private(set) var look: Look?
  lazy var hands = Hands(brake: brake, held: held, renew: { false }) { [unowned self] e in
    record.add(e); brake.handle(e.type, e); during(e)
    guard comes else { return }
    if e.location.y >= 899, dockStep > 0 { dockStep -= 1; move(dock, dockStep == 0 ? shift : 0, -16) }
    if e.location.y <= 0, barStep > 0 { barStep -= 1; bars.forEach { move($0, 0, 5) } }
  }

  init(_ folder: URL) {
    held = Held(folder: folder)
    let page = mac.add(kAXWindowRole, "Letter", CGRect(x: 100, y: 100, width: 700, height: 500), in: mac.app(M.letter))
    mac.app(M.letter).more = [kAXFocusedWindowAttribute: page.el, kAXWindowsAttribute: [page.el] as CFArray]
    mac.windows = [mac.window(10, M.letter, "Letter", page.frame!)]
    dock = mac.add(kAXListRole, "", CGRect(x: 100, y: 820, width: 800, height: 80), in: mac.app(M.dock))
    func icon(_ name: String, _ x: CGFloat, in dock: M.Node, _ mac: MadeUpZones) -> M.Node {
      mac.add(dockItemRole, name, CGRect(x: x, y: 830, width: 60, height: 60), in: dock, [kAXSubroleAttribute: "AXApplicationDockItem" as CFString, kAXURLAttribute: URL(fileURLWithPath: "/Applications/\(name).app") as CFURL])
    }
    calculator = icon("Calculator", 110, in: dock, mac); editor = icon("TextEdit", 180, in: dock, mac); _ = icon("SecurityAgent", 250, in: dock, mac)
    note = mac.add(kAXImageRole, "note.txt", CGRect(x: 1000, y: 100, width: 64, height: 64), in: mac.add(kAXGroupRole, "", mac.whole, in: mac.add(kAXScrollAreaRole, "", mac.whole, in: mac.app(M.finder))))
    clock = mac.bar(M.control, [("Clock", 1100), ("Wi-Fi", 1060)])[0]
    bars = [clock, mac.bar(M.drive, [("", 900)])[0], mac.bar(M.never, [("Secret icon", 1020)])[0]].map { $0.parent! }
    var calls = mac.calls
    calls.free = { $0.frame }; calls.category = { _ in nil }
    madeUp = mac.screen; world.places = calls
  }
  private func move(_ n: M.Node, _ dx: CGFloat, _ dy: CGFloat) { n.frame = n.frame?.offsetBy(dx: dx, dy: dy); n.kids.forEach { if $0.role != kAXMenuRole { move($0, dx, dy) } } }
  /// Both go away.
  func hide() { move(dock, 0, 80); bars.forEach { move($0, 0, -25) }; dockStep = 5; barStep = 5 }

  func go(_ at: String) throws { eyes.pin = nil; eyes.on = nil; _ = try eyes.place(PlaceAsk(["place": ["at": at] as Json, "raise": true])) }
  func names(_ at: String) -> [String] { (try? go(at)).flatMap { (try? eyes.see(image: false))?["nodes"] as? [Json] }?.compactMap { $0["name"] as? String } ?? [] }
  func act(_ v: Json, _ more: Json) throws -> Act { try Act((["snap": (v["snap"] as? Json ?? v)["id"] as? String ?? "", "at": ["ref": 0]] as Json).merging(more) { $1 }) }
  func find(_ name: String, to: Json? = nil) throws -> Json {
    var wish: Json = ["named": ["name": name] as Json, "wait": 0, "scroll": false]
    if let to { wish["to"] = to; wish["toOn"] = On(zone: .dock, pid: M.dock, windowId: 0).json }
    return try eyes.find(Wish(wish)) {}
  }
  /// By the real pointer, as main.swift goes it.
  func byPointer(_ act: Act) -> Refused? {
    refusal {
      let look = try eyes.look(act), end = eyes.comes(act, end: true)
      self.look = look
      try hands.perform(act, at: look.at, to: look.to, run: brake.run(ms: 8_000), again: { [self] in guard try eyes.look(act).hash == look.hash else { throw changed } },
                        still: { [eyes] in try eyes.still(act, dragging: $0) }, waits: { [eyes] in try eyes.waits() }, restMs: look.json["end"] == nil && end == nil ? 0 : dropRestMs, comes: (eyes.comes(act), end))
    }
  }
  var types: [Int] { record.all.map { $0["type"] as! Int } }
  func places(_ type: Int) -> [CGPoint] { record.all.filter { $0["type"] as? Int == type }.map { CGPoint(x: $0["x"] as! Double, y: $0["y"] as! Double) } }
}

func hiddenCases(_ out: inout [String: Bool]) {
  let folder = FileManager.default.temporaryDirectory.appendingPathComponent("hidden-\(UUID().uuidString)")
  try! FileManager.default.createDirectory(at: folder, withIntermediateDirectories: true)
  defer { do { try FileManager.default.removeItem(at: folder) } catch { log("the folder of the trial stays: \(error)") } }
  func hidden() -> Hiding { let h = Hiding(folder); h.hide(); return h }
  func middle(_ n: M.Node) -> CGPoint { CGPoint(x: n.frame!.midX, y: n.frame!.midY) }
  func nodes(_ v: Json) -> [Json] { v["nodes"] as? [Json] ?? [] }

  let open = Hiding(folder), away = hidden()
  // `madeUp` is the last one made, so each list is read before the next screen is.
  madeUp = open.mac.screen; world.places = open.mac.calls
  let dock = open.names("dock"), bar = open.names("menubar"), desk = open.names("desktop")
  madeUp = away.mac.screen; world.places = away.mac.calls
  out["H1 a hidden Dock lists what it lists when it shows"] = dock == ["Calculator", "TextEdit"] && away.names("dock") == dock
  out["H2 so does a hidden menu bar"] = Set(bar) == ["Clock", "Wi-Fi", "Drive"] && away.names("menubar") == bar
  out["H9 the desktop is the same"] = desk == ["note.txt"] && away.names("desktop") == desk
  out["H10 what agents may not touch is not told while it hides"] = !(away.names("dock") + away.names("menubar")).contains { ["SecurityAgent", "Secret icon"].contains($0) } && { () -> Bool in
    try? away.go("dock"); return refusal { _ = try away.find("SecurityAgent") }?.code == .never
  }()

  /// A click as main.swift sends it for a hidden icon; what the program was told, and on what.
  func pressed(_ h: Hiding, _ act: Act) -> (action: String, on: AXUIElement)? {
    guard h.eyes.isHidden(act), let deed = try? Deed(act), (try? h.eyes.look(act)) != nil, let aim = try? h.eyes.aim(nil) else { return nil }
    var got: [(String, AXUIElement)] = [], calls = BehindCalls.macOS
    calls.actions = { _ in [kAXPressAction, kAXShowMenuAction] }; calls.act = { got.append(($1, $0)); return .success }
    calls.read = axValue; calls.frame = axFrame; calls.post = { _, _ in got.append(("event", h.dock.el)) }; calls.asked = { _ in nil }; calls.fresh = { _, _ in }
    let left = try? BehindEngine(calls: calls).send(deed, to: aim, still: { try h.eyes.still(act, dragging: false) }, may: {}, deadlineNs: nowNs() + 2_000_000_000)
    return left == true && got.count == 1 ? got[0] : nil
  }
  for (at, name, icon) in [("dock", "Calculator", away.calculator), ("menubar", "Clock", away.clock)] {
    try? away.go(at)
    let named = (try? away.find(name)).flatMap { v in try? away.act(v, ["verb": "click"]) }.flatMap { pressed(away, $0) }
    out["H4 a hidden icon is pressed by its name, in the \(at)"] = named?.action == kAXPressAction && named?.on == icon.el
    let list = try? away.eyes.see(image: false), n = list.flatMap { nodes($0).firstIndex { $0["name"] as? String == name } } ?? 99
    let number = list.flatMap { v in try? away.act(v, ["verb": "click", "at": ["ref": n]]) }.flatMap { pressed(away, $0) }
    out["H4 and by its number, in the \(at)"] = number?.action == kAXPressAction && number?.on == icon.el
    let right = (try? away.find(name)).flatMap { v in try? away.act(v, ["verb": "click", "button": "right"]) }.flatMap { pressed(away, $0) }
    out["H5 a right click asks for its menu, in the \(at)"] = right?.action == kAXShowMenuAction && right?.on == icon.el
  }
  out["H4 no pointer moved for it"] = away.record.all.isEmpty
  out["H4 listed while it shows, pressed after it hid, and refused once it moved along the Dock"] = { () -> Bool in
    let h = Hiding(folder); try? h.go("dock")
    guard let v = try? h.eyes.see(image: false), let act = try? h.act(v, ["verb": "click"]), let shown = try? h.eyes.look(act) else { return false }
    h.hide()
    guard let gone = try? h.eyes.look(act), pressed(h, act)?.on == h.calculator.el else { return false }
    h.calculator.frame = h.calculator.frame!.offsetBy(dx: 70, dy: 0)
    return shown.at != nil && gone.at == nil && shown.hash == gone.hash && shown.json["spot"] as? String == gone.json["spot"] as? String
      && refusal { _ = try h.eyes.look(act) }?.code == .changed
  }()
  out["H5 what is in the menu it opened can be pressed"] = { () -> Bool in
    let h = hidden(); try? h.go("dock")
    let menu = h.mac.add(kAXMenuRole, "", CGRect(x: 110, y: 700, width: 150, height: 100), in: h.calculator); _ = h.mac.add(kAXMenuItemRole, "Options", CGRect(x: 110, y: 700, width: 150, height: 30), in: menu)
    return (try? h.eyes.look(h.act(h.find("Options"), ["verb": "click"])))?.at == CGPoint(x: 185, y: 715)
  }()

  // The real pointer.
  for (at, name) in [("dock", "Calculator"), ("menubar", "Clock")] {
    let h = hidden(); try? h.go(at)
    let act = try? h.act(h.find(name), ["verb": "hover"]), e = act.map(h.byPointer) ?? changed, icon = at == "dock" ? h.calculator : h.clock
    let edge = CGPoint(x: icon.frame!.midX, y: at == "dock" ? 899 : 0)
    out["H6 hovering brings the \(at) out at its edge and then goes to the icon"] = e == nil && h.places(5).first == edge && h.places(5).last == middle(icon) && h.mac.whole.contains(icon.frame!) && Set(h.types) == [5]
  }
  let twice = hidden(); try? twice.go("dock")
  let double = (try? twice.act(twice.find("Calculator"), ["verb": "click", "count": 2])).map(twice.byPointer) ?? changed
  out["H6 a double click goes to the icon where it is then"] = double == nil && twice.places(1) == [middle(twice.calculator), middle(twice.calculator)]

  func drop(_ h: Hiding) -> Refused? {
    try? h.go("desktop")
    guard let act = try? h.act(h.find("note.txt", to: ["name": "TextEdit"]), ["verb": "drag", "to": ["ref": 1]]) else { return notReadable }
    return h.byPointer(act)
  }
  let moved = hidden(); moved.shift = 35
  let was = middle(moved.editor), e = drop(moved)
  out["H6 a drag waits at the edge and is let go on the icon where it is now"] = e == nil && moved.look?.to == nil && moved.places(1) == [CGPoint(x: 1032, y: 132)] && moved.places(6).contains(CGPoint(x: was.x, y: 899)) && moved.places(2) == [middle(moved.editor)] && middle(moved.editor).x == was.x + 35
  // The picture of what is dragged lies on the icon, so macOS names that one there.
  let carried = hidden(); var picture: M.Node?
  carried.during = { e in
    guard e.type == .leftMouseDragged else { return }
    let f = CGRect(x: e.location.x - 40, y: e.location.y - 80, width: 80, height: 90)
    if picture == nil { picture = carried.mac.add(kAXWindowRole, "", f, in: carried.mac.app(M.other)); carried.mac.windows.insert(carried.mac.windows[0], at: 0) }
    picture!.frame = f; carried.mac.above = picture; carried.mac.windows[0] = carried.mac.window(77, M.other, "", f, layer: Int(CGWindowLevelForKey(.draggingWindow)))
  }
  out["H6 also under the picture of what is dragged"] = drop(carried) == nil && carried.places(2) == [middle(carried.editor)]
  let late = hidden(); late.comes = false
  let refused = drop(late), times = late.record.all.compactMap { $0["ms"] as? Double }
  out["H7 a Dock that does not come out: refused in one sentence, and let go at the start"] = refused?.code == .badInput && refused?.message == "The Dock is hidden and did not come out, so nothing was done there."
    && late.places(2) == [CGPoint(x: 1032, y: 132)] && late.types.last == 2 && times.last! - times.first! < 4_000
  let stuck = hidden(); stuck.comes = false; try? stuck.go("menubar")
  let none = (try? stuck.act(stuck.find("Clock"), ["verb": "click", "count": 2])).map(stuck.byPointer) ?? nil
  out["H7 nor is anything pressed in a menu bar that stays away"] = none?.message == "The menu bar is hidden and did not come out, so nothing was done there." && Set(stuck.types) == [5]
  let covered = hidden()
  covered.during = { e in
    if e.type == .leftMouseDragged, e.location.y >= 899, covered.mac.windows.count == 1 { covered.mac.windows.insert(covered.mac.window(90, M.never, "", CGRect(x: 100, y: 700, width: 800, height: 200), layer: 1_000), at: 0) }
  }
  out["H7 what agents may not touch over the Dock that came out: let go at the start"] = drop(covered)?.code == .changed && covered.places(2) == [CGPoint(x: 1032, y: 132)]

  // No press where nothing is.
  let beside = hidden()
  beside.note.frame = CGRect(x: 1300, y: 100, width: 64, height: 64)
  let banner = beside.mac.add(kAXWindowRole, "", beside.mac.whole, in: beside.mac.app(M.bell), [kAXSubroleAttribute: kAXSystemDialogSubrole as CFString])
  beside.mac.app(M.bell).more[kAXWindowsAttribute] = [banner.el] as CFArray
  _ = beside.mac.add(kAXButtonRole, "Close", CGRect(x: 1300, y: 40, width: 80, height: 30), in: banner); _ = beside.mac.add(kAXButtonRole, "Reply", CGRect(x: 1000, y: 40, width: 80, height: 30), in: banner)
  out["H9 a notification is listed as before, and only what is on the display"] = beside.names("notifications") == ["Reply"]
  for (at, name) in [("dock", "Calculator"), ("menubar", "Clock"), ("desktop", "note.txt"), ("notifications", "Close")] {
    try? beside.go(at)
    let act = (try? beside.find(name)).flatMap { v in try? beside.act(v, ["verb": "click"]) }, look = act.flatMap { try? beside.eyes.look($0) }
    if at == "desktop" || at == "notifications" { out["H8 what lies beside the display is no target, in the \(at)"] = act == nil; continue }
    let e = act.flatMap { act in refusal { try beside.hands.perform(act, at: look?.at, to: nil, run: beside.brake.run(ms: 5_000), again: {}, still: { _ in }) } }
    out["H8 a place beside the display never becomes a press, in the \(at)"] = look != nil && look?.at == nil && e?.code == .changed
  }
  out["H8 and nothing went out"] = beside.record.all.isEmpty

  let main = Display(id: 1, frame: CGRect(x: 0, y: 0, width: 1200, height: 900), pxW: 1200, pxH: 900), left = Display(id: 2, frame: CGRect(x: -1000, y: 100, width: 1000, height: 700), pxW: 1000, pxH: 700)
  func edge(_ x: CGFloat, _ y: CGFloat) -> (UInt32, CGPoint)? { nearest(CGRect(x: x, y: y, width: 60, height: 60), [main, left]).map { ($0.display.id, $0.point) } }
  out["H6 the edge is that of the display the place lies beside, on each side"] = [(edge(500, 905), 1, CGPoint(x: 530, y: 899)), (edge(1205, 300), 1, CGPoint(x: 1199, y: 330)), (edge(-1070, 300), 2, CGPoint(x: -1000, y: 330)), (edge(-500, 805), 2, CGPoint(x: -470, y: 799))]
    .allSatisfy { $0.0?.0 == UInt32($0.1) && $0.0?.1 == $0.2 }
  out["H6 a Dock at the side slides across, and is the same one"] = { () -> Bool in
    let h = Hiding(folder); h.dock.frame = CGRect(x: 0, y: 100, width: 80, height: 700)
    for (i, n) in h.dock.kids.enumerated() { n.frame = CGRect(x: 10, y: 110 + CGFloat(i) * 70, width: 60, height: 60) }
    try? h.go("dock")
    guard let v = try? h.eyes.see(image: false), let act = try? h.act(v, ["verb": "hover"]), let a = try? h.eyes.look(act) else { return false }
    for n in [h.dock] + h.dock.kids { n.frame = n.frame!.offsetBy(dx: -85, dy: 0) }
    guard let b = try? h.eyes.look(act) else { return false }
    return a.hash == b.hash && b.at == nil && h.eyes.comes(act)?.edge == CGPoint(x: 0, y: 140)
  }()
}
