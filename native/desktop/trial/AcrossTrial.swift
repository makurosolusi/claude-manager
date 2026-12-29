// A drag from one window into another on a made-up screen: the real eyes, hands and judge, and events that only get written down.
import AppKit

private typealias M = MadeUpZones
private let longMs = 1_200

/// Two windows of two programs, one of Finder, and the desktop behind them.
private final class Stage {
  let mac = MadeUpZones(), eyes = Eyes(Camera())
  let from: M.Node, into: M.Node, folder: M.Node, item: M.Node, box: M.Node, secret: M.Node, tool: M.Node, board: M.Node
  /// What lies in each drawn window.
  private var pages: [CGWindowID: M.Node] = [:]
  static let letter = CGRect(x: 100, y: 100, width: 400, height: 400), target = CGRect(x: 560, y: 100, width: 500, height: 500)

  init() {
    from = mac.add(kAXWindowRole, "Letter", Self.letter, in: mac.app(M.letter))
    into = mac.add(kAXWindowRole, "Mail", Self.target, in: mac.app(M.drive))
    folder = mac.add(kAXWindowRole, "Programs", CGRect(x: 100, y: 550, width: 300, height: 250), in: mac.app(M.finder))
    item = mac.add(kAXImageRole, "Report.txt", CGRect(x: 120, y: 160, width: 60, height: 60), in: from)
    _ = mac.add(kAXImageRole, "Notes.txt", CGRect(x: 220, y: 160, width: 60, height: 60), in: from)
    box = mac.add(kAXButtonRole, "Attachments", CGRect(x: 700, y: 400, width: 200, height: 80), in: into)
    secret = mac.add(kAXTextFieldRole, "Password", CGRect(x: 700, y: 540, width: 200, height: 24), in: into, [kAXSubroleAttribute: kAXSecureTextFieldSubrole as CFString])
    tool = mac.add(kAXImageRole, "Tool", CGRect(x: 130, y: 620, width: 60, height: 60), in: folder, [kAXURLAttribute: URL(fileURLWithPath: "/Applications/Tool.app") as CFURL])
    _ = mac.add(kAXImageRole, "Paper", CGRect(x: 220, y: 620, width: 60, height: 60), in: folder, [kAXURLAttribute: URL(fileURLWithPath: "/tmp/Paper.txt") as CFURL])
    board = mac.add(kAXGroupRole, "", mac.whole, in: mac.add(kAXScrollAreaRole, "", mac.whole, in: mac.app(M.finder)))
    _ = mac.add(kAXImageRole, "Old", CGRect(x: 1100, y: 700, width: 64, height: 64), in: board)
    mac.disk["Tool.app"] = OnDisk(folder: false, app: "Tool", bundleId: "com.example.tool", file: "Tool")
    for (pid, page) in [(M.letter, from), (M.drive, into), (M.finder, folder)] { mac.app(pid).more[kAXFocusedWindowAttribute] = page.el; mac.app(pid).more[kAXWindowsAttribute] = [page.el] as CFArray }
    pages = [10: from, 20: into, 30: folder]
    mac.windows = [mac.window(10, M.letter, "Letter", from.frame!), mac.window(20, M.drive, "Mail", into.frame!), mac.window(30, M.finder, "Programs", folder.frame!)]
    var screen = mac.screen, calls = mac.calls
    screen.hit = { [unowned self] in hit($0) }
    calls.free = { $0.frame }; calls.category = { $0 == M.drive ? "public.app-category.productivity" : nil }
    madeUp = screen; world.places = calls
  }
  /// The topmost window at a point, and the smallest thing in it.
  private func hit(_ p: CGPoint) -> AXUIElement? {
    func deepest(_ n: M.Node) -> M.Node { n.kids.first { $0.frame?.contains(p) == true }.map(deepest) ?? n }
    let top = mac.windows.first { $0.frame.contains(p) }
    return top.map { $0.id }.map { pages[$0].map(deepest)?.el ?? mac.app(top!.pid).el } ?? deepest(board).el
  }
  /// The window of `into`, at another place.
  func move(_ to: CGRect) {
    let by = CGPoint(x: to.minX - into.frame!.minX, y: to.minY - into.frame!.minY)
    into.frame = to; for k in into.kids { k.frame = k.frame?.offsetBy(dx: by.x, dy: by.y) }
    mac.windows[mac.windows.firstIndex { $0.id == 20 }!] = mac.window(20, M.drive, "Mail", to)
  }
  /// A window of another program in front of all.
  func cover(_ at: CGRect, _ pid: pid_t = M.other, layer: Int = 0) { mac.windows.insert(mac.window(40, pid, "", at, layer: layer), at: 0) }

