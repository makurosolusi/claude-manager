// Only for test/desktop.helper.test.ts, compiled with -D CM_TRIAL into a folder of its own; scripts/build.desktop.ts never
// sees this file. It must stay harmless on the owner's Mac: no event is posted, no tap made, no permission asked, no
// picture taken and no window shown, even when the shell that runs the tests happens to have the permissions.
import AppKit

/// The test proves that the shipped program does not contain it. Over 15 letters, since Swift hides shorter texts in the code.
let trialMarker = "CM_TRIAL_BUILD_NEVER_SHIPPED"

func trialMain() -> Never {
  let args = CommandLine.arguments
  switch args.dropFirst().first {
  case "\(trialMarker)-self": selfTest()
  case "\(trialMarker)-card" where args.count == 3: drawCards(URL(fileURLWithPath: args[2]))
  case "\(trialMarker)-serve" where args.count == 4: trialServe(path: args[2], peer: args[3])
  default: log("unknown trial"); exit(64)
  }
}

// MARK: the real program with a pretended Mac

/// The test switches states by creating files beside the socket.
private func trialServe(path: String, peer: String) -> Never {
  let folder = URL(fileURLWithPath: path).deletingLastPathComponent()
  func flag(_ name: String) -> Bool { FileManager.default.fileExists(atPath: folder.appendingPathComponent(name).path) }
  let record = Recorder(file: folder.appendingPathComponent("posted.jsonl"))
  if peer != "real" { world.allowed = { fd in
    var pid: pid_t = 0, size = socklen_t(MemoryLayout<pid_t>.size)
    return getsockopt(fd, SOL_LOCAL, LOCAL_PEERPID, &pid, &size) == 0 && pid == pid_t(peer)
  } }
  var brake: Brake?
  world.post = { record.add($0); if !flag("blind") { brake?.handle($0.type, $0) } } // as the tap would see it
  world.secureInput = { false }
  world.locked = { flag("locked") }
  world.brakeReady = { _, _ in !flag("no-tap") }
  // False under no-tap: a true one would let a question open its window. The seconds are noted, one line each.
  var renewed = ""
  world.brakeAnew = { renewed += "\($1)\n"; return FileManager.default.createFile(atPath: folder.appendingPathComponent("renewed").path, contents: Data(renewed.utf8)) && !flag("no-tap") }
  world.ax = { !flag("no-ax") }
  world.screen = { _ in !flag("no-screen") }
  world.ask = { _ in FileManager.default.createFile(atPath: folder.appendingPathComponent("asked").path, contents: nil) }
  world.eyes = { FakeEyes($0, folder, flag) }
  world.lingerSeconds = 1

  // The owner's hand: SIGUSR1 moves the mouse, SIGUSR2 presses Esc.
  let hands = [SIGUSR1, SIGUSR2].map { s -> DispatchSourceSignal in
    signal(s, SIG_IGN)
    let source = DispatchSource.makeSignalSource(signal: s, queue: .global())
    source.setEventHandler { s == SIGUSR1 ? brake?.handle(.mouseMoved, moved()) : brake?.handle(.keyDown, CGEvent(keyboardEventSource: nil, virtualKey: CGKeyCode(escKey), keyDown: true)!) }
    source.resume()
    return source
  }
  // The test connects as soon as it sees the socket's name, so that name must appear only once somebody listens.
  let fd = socket(AF_UNIX, SOCK_STREAM, 0), early = folder.appendingPathComponent("new").path
  var a = sockaddr_un(); a.sun_family = sa_family_t(AF_UNIX)
  withUnsafeMutableBytes(of: &a.sun_path) { to in early.utf8CString.withUnsafeBytes { to.copyMemory(from: UnsafeRawBufferPointer(rebasing: $0.prefix(to.count - 1))) } }
  unlink(early)
  let bound = withUnsafePointer(to: &a) { $0.withMemoryRebound(to: sockaddr.self, capacity: 1) { bind(fd, $0, socklen_t(MemoryLayout<sockaddr_un>.size)) } }
  guard bound == 0, listen(fd, 8) == 0, rename(early, path) == 0 else { log("no trial socket (errno \(errno))"); exit(71) }
  withExtendedLifetime(hands) { serve(fd, folder: folder) { brake = $0.brake } }
}