  private static func on(_ pid: pid_t, _ id: CGWindowID, _ zone: Zone? = nil) -> Json { On(zone: zone, pid: pid, windowId: id).json }
  static let mail = on(M.drive, 20), programs = on(M.finder, 30), own = on(M.letter, 10), never = on(M.never, 50), desktop = on(M.finder, 0, .desktop)
  func find(_ to: Json, on: Json = Stage.mail, _ name: String = "Report.txt") throws -> Json {
    try eyes.find(Wish(["named": ["name": name] as Json, "to": to, "toOn": on, "wait": 0, "scroll": false] as Json)) {}
  }
  func act(_ found: Json, _ more: Json = [:]) throws -> Act {
    try Act((["verb": "drag", "snap": (found["snap"] as? Json)?["id"] as? String ?? "", "at": ["ref": 0], "to": ["ref": 1]] as Json).merging(more) { $1 })
  }
  func probe(_ to: Json, on: Json = Stage.mail) throws -> Look { try eyes.look(act(find(to, on: on))) }
}
private func nodes(_ v: Json?) -> [Json] { (v?["snap"] as? Json)?["nodes"] as? [Json] ?? [] }
private let byName: Json = ["name": "Attachments"], middle: Json = ["middle": true]

/// The whole way of one drag, as main.swift goes it.
private final class Way {
  let stage: Stage, brake = Brake(), record = Recorder(), held: Held
  var during: (_ n: Int) -> Void = { _ in }, resting: () -> Void = {}
  private(set) var look: Look?, watch: CrossingWatch?, moves = 0
  lazy var hands = Hands(brake: brake, held: held, renew: { false }) { [unowned self] e in
    record.add(e); brake.handle(e.type, e)
    if e.type == .leftMouseDragged { moves += 1; during(moves) }
  }
  init(_ stage: Stage, _ folder: URL) { self.stage = stage; held = Held(folder: folder); brake.onOwner = { [unowned self] _ in hands.release() } }

  func go(_ to: Json = byName, _ more: Json = [:]) -> String {
    code {
      let act = try stage.act(stage.find(to), more), look = try stage.eyes.look(act)
      self.look = look
      try hands.perform(act, at: look.at, to: look.to, run: brake.run(ms: 8_000), again: { [self] in
        let front = try DropEnd.front(On(zone: nil, pid: M.drive, windowId: 20))
        let calls = WitnessCalls(windows: { windows() }, role: { [stage] in $0 == stage.item.el && stage.item.frame == nil ? (.invalidUIElement, nil) : (.success, axValue($0, kAXRoleAttribute) as? String) },
                                 keys: { .nobody }, newest: { _ in }, tiles: { _, _ in Tiles(width: 160, height: 100, parts: []) }, pointer: { nil }, active: { nil })
        watch = try CrossingWatch(start: stage.item.el, in: 10, end: front, drop: Element(stage.box.el)!, at: look.to!, calls: calls) {}
        guard try stage.eyes.look(act).hash == look.hash else { throw changed }
      }, still: { [stage] in try stage.eyes.still(act, dragging: $0) }, waits: { [self] in resting(); try stage.eyes.waits() }, restMs: look.json["end"] == nil ? 0 : dropRestMs)
    }
  }
  var types: [Int] { record.all.map { $0["type"] as! Int } }
  var last: CGPoint? { record.all.last.map { CGPoint(x: $0["x"] as! Double, y: $0["y"] as! Double) } }
  /// Nothing is pressed any more, and the one release was at this place.
  func letGo(at p: CGPoint?) -> Bool { p != nil && types.last == 2 && types.filter { $0 == 2 }.count == 1 && last == p && !hasNote }
  var hasNote: Bool { FileManager.default.fileExists(atPath: held.file.path) }
}

func acrossTest() -> Never {
  var out: [String: Bool] = [:]
  world.whole = WholeTree(calls: WholeTreeCalls(started: { _ in nil }, chromeLike: { _ in false }, isOn: { _, _ in false }, set: { _, _, _ in .success }))
  world.secureInput = { false }
  let folder = FileManager.default.temporaryDirectory.appendingPathComponent("across-\(UUID().uuidString)")
  try! FileManager.default.createDirectory(at: folder, withIntermediateDirectories: true)

  findCases(&out); refusedCases(&out); opensCases(&out); partCases(&out); dragCases(&out, folder); verdictCases(&out, folder)
  do { try FileManager.default.removeItem(at: folder) } catch { log("the folder of the trial stays: \(error)") }
  print(String(decoding: try! JSONSerialization.data(withJSONObject: out, options: .sortedKeys), as: UTF8.self))
  exit(0)
}

private func findCases(_ out: inout [String: Bool]) {
  let s = Stage(), found = try? s.find(byName), look = found.flatMap { f in try? s.eyes.look(s.act(f)) }, end = look?.json["end"] as? Json
  out["1 a place with both ends, start first"] = nodes(found).map { $0["name"] as? String } == ["Report.txt", "Attachments"]
  out["1 the probe names the window of the end and its category"] = integer(end?["pid"]) == Int(M.drive) && integer(end?["windowId"]) == 20 && end?["app"] as? String == "Drive" && end?["bundleId"] as? String == "com.example.drive" && end?["title"] as? String == "Mail"
    && look?.json["category"] as? String == "public.app-category.productivity" && integer(look?.json["pid"]) == Int(M.letter)
  out["1 it begins and ends in the middle of the two"] = look?.at == CGPoint(x: 150, y: 190) && look?.to == CGPoint(x: 800, y: 440)
  out["1 one drag has the same hash and spot in each look, another end has another spot"] = { () -> Bool in
    guard let look, let act = found.flatMap({ try? s.act($0) }), let twice = try? s.eyes.look(act), let again = try? s.probe(byName), let other = try? s.probe(middle) else { return false }
    let spots = [look, twice, again, other].map { $0.json["spot"] as? String }
    return twice.hash == look.hash && spots[0] == spots[1] && spots[0] == spots[2] && spots[0] != spots[3]
  }()
  out["1 the hash covers the end: its window with another name is another end"] = { () -> Bool in
    guard let act = try? s.act(s.find(byName)), let a = try? s.eyes.look(act) else { return false }
    s.into.more[kAXTitleAttribute] = "Payroll" as CFString; defer { s.into.more[kAXTitleAttribute] = "Mail" as CFString }
    return (try? s.eyes.look(act)).map { $0.hash != a.hash } == true
  }()
  let missing = refusal { _ = try s.find(["name": "Nowhere"]) }, noStart = refusal { _ = try s.find(byName, "Nowhere") }
  out["1 an end that is not there is told as the end"] = missing?.code == .notFound && missing?.second == true && noStart?.code == .notFound && noStart?.second == false
  out["1 an end that moved before the press is refused"] = { () -> Bool in
    guard let act = try? s.act(s.find(byName)) else { return false }
    let was = s.box.frame!
    s.box.frame = was.offsetBy(dx: 0, dy: -60); let thing = refusal { _ = try s.eyes.look(act) }; s.box.frame = was
    s.move(Stage.target.offsetBy(dx: 40, dy: 0)); let window = refusal { _ = try s.eyes.look(act) }; s.move(Stage.target)
    s.mac.gone = [M.drive]; let gone = refusal { _ = try s.eyes.look(act) }; s.mac.gone = []
    return [thing, window, gone].allSatisfy { $0?.code == .changed } && (try? s.eyes.look(act)) != nil
  }()
  s.eyes.pin = Pin(pid: M.letter, windowId: 10)
  out["1 it works only in front"] = refusal { _ = try s.find(byName) }?.message == frontOnly.message
  s.eyes.pin = nil

  let own = try? s.probe(["name": "Notes.txt"], on: Stage.own)
  out["10 both ends in one window: no other end is told"] = own != nil && own?.json["end"] == nil && own?.json["category"] == nil && own?.to == CGPoint(x: 250, y: 190)

  let desk = try? s.probe(middle, on: Stage.desktop), deskEnd = desk?.json["end"] as? Json
  out["1 the desktop can be the end, where nothing lies"] = integer(deskEnd?["windowId"]) == 0 && deskEnd?["bundleId"] as? String == Zone.desktop.bundleId
    && desk?.to.map { p in !s.mac.windows.contains { $0.frame.contains(p) } && !CGRect(x: 1100, y: 700, width: 64, height: 64).contains(p) } == true

  s.move(CGRect(x: 300, y: 100, width: 400, height: 400))
  let half = try? s.probe(middle)
  out["2 half covered: the middle of what is free, below the title bar"] = half?.to == CGPoint(x: 600, y: 314)
  s.cover(CGRect(x: 520, y: 200, width: 60, height: 60))
  out["2 a third window over it counts too"] = (try? s.probe(middle))?.to.map { p in !s.mac.windows.filter { $0.id != 20 }.contains { $0.frame.contains(p) } && s.into.frame!.contains(p) } == true
  s.mac.windows.removeFirst(); s.move(CGRect(x: 120, y: 120, width: 300, height: 300))
  let whole = refusal { _ = try s.find(middle) }
  out["2 wholly covered: refused as covered, at the end"] = whole?.code == .covered && whole?.second == true
  s.move(Stage.target); s.cover(s.box.frame!.insetBy(dx: -5, dy: -5))
  out["2 a named end that is covered is refused as covered"] = refusal { _ = try s.find(byName) }?.code == .covered
}