/// Pid 0 is the hardware. An event made by a program carries that program's pid by itself, so our own ones need no help here.
private func moved(dx: Int64 = 3, dy: Int64 = 0, to p: CGPoint = CGPoint(x: 5, y: 5), pid: Int64 = 0, marked: Bool = false, _ type: CGEventType = .mouseMoved) -> CGEvent {
  let e = CGEvent(mouseEventSource: nil, mouseType: type, mouseCursorPosition: p, mouseButton: .left)!
  e.setIntegerValueField(.eventSourceUnixProcessID, value: pid)
  if marked { e.setIntegerValueField(.eventSourceUserData, value: ourMark) }
  e.setIntegerValueField(.mouseEventDeltaX, value: dx); e.setIntegerValueField(.mouseEventDeltaY, value: dy)
  return e
}

/// Writes down what would have been sent.
private final class Recorder {
  private(set) var all: [Json] = []
  private let file: URL?, lock = NSLock()
  init(file: URL? = nil) { self.file = file }
  func add(_ e: CGEvent) {
    var v: Json = ["type": Int(e.type.rawValue), "x": Double(e.location.x), "y": Double(e.location.y), "mark": e.getIntegerValueField(.eventSourceUserData) == ourMark,
                   "clicks": Int(e.getIntegerValueField(.mouseEventClickState)), "flags": Int(e.flags.rawValue)]
    if e.type == .keyDown || e.type == .keyUp {
      var n = 0, units = [UniChar](repeating: 0, count: 64)
      e.keyboardGetUnicodeString(maxStringLength: 64, actualStringLength: &n, unicodeString: &units)
      v["key"] = Int(e.getIntegerValueField(.keyboardEventKeycode)); v["text"] = String(decoding: units[0..<n], as: UTF16.self)
    }
    if e.type == .scrollWheel { v["dy"] = Int(e.getIntegerValueField(.scrollWheelEventPointDeltaAxis1)) }
    lock.lock(); defer { lock.unlock() }
    all.append(v)
    guard let file, let line = try? JSONSerialization.data(withJSONObject: v) else { return }
    if !FileManager.default.fileExists(atPath: file.path) { FileManager.default.createFile(atPath: file.path, contents: nil) }
    guard let h = try? FileHandle(forWritingTo: file) else { return }
    h.seekToEndOfFile(); h.write(line + Data([10])); try? h.close()
  }
}

private final class FakeEyes: Eyes {
  private let folder: URL, flag: (String) -> Bool
  init(_ camera: Camera, _ folder: URL, _ flag: @escaping (String) -> Bool) { self.folder = folder; self.flag = flag; super.init(camera) }
  /// Holds the end of a connection, so the test can make the next one meanwhile.
  override func forget() {
    super.forget()
    while flag("hold-end") { FileManager.default.createFile(atPath: folder.appendingPathComponent("holding").path, contents: nil); usleep(5_000) }
  }
  override func see(image: Bool) throws -> Json { ["id": "s1", "nodes": [Json]()] }
  override func look(_ act: Act) throws -> Look {
    guard act.snap == "s1" else { throw Refused(.seeFirst, "This picture is not the newest one.") }
    if case let .px(x, y)? = act.at { _ = try pixelPoint(x, y, picture: CGSize(width: 100, height: 100), of: CGRect(x: 0, y: 0, width: 100, height: 100)) }
    return Look(hash: flag("changed") ? "h2" : "h1", json: ["hash": "h1"], secure: flag("secure"), at: CGPoint(x: 100, y: 100), to: CGPoint(x: 300, y: 200))
  }
  override func still(_ act: Act, dragging: Bool) throws { if flag("changed") { throw Refused(.changed, "The screen changed.") } }
}

// MARK: single parts

private func code(_ f: () throws -> Void) -> String { do { try f(); return "ok" } catch let e as Refused { return e.code.rawValue } catch { return "error" } }
private func parsed(_ v: Json) -> String { code { _ = try Act(v) } }