private func refusedCases(_ out: inout [String: Bool]) {
  let s = Stage(), field = try? s.probe(["name": "Password"])
  out["3 a password field at the end is told as one"] = field?.secure == true && (field?.json["to"] as? Json)?["secure"] as? Bool == true && (try? s.probe(byName))?.secure == false
  let page = s.mac.add(kAXWindowRole, "Allow", CGRect(x: 600, y: 620, width: 300, height: 200), in: s.mac.app(M.never))
  s.mac.app(M.never).more[kAXWindowsAttribute] = [page.el] as CFArray
  s.mac.windows.append(s.mac.window(50, M.never, "Allow", page.frame!))
  let never = [middle, byName].map { to in refusal { _ = try s.find(to, on: Stage.never) } }
  out["3 a program agents may not touch is no end"] = never.allSatisfy { $0?.code == .never }
  s.cover(s.box.frame!, M.never)
  let over = refusal { _ = try s.find(byName) }
  out["3 nor is what lies under such a window"] = over != nil && [.never, .covered].contains(over!.code)
}

private func opensCases(_ out: inout [String: Bool]) {
  let s = Stage(), tool = (try? s.probe(["name": "Tool"], on: Stage.programs))?.json, opens = tool?["opens"] as? Json
  out["let go on a program's icon: the program is told"] = opens?["kind"] as? String == "program" && opens?["app"] as? String == "Tool" && opens?["bundleId"] as? String == "com.example.tool" && tool?["end"] != nil
  let paper = try? s.probe(["name": "Paper"], on: Stage.programs)
  out["let go on a file: nothing opens"] = paper != nil && paper?.json["opens"] == nil
  s.mac.disk["Tool.app"] = OnDisk(folder: false, app: "", bundleId: "", file: "")
  let unread = (try? s.probe(["name": "Tool"], on: Stage.programs))?.json["opens"] as? Json
  out["a program that cannot be read is still one"] = unread?["kind"] as? String == "program" && unread?["app"] as? String == "Tool" && unread?["bundleId"] == nil
  s.mac.disk["Tool.app"] = OnDisk(folder: false, app: "SecurityAgent", bundleId: "com.apple.SecurityAgent", file: "SecurityAgent")
  out["3 the icon of a program agents may not touch is refused"] = refusal { _ = try s.probe(["name": "Tool"], on: Stage.programs) }?.code == .never
  s.mac.disk["Tool.app"] = OnDisk(folder: false, app: "Tool", bundleId: "com.example.tool", file: "Tool")
  s.mac.front = M.finder; s.mac.windows.sort { a, _ in a.id == 30 }
  let inside = try? s.eyes.look(s.act(s.find(["name": "Tool"], on: Stage.programs, "Paper"))).json
  out["inside one window of Finder too"] = (inside?["opens"] as? Json)?["bundleId"] as? String == "com.example.tool" && inside?["end"] == nil
}

private func partCases(_ out: inout [String: Bool]) {
  let all = CGRect(x: 0, y: 0, width: 100, height: 100)
  out["2 the largest free part"] = freePart(of: all, minus: []) == all && freePart(of: all, minus: [all]) == nil && freePart(of: all, minus: [CGRect(x: 0, y: 0, width: 60, height: 100)]) == CGRect(x: 60, y: 0, width: 40, height: 100)
    && freePart(of: all, minus: [CGRect(x: 0, y: 40, width: 100, height: 10)]) == CGRect(x: 0, y: 50, width: 100, height: 50) && freePart(of: all, minus: [CGRect(x: 10, y: 0, width: 90, height: 100)]) == nil
}

private func dragCases(_ out: inout [String: Bool], _ folder: URL) {
  let plain = Way(Stage(), folder), c = plain.go(), times = plain.record.all.map { $0["ms"] as! Double }
  out["6 the way there: one press at the start, one release over the end"] = c == "ok" && Array(plain.types.prefix(2)) == [5, 1] && plain.letGo(at: plain.look?.to)
  out["6 it rests over the end before letting go"] = times.count > 2 && times[times.count - 1] - times[times.count - 2] >= Double(dropRestMs)
  let waits = Way(Stage(), folder), w = waits.go(byName, ["pauseMs": 300]), t = waits.record.all.map { $0["ms"] as! Double }
  out["6 a pause adds to the rest"] = w == "ok" && t[t.count - 1] - t[t.count - 2] >= Double(dropRestMs + 300)

  /// What happens on the way, and once more while it rests over the end.
  let events: [(name: String, code: String, it: (Way) -> Void)] = [
    ("4 the window of the end moves", "changed", { $0.stage.move(Stage.target.offsetBy(dx: 90, dy: 0)) }),
    ("4 the window of the end closes", "changed", { $0.stage.mac.windows.removeAll { $0.id == 20 } }),
    ("5 another window comes over the end", "changed", { $0.stage.cover(CGRect(x: 750, y: 400, width: 300, height: 200)) }),
    ("5 one that agents may not touch comes over the end", "changed", { $0.stage.cover(CGRect(x: 750, y: 400, width: 300, height: 200), M.never, layer: 1_000) }),
    ("5 the window of the start comes over the end", "changed", { $0.stage.mac.windows[0] = $0.stage.mac.window(10, M.letter, "Letter", CGRect(x: 100, y: 100, width: 900, height: 500)) }),
    ("8 Stop", "stopped", { $0.brake.set(stopped: true) }),
    ("8 the owner's hand", "paused", { $0.brake.handle(.mouseMoved, moved()) })]
  for e in events {
    for resting in [false, true] {
      let way = Way(Stage(), folder); var isOver = false
      func happen() { if !isOver { isOver = true; e.it(way) } }
      if resting { way.resting = happen } else { way.during = { if $0 == 12 { happen() } } }
      let c = way.go()
      out["\(e.name)\(resting ? " while it rests" : ""): let go at the start, not \(c)"] = isOver && c == e.code && way.letGo(at: way.look?.at)
    }
  }
  let beside = Way(Stage(), folder)
  beside.during = { if $0 == 12 { beside.stage.cover(CGRect(x: 0, y: 850, width: 100, height: 50)) } }
  out["5 a window that comes up elsewhere ends nothing"] = beside.go() == "ok" && beside.letGo(at: beside.look?.to)
  let carried = Way(Stage(), folder)
  carried.during = { if $0 == 12 { carried.stage.cover(CGRect(x: 600, y: 300, width: 400, height: 250), M.dock, layer: Int(CGWindowLevelForKey(.draggingWindow))) } }
  out["5 nor does the picture of what is dragged"] = carried.go() == "ok" && carried.letGo(at: carried.look?.to)

  let early = Way(Stage(), folder)
  let act = try! early.stage.act(early.stage.find(byName))
  _ = try! early.stage.eyes.look(act)
  early.stage.cover(CGRect(x: 750, y: 400, width: 300, height: 200))
  out["5 what came over the end before the press lets nothing be pressed"] = code { try early.hands.perform(act, at: CGPoint(x: 150, y: 190), to: CGPoint(x: 800, y: 440), run: early.brake.run(ms: 5_000), again: {}, still: { try early.stage.eyes.still(act, dragging: $0) }) } == "changed" && !early.types.contains(1)

  // The helper ends with the button down: what it had written is what the next one reads.
  let killed = Way(Stage(), folder), next = Recorder(); var note: Data?
  killed.during = { if $0 == 12 { note = try? Data(contentsOf: killed.held.file) } }
  _ = killed.go()
  try! note!.write(to: killed.held.file); killed.held.releaseLeftover(post: next.add)
  out["9 a killed helper: the next one lets go at the start"] = next.all.last?["type"] as? Int == 2 && next.all.last?["x"] as? Double == 150 && next.all.last?["y"] as? Double == 190 && !killed.hasNote
}