private func selfTest() -> Never {
  var out: Json = [:]
  let folder = FileManager.default.temporaryDirectory.appendingPathComponent("cm-desktop-\(getpid())")
  try! FileManager.default.createDirectory(at: folder, withIntermediateDirectories: true)
  func setup() -> (Brake, Recorder, Hands) { let b = Brake(), r = Recorder(); return (b, r, Hands(brake: b, held: Held(folder: folder), renew: { false }) { r.add($0); b.handle($0.type, $0) }) }
  let p = CGPoint(x: 10, y: 20), q = CGPoint(x: 200, y: 90)

  // Pieces never cut a letter, and put together they are the text.
  let long = String(repeating: "é, 你好, 👨‍👩‍👧 ", count: 120), cut = pieces(long)
  out["pieces"] = cut.map { if case let .text(u, _) = $0 { return String(decoding: u, as: UTF16.self) } else { return "" } }.joined() == long
    && cut.allSatisfy { if case let .text(u, _) = $0 { return u.count <= 20 && !String(decoding: u, as: UTF16.self).contains("\u{FFFD}") } else { return false } }
  out["emoji stays whole"] = pieces(String(repeating: "a", count: 15) + "👨‍👩‍👧").count == 2
  out["many marks"] = pieces("e" + String(repeating: "\u{301}", count: 90)).allSatisfy { if case let .text(u, _) = $0 { return u.count <= 20 } else { return false } }
  out["breaks and tabs are keys"] = pieces("a\r\nb\tc") == [.text([97], characters: 1), .key(36, characters: 2), .text([98], characters: 1), .key(48, characters: 1), .text([99], characters: 1)]

  // Missing, wrong and too much.
  let act: Json = ["verb": "click", "snap": "s", "at": ["ref": 0]]
  func with(_ v: Json) -> Json { act.merging(v) { $1 } }
  out["good acts"] = [act, with(["button": "right", "count": 2]), with(["at": ["px": [1, 2.5]]]), with(["verb": "drag", "to": ["ref": 1]]), with(["verb": "scroll", "dx": 0, "dy": -50]),
                      ["verb": "type", "snap": "s", "text": String(repeating: "👍", count: 2000)], ["verb": "key", "snap": "s", "keys": "cmd+shift+s"]].allSatisfy { parsed($0) == "ok" }
  out["bad acts"] = [[:], with(["verb": "hover"]), with(["snap": 1]), with(["at": ["ref": -1]]), with(["at": ["ref": true]]), with(["at": ["px": [1]]]), with(["at": ["px": ["a", "b"]]]), with(["count": 3]),
                     with(["button": "middle"]), with(["verb": "drag"]), with(["verb": "scroll", "dx": 1]), with(["verb": "scroll", "dx": 0, "dy": 1e9]),
                     ["verb": "type", "snap": "s", "text": ""], ["verb": "type", "snap": "s", "text": String(repeating: "x", count: 2001)], ["verb": "type", "snap": "s", "text": "a\u{1B}b"],
                     ["verb": "type", "snap": "s", "text": "\u{F700}"], ["verb": "key", "snap": "s", "keys": ""], ["verb": "key", "snap": "s", "keys": "cmd+"], ["verb": "key", "snap": "s", "keys": "foo+a"]].allSatisfy { parsed($0) == "bad-input" }
  out["keys"] = parseChord("return")?.code == 36 && parseChord("Escape")?.code == 53 && parseChord("cmd+q")?.flags == .maskCommand && parseChord("arrowdown")?.code == 125
    && parseChord("cmd+shift+enter")?.isPlainEnter == false && parseChord("shift+enter")?.isPlainEnter == true && parseChord("cmd+é") == nil

  // The hands.
  do {
    let (b, r, h) = setup(); var noted = false
    let c = code { try h.perform(try Act(with(["count": 2])), at: p, to: nil, run: b.run(ms: 5000), again: {}, still: { _ in }) }
    out["double click"] = c == "ok" && r.all.map { $0["type"] as! Int } == [5, 1, 2, 1, 2] && r.all.last?["clicks"] as? Int == 2 && r.all.allSatisfy { $0["mark"] as? Bool == true }
    let (b2, r2, _) = setup()
    let h2 = Hands(brake: b2, held: Held(folder: folder), renew: { false }) { e in if e.type == .leftMouseDown { noted = FileManager.default.fileExists(atPath: folder.path + "/held.json") }; r2.add(e); b2.handle(e.type, e) }
    _ = code { try h2.perform(try Act(act), at: p, to: nil, run: b2.run(ms: 5000), again: {}, still: { _ in }) }
    out["note before the press"] = noted && !FileManager.default.fileExists(atPath: folder.path + "/held.json")
  }
  do {
    let (b, r, h) = setup()
    out["changed after the move: no press"] = code { try h.perform(try Act(act), at: p, to: nil, run: b.run(ms: 5000), again: { throw Refused(.changed, "") }, still: { _ in }) } == "changed" && r.all.count == 1
    let (b2, r2, h2) = setup()
    out["changed after the full look: no press"] = code { try h2.perform(try Act(act), at: p, to: nil, run: b2.run(ms: 5000), again: {}, still: { _ in throw Refused(.changed, "") }) } == "changed" && r2.all.map { $0["type"] as! Int } == [5]
    let (b3, r3, h3) = setup()
    let c = code { try h3.perform(try Act(with(["count": 2])), at: p, to: nil, run: b3.run(ms: 5000), again: {}, still: { _ in if r3.all.contains(where: { $0["type"] as? Int == 2 }) { throw Refused(.changed, "") } }) }
    out["changed after the first click: no second"] = c == "changed" && r3.all.map { $0["type"] as! Int } == [5, 1, 2]
  }
  do {
    let b = Brake(), r = Recorder(), none = Held(folder: folder.appendingPathComponent("none"))
    let h = Hands(brake: b, held: none, renew: { false }) { r.add($0); b.handle($0.type, $0) }
    out["no note, no press"] = code { try h.perform(try Act(["verb": "drag", "snap": "s", "at": ["ref": 0], "to": ["ref": 1]]), at: p, to: q, run: b.run(ms: 5000), again: {}, still: { _ in }) } == "helper" && r.all.count == 1 // the move alone is allowed
  }
  do {
    var sees = false, renewed = 0
    let b = Brake(), r = Recorder()
    let h = Hands(brake: b, held: Held(folder: folder), renew: { renewed += 1; sees = true; return true }) { r.add($0); if sees { b.handle($0.type, $0) } }
    out["a blind tap is made anew once"] = code { try h.perform(try Act(act), at: p, to: nil, run: b.run(ms: 5000), again: {}, still: { _ in }) } == "ok" && renewed == 1 && r.all.map { $0["type"] as! Int } == [5, 5, 1, 2]
  }
  do {
    let (b, r, h) = setup(); var asked = 0
    b.onOwner = { _ in h.release() }
    let c = code { try h.perform(try Act(["verb": "drag", "snap": "s", "at": ["ref": 0], "to": ["ref": 1]]), at: p, to: q, run: b.run(ms: 5000), again: {}, still: { _ in asked += 1; if asked == 3 { b.handle(.mouseMoved, moved()) } }) }
    let end = r.all.suffix(2).map { [$0["type"] as! Int, Int($0["x"] as! Double), Int($0["y"] as! Double)] }
    out["the owner moves during a drag: back to its start"] = c == "paused" && end == [[6, 10, 20], [2, 10, 20]] && r.all.filter { $0["type"] as? Int == 2 }.count == 1 && r.all.contains { $0["x"] as! Double > 11 }
  }
  do {
    let (b, r, h) = setup(); let run = b.run(ms: 5000)
    let text = "line one\nline two é", c = code { try h.perform(try Act(["verb": "type", "snap": "s", "text": text]), at: nil, to: nil, run: run, again: {}, still: { _ in }) }
    let downs = r.all.filter { $0["type"] as? Int == 10 }
    out["typing"] = c == "ok" && h.typed == text.unicodeScalars.count && downs.map { $0["key"] as? Int == 36 ? "\n" : $0["text"] as! String }.joined() == text && r.all.count == 1 + 2 * downs.count // the move that proves the brake comes first
    b.handle(.mouseMoved, moved(dx: 0, to: b.seenMoves.at))
    out["a move of nothing is not the owner"] = code { try b.check(run) } == "ok"
    b.handle(.mouseMoved, moved(pid: Int64(getpid()), marked: true))
    out["our own move is not the owner"] = code { try b.check(run) } == "ok"
    b.set(stopped: true)
    out["stopped"] = code { try b.check(run) } == "stopped"
    b.set(stopped: false)
    out["allowed again does not revive an old action"] = code { try b.check(run) } == "helper" && code { try b.check(b.run(ms: 5000)) } == "ok"
    out["too late"] = code { try b.check(Run(epoch: b.run(ms: 0).epoch, deadlineNs: 1)) } == "helper"
    b.set(locked: true); out["locked"] = code { try b.check(b.run(ms: 5000)) } == "locked"
  }

  // What macOS puts into a new event while the owner holds Shift is gone when it leaves.
  let shifted = moved(); shifted.flags = [.maskShift, .maskCommand]
  out["no modifier of the owner"] = stamp(shifted)?.flags == [] && stamp(shifted, flags: .maskControl)?.flags == .maskControl

  // How the pointer got to where it is. A jump is what no movement explains.
  func way(_ events: [CGEvent], from start: CGPoint = CGPoint(x: 500, y: 400)) -> Bool {
    let b = Brake(); b.seed(at: start, screens: [CGRect(x: 0, y: 0, width: 1000, height: 800)])
    for e in events { b.handle(e.type, e) }
    return b.lastJump(by: { _ in true }) != 0
  }
  func at(_ x: CGFloat, _ y: CGFloat) -> CGPoint { CGPoint(x: x, y: y) }
  func down(_ x: CGFloat, _ y: CGFloat) -> CGEvent { moved(dx: 0, to: at(x, y), .leftMouseDown) }
  out["a hand's way is no jump"] = !way([moved(dx: 40, dy: -30, to: at(540, 370)), moved(dx: -200, dy: 9, to: at(340.4, 379.6)), down(340.4, 379.6)])
  out["stopped by the screen's edge is no jump"] = !way([moved(dx: 90, dy: 2, to: at(999.9, 402)), moved(dx: 60, dy: 5, to: at(999.9, 407)), down(999.9, 407)], from: at(960, 400))
  out["put somewhere, then pressed"] = way([moved(dx: 2, to: at(502, 400)), down(300, 300)])
  out["put somewhere, then moved and pressed"] = way([moved(dx: 1, to: at(301, 300)), down(301, 300)])
  out["put at the edge, then moved"] = way([moved(dx: 5, to: at(999.9, 400))])
  do {
    let b = Brake(); b.seed(at: at(500, 400), screens: [])
    let run = b.run(ms: 5000)
    b.handle(.mouseMoved, mouseEvent(.mouseMoved, at(100, 100), source: nil)!) // as the hands make it, pid and mark untouched
    out["our own move: seen, no pause, no jump"] = b.seenMoves == (1, at(100, 100)) && code { try b.check(run) } == "ok" && b.lastJump(by: { $0 == 0 }) == 0
    b.handle(.mouseMoved, moved(dx: 0, to: at(100.4, 100)))
    out["macOS's own move of nothing after ours"] = code { try b.check(run) } == "ok"
    b.handle(.mouseMoved, moved(dx: 2, to: at(102, 100)))
    out["the way goes on from our own move"] = b.lastJump(by: { $0 == 0 }) == 0 && code { try b.check(run) } == "paused"
  }
  for (name, type, pid) in [("move", CGEventType.mouseMoved, Int64(1)), ("press", .rightMouseDown, 1), ("move without a sender", .mouseMoved, 0)] {
    let b = Brake(); b.seed(at: at(500, 400), screens: []); let run = b.run(ms: 5000), from = nowNs()
    b.handle(type, moved(dx: 0, to: at(300, 300), pid: pid, marked: true, type))
    out["a \(name) with a forged mark"] = b.seenMoves.count == 0 && b.lastJump(by: { $0 == 0 }) >= from && code { try b.check(run) } == "paused"
  }
  do {
    // Screen Sharing, played by pid 1: places without a way to them.
    let b = Brake(); b.seed(at: at(500, 400), screens: []); let run = b.run(ms: 5000)
    var s = Settling(); s.start(nowNs() - 650_000_000)
    for i in 1...5 { b.handle(.mouseMoved, moved(dx: 0, to: at(500 - CGFloat(i) * 40, 400), pid: 1)) }
    out["Screen Sharing's moves are the owner's hand"] = code { try b.check(run) } == "paused"
    usleep(100_000)
    b.handle(.leftMouseDown, moved(dx: 0, to: at(300, 400), pid: 1, .leftMouseDown))
    let hand = { (pid: Int64) in pid <= 1 }, press = b.recent(.leftMouseDown)
    out["a click right after them counts"] = b.lastJump(by: hand) == 0 && ownersPress(press, at: at(300, 400), by: hand) && s.allows(pressAt: press[0].ns, lastJump: b.lastJump(by: hand))
    out["the same from another program does not"] = !s.allows(pressAt: press[0].ns, lastJump: b.lastJump(by: { $0 == 0 }))
  }
  do {
    let b = Brake(), run = b.run(ms: 5000); b.handle(.mouseMoved, moved(dx: 0, to: at(300, 300)))
    out["a move of nothing without a last place"] = code { try b.check(run) } == "ok"
  }
  do {
    var s = Settling(); let second: UInt64 = 1_000_000_000
    s.start(10 * second)
    out["a press too early, and in time"] = !s.allows(pressAt: 10 * second + second / 2, lastJump: 0) && s.allows(pressAt: 11 * second, lastJump: 0)
    out["a jump starts the wait anew"] = !s.allows(pressAt: 20 * second, lastJump: 20 * second) && !s.allows(pressAt: 20 * second + second / 2, lastJump: 20 * second) && s.allows(pressAt: 21 * second, lastJump: 20 * second)
  }

  // What may lie over the card: windows as macOS lists them, front to back. The card is 7, at 100,100 and 400 wide, 200 high.
  func win(_ id: Int, _ pid: Int32, _ r: CGRect = CGRect(x: 0, y: 0, width: 2000, height: 1000), alpha: Double = 1, owner: String = "Other") -> Win? {
    Win([kCGWindowNumber as String: id, kCGWindowOwnerPID as String: Int(pid), kCGWindowBounds as String: r.dictionaryRepresentation, kCGWindowAlpha as String: alpha, kCGWindowOwnerName as String: owner])
  }
  func over(_ front: Win?...) -> Bool { isCovered(7, in: (front + [win(7, getpid(), CGRect(x: 100, y: 100, width: 400, height: 200)), win(8, 900)]).compactMap { $0 }, isPointer: { $0 == 88 }) }
  out["a free card"] = !over() && !over(win(1, 900, CGRect(x: 501, y: 100, width: 50, height: 50))) && !over(win(1, 900, alpha: 0)) && !over(win(1, 88)) && !over(win(1, getpid()))
  out["a covered card"] = over(win(1, 900)) && over(win(1, 900, CGRect(x: 499, y: 299, width: 50, height: 50))) && over(win(1, 900, alpha: 0.01)) && over(win(1, 900, owner: "Window Server")) && over(win(1, 88), win(2, 900))
  out["a card that is not on the screen"] = isCovered(7, in: [win(8, 900)!], isPointer: { _ in false })
  var pids = [pid_t](repeating: 0, count: 10_000)
  let n = Int(proc_listallpids(&pids, Int32(pids.count * MemoryLayout<pid_t>.size)))
  out["WindowServer is one program, known by its path"] = pids.prefix(max(0, n)).filter(isWindowServer).count == 1

  // The same element, in a new look and after its window moved; then another one.
  let w1 = CGRect(x: 100.1, y: 50, width: 800, height: 600), w2 = w1.offsetBy(dx: 33.3, dy: -7), button = CGRect(x: 120.6, y: 80, width: 60, height: 20)
  func spot(_ window: CGWindowID, _ w: CGRect, _ f: CGRect?, role: String = "AXButton") -> String { spotOf(window: window, w, role: role, subrole: "", frame: f) }
  let mine = spot(5, w1, button)
  out["same spot"] = mine == spot(5, w1, button) && mine == spot(5, w2, button.offsetBy(dx: 33.3, dy: -7)) && mine.range(of: "^[0-9a-f]{16}$", options: .regularExpression) != nil
  out["another spot"] = Set([mine, spot(6, w1, button), spot(5, w1, button.offsetBy(dx: 1, dy: 0)), spot(5, w1, button, role: "AXLink"), spot(5, w1, nil), spot(5, w1, CGRect(x: 1e300, y: 0, width: 1, height: 1))]).count == 6

  let fields = SecureFields(), asked: [pid_t] = [-1]
  fields.search(asked, within: .zero)
  out["password fields belong to their programs"] = !fields.isDue(asked) && fields.isDue([-2])

  // Whose press it was.
  func press(_ pid: Int64, ours: Bool = false, at: CGPoint = p) -> Brake.Press { .init(type: .leftMouseUp, at: at, ns: nowNs(), pid: pid, ours: ours) }
  out["the owner's press"] = ownersPress([press(0)], at: p) && ownersPress([press(0)], at: nil)
  out["other presses"] = ![[], [press(Int64(getpid()))], [press(Int64(getppid()))], [press(1)], [press(-1)], [press(0, ours: true)], [press(0, at: q)], [press(1), press(0)]].contains { ownersPress($0, at: p) }
  out["not the dashboard"] = !signedAsDashboard(Data(count: 32)) && !isDashboard(-1)

  // Pictures and names.
  let c = CGContext(data: nil, width: 100, height: 100, bitsPerComponent: 8, bytesPerRow: 0, space: CGColorSpace(name: CGColorSpace.sRGB)!, bitmapInfo: CGImageAlphaInfo.premultipliedLast.rawValue)!
  c.setFillColor(.white); c.fill(CGRect(x: 0, y: 0, width: 100, height: 100))
  let white = c.makeImage()!, area = CGRect(x: 1000, y: 500, width: 200, height: 200)
  func dark(_ i: CGImage, _ x: Int, _ y: Int) -> Bool { NSBitmapImageRep(cgImage: i).colorAt(x: x, y: y)!.redComponent < 0.1 }
  let some = try! painted(white, of: area, black: [CGRect(x: 1020, y: 520, width: 40, height: 20)]), all = try! painted(white, of: area, black: nil)
  out["black where the field is"] = dark(some, 20, 15) && !dark(some, 20, 60) && !dark(some, 60, 15) && !dark(some, 20, 85)
  out["all black when unknown"] = dark(all, 1, 1) && dark(all, 98, 98)
  out["never"] = isNever(pid: getpid(), owner: "x", title: "") && isNever(pid: 1, owner: "SecurityAgent", title: "") && isNever(pid: 1, owner: "Safari", title: "Mouse & keyboard · claude-manager") && isNever(pid: 1, owner: "Safari", title: "Mouse dan keyboard · claude-manager - Safari")
    && ["Inbox", "Overview · claude-manager", "Mouse & keyboard - Wikipedia"].allSatisfy { !isNever(pid: 1, owner: "Mail", title: $0) }
  out["clean"] = clean(" a\nb\u{202E}c ") == "a b c" && clean(String(repeating: "x", count: 999)).count == 200
  let q1: Json = ["ask": "a", "kind": "ask", "title": "T?", "lang": "id", "until": Date().timeIntervalSince1970 * 1000 + 9000]
  out["questions"] = code { guard try Question(q1).yes == "Ya, sekali ini" else { throw bad("") } } == "ok"
    && [["ask": ""], ["kind": "x"], ["title": 3], ["lang": "fr"], ["until": 5], ["until": "x"]].allSatisfy { v in code { _ = try Question(q1.merging(v) { $1 }) } == "bad-input" }

  // The line under the title, and a card that has to fit the screen.
  let photo = NSBitmapImageRep(cgImage: white).representation(using: .png, properties: [:])!.base64EncodedString()
  func card(_ v: Json, fits: CGFloat = .infinity) -> CardView { CardView(try! Question(q1.merging(["crop": photo]) { $1 }.merging(v) { $1 }), maxHeight: fits) }
  let bare = card([:]), told = card(["detail": " Teks: \n“halo” "]), more = told.detailBox.height + 6
  out["detail under the title"] = told.q.detail == "Teks:  “halo”" && told.detailBox.height > 10 && told.detailBox.minY == told.titleBox.maxY + 6 && told.detailBox.minX == told.titleBox.minX && told.detailBox.width == told.titleBox.width
    && told.frame.height == bare.frame.height + more && told.cropBox == bare.cropBox.offsetBy(dx: 0, dy: more) && told.yesBox == bare.yesBox.offsetBy(dx: 0, dy: more) && told.noBox == bare.noBox.offsetBy(dx: 0, dy: more)
  out["no detail, no change"] = [["detail": 5], ["detail": ""], ["detail": " \n\u{202E} "], ["detail": NSNull()]].map { card($0) }.allSatisfy { $0.q.detail == nil && $0.frame == bare.frame && $0.yesBox == bare.yesBox }
  out["the card says all of it"] = told.accessibilityValue() as? String == "T? Teks:  “halo” Ya, sekali ini / Tidak" && bare.accessibilityValue() as? String == "T? Ya, sekali ini / Tidak"
  let full: Json = ["title": String(repeating: "judul ", count: 100), "detail": String(repeating: "isinya ", count: 200)], tall = card(full), plain = card(full.merging(["crop": ""]) { $1 }).frame.height
  let less = card(full, fits: tall.frame.height - 40), none = card(full, fits: plain + 20)
  out["a full card: the picture gives way first"] = tall.q.detail!.count == 600 && less.frame.height <= tall.frame.height - 40 && less.cropBox.height == tall.cropBox.height - 40 && less.cropBox.width == less.cropBox.height && less.detailBox == tall.detailBox
    && none.cropBox.isEmpty && none.frame.height == plain && none.detailBox == tall.detailBox
  let wide: Json = ["title": String(repeating: "漢", count: 600), "detail": String(repeating: "字", count: 600)]
  out["text too tall for the screen: a wider card"] = card(wide).frame.height > 800 && card(wide, fits: 800).frame.height <= 800 && card(wide, fits: 800).frame.width > bare.frame.width

  try? FileManager.default.removeItem(at: folder)
  print(String(decoding: try! JSONSerialization.data(withJSONObject: out, options: .sortedKeys), as: UTF8.self))
  exit(0)
}