private func verdictCases(_ out: inout [String: Bool], _ folder: URL) {
  func after(_ then: (Stage) -> Void) -> (Verdict?, ms: Int) {
    let way = Way(Stage(), folder)
    guard way.go() == "ok", let watch = way.watch else { return (nil, 0) }
    then(way.stage)
    let began = nowNs(), verdict = try? watch.verdict(Ledgers())
    return (verdict, Int((nowNs() - began) / 1_000_000))
  }
  func arrive(_ s: Stage) { _ = s.mac.add(kAXImageRole, "Report.txt", CGRect(x: 710, y: 410, width: 40, height: 40), in: s.box) }
  let there = after(arrive), gone = after { $0.item.frame = nil }, nothing = after { _ in }
  out["6 it arrives in the other window: done"] = there.0 == .done(.arrived)
  out["6 it is gone from the start: done"] = gone.0 == .done(.targetGone)
  out["7 nothing answers: sent, after a full look, not \(String(describing: nothing.0))"] = nothing.0 == .sent && nothing.ms >= longMs
  // It hangs there for half a second and flies back.
  out["7 it shows there and flies back: sent"] = after { s in arrive(s); DispatchQueue.global().asyncAfter(deadline: .now() + 0.5) { s.box.kids = [] } }.0 == .sent
  out["7 a message comes up: sent"] = after { s in s.mac.windows.insert(s.mac.window(21, M.drive, "", CGRect(x: 700, y: 200, width: 200, height: 100)), at: 0) }.0 == .sent
}