// MARK: the card as a picture

private func drawCards(_ folder: URL) -> Never {
  let app = NSApplication.shared
  let sample = NSImage(size: CGSize(width: 480, height: 140), flipped: true) { r in NSColor.systemTeal.setFill(); r.fill(); NSColor.white.setFill(); CGRect(x: 180, y: 50, width: 120, height: 40).fill(); return true }
  let crop = NSBitmapImageRep(data: sample.tiffRepresentation!)!.representation(using: .jpeg, properties: [:])!.base64EncodedString()
  let long = "Klik \"Kirim laporan keuangan kuartal keempat yang sudah ditandatangani kepada seluruh anggota dewan direksi\" di Google Chrome Canary untuk Bisnis dan Pendidikan?"
  let until = Date().timeIntervalSince1970 * 1000 + 60_000
  let cards: [(String, Json)] = [("en", ["title": "Click \"Send\" in Mail?", "lang": "en", "kind": "ask", "crop": crop]), ("allow", ["title": "Allow agents to use this Mac again?", "lang": "en", "kind": "allow"]),
                                 ("long", ["title": long, "lang": "id", "kind": "ask", "crop": crop]), ("broken", ["title": String(repeating: "x", count: 190), "lang": "id", "kind": "ask", "crop": "AAAA"]),
                                 ("detail", ["title": "Press this shortcut in Mail?", "detail": "Shortcut: cmd+shift+d", "lang": "en", "kind": "ask", "crop": crop]),
                                 ("full", ["title": String(repeating: long + " ", count: 5), "detail": "Teks: “" + String(repeating: "漢字 kata-yang-panjang 👍🏽 ", count: 40), "lang": "id", "kind": "ask", "crop": crop])]
  for (name, v) in cards {
    for (look, theme) in [(NSAppearance.Name.aqua, "light"), (.darkAqua, "dark")] {
      app.appearance = NSAppearance(named: look)
      let view = CardView(try! Question(v.merging(["ask": "a", "until": until]) { $1 }), maxHeight: 800)
      view.appearance = app.appearance
      if name == "en" { view.focus = .no }
      let rep = view.bitmapImageRepForCachingDisplay(in: view.bounds)!
      view.cacheDisplay(in: view.bounds, to: rep)
      try! rep.representation(using: .png, properties: [:])!.write(to: folder.appendingPathComponent("\(name)-\(theme).png"))
    }
  }
  exit(0)
}
