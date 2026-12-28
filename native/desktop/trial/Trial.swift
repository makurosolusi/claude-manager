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
  world.post = record.add
  world.secureInput = { false }
  world.locked = { flag("locked") }
  world.brakeReady = { tap, _ in brake = tap.brake; return !flag("no-tap") }
  world.ax = { !flag("no-ax") }
  world.screen = { _ in !flag("no-screen") }
  world.ask = { _ in FileManager.default.createFile(atPath: folder.appendingPathComponent("asked").path, contents: nil) }
  world.eyes = { FakeEyes($0, flag) }
  world.lingerSeconds = 1

  // The owner's hand: SIGUSR1 moves the mouse, SIGUSR2 presses Esc.
  let hands = [SIGUSR1, SIGUSR2].map { s -> DispatchSourceSignal in
    signal(s, SIG_IGN)
    let source = DispatchSource.makeSignalSource(signal: s, queue: .global())
    source.setEventHandler { s == SIGUSR1 ? brake?.handle(.mouseMoved, moved()) : brake?.handle(.keyDown, CGEvent(keyboardEventSource: nil, virtualKey: CGKeyCode(escKey), keyDown: true)!) }
    source.resume()
    return source
  }
  let fd = socket(AF_UNIX, SOCK_STREAM, 0)
  var a = sockaddr_un(); a.sun_family = sa_family_t(AF_UNIX)
  withUnsafeMutableBytes(of: &a.sun_path) { to in path.utf8CString.withUnsafeBytes { to.copyMemory(from: UnsafeRawBufferPointer(rebasing: $0.prefix(to.count - 1))) } }
  unlink(path)
  let bound = withUnsafePointer(to: &a) { $0.withMemoryRebound(to: sockaddr.self, capacity: 1) { bind(fd, $0, socklen_t(MemoryLayout<sockaddr_un>.size)) } }
  guard bound == 0, listen(fd, 8) == 0 else { log("no trial socket (errno \(errno))"); exit(71) }
  withExtendedLifetime(hands) { serve(fd, folder: folder) }
}

private func moved(dx: Int64 = 3) -> CGEvent {
  let e = CGEvent(mouseEventSource: nil, mouseType: .mouseMoved, mouseCursorPosition: CGPoint(x: 5, y: 5), mouseButton: .left)!
  e.setIntegerValueField(.mouseEventDeltaX, value: dx)
  return e
}

/// Writes down what would have been sent.
private final class Recorder {
  private(set) var all: [Json] = []
  private let file: URL?, lock = NSLock()
  init(file: URL? = nil) { self.file = file }
  func add(_ e: CGEvent) {
    var v: Json = ["type": Int(e.type.rawValue), "x": Double(e.location.x), "y": Double(e.location.y), "mark": e.getIntegerValueField(.eventSourceUserData) == ourMark,
                   "clicks": Int(e.getIntegerValueField(.mouseEventClickState))]
    if e.type == .keyDown || e.type == .keyUp {
      var n = 0, units = [UniChar](repeating: 0, count: 64)
      e.keyboardGetUnicodeString(maxStringLength: 64, actualStringLength: &n, unicodeString: &units)
      v["key"] = Int(e.getIntegerValueField(.keyboardEventKeycode)); v["text"] = String(decoding: units[0..<n], as: UTF16.self)
      v["flags"] = Int(e.flags.rawValue)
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
  private let flag: (String) -> Bool
  init(_ camera: Camera, _ flag: @escaping (String) -> Bool) { self.flag = flag; super.init(camera) }
  override func see(image: Bool) throws -> Json { ["id": "s1", "nodes": [Json]()] }
  override func look(_ act: Act) throws -> Look {
    guard act.snap == "s1" else { throw Refused(.seeFirst, "This picture is not the newest one.") }
    return Look(hash: flag("changed") ? "h2" : "h1", json: ["hash": "h1"], secure: flag("secure"), at: CGPoint(x: 100, y: 100), to: CGPoint(x: 300, y: 200))
  }
  override func still(_ act: Act) throws { if flag("changed") { throw Refused(.changed, "The screen changed.") } }
}

// MARK: single parts

private func code(_ f: () throws -> Void) -> String { do { try f(); return "ok" } catch let e as Refused { return e.code.rawValue } catch { return "error" } }
private func parsed(_ v: Json) -> String { code { _ = try Act(v) } }

private func selfTest() -> Never {
  var out: Json = [:]
  let folder = FileManager.default.temporaryDirectory.appendingPathComponent("cm-desktop-\(getpid())")
  try! FileManager.default.createDirectory(at: folder, withIntermediateDirectories: true)
  func setup() -> (Brake, Recorder, Hands) { let b = Brake(), r = Recorder(); return (b, r, Hands(brake: b, held: Held(folder: folder), post: r.add)) }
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
    let c = code { try h.perform(try Act(with(["count": 2])), at: p, to: nil, run: b.run(ms: 5000), again: {}, still: {}) }
    out["double click"] = c == "ok" && r.all.map { $0["type"] as! Int } == [5, 1, 2, 1, 2] && r.all.last?["clicks"] as? Int == 2 && r.all.allSatisfy { $0["mark"] as? Bool == true }
    let (b2, r2, _) = setup()
    let h2 = Hands(brake: b2, held: Held(folder: folder)) { e in if e.type == .leftMouseDown { noted = FileManager.default.fileExists(atPath: folder.path + "/held.json") }; r2.add(e) }
    _ = code { try h2.perform(try Act(act), at: p, to: nil, run: b2.run(ms: 5000), again: {}, still: {}) }
    out["note before the press"] = noted && !FileManager.default.fileExists(atPath: folder.path + "/held.json")
  }
  do {
    let (b, r, h) = setup()
    out["changed after the move: no press"] = code { try h.perform(try Act(act), at: p, to: nil, run: b.run(ms: 5000), again: { throw Refused(.changed, "") }, still: {}) } == "changed" && r.all.count == 1
  }
  do {
    let h = Hands(brake: Brake(), held: Held(folder: folder.appendingPathComponent("none")), post: { _ in out["posted without a note"] = false }), b = Brake()
    out["no note, no press"] = code { try h.perform(try Act(["verb": "drag", "snap": "s", "at": ["ref": 0], "to": ["ref": 1]]), at: p, to: q, run: b.run(ms: 5000), again: {}, still: {}) } == "helper"
    out["posted without a note"] = nil // the move alone is allowed
  }
  do {
    let (b, r, h) = setup(); var asked = 0
    b.onOwner = { _ in h.release() }
    let c = code { try h.perform(try Act(["verb": "drag", "snap": "s", "at": ["ref": 0], "to": ["ref": 1]]), at: p, to: q, run: b.run(ms: 5000), again: {}, still: { asked += 1; if asked == 3 { b.handle(.mouseMoved, moved()) } }) }
    out["the owner moves during a drag"] = c == "paused" && r.all.last?["type"] as? Int == 2 && r.all.filter { $0["type"] as? Int == 2 }.count == 1 && r.all.last?["x"] as? Double ?? 999 < 200
  }
  do {
    let (b, r, h) = setup(); let run = b.run(ms: 5000)
    let text = "line one\nline two é", c = code { try h.perform(try Act(["verb": "type", "snap": "s", "text": text]), at: nil, to: nil, run: run, again: {}, still: {}) }
    let downs = r.all.filter { $0["type"] as? Int == 10 }
    out["typing"] = c == "ok" && h.typed == text.unicodeScalars.count && downs.map { $0["key"] as? Int == 36 ? "\n" : $0["text"] as! String }.joined() == text && r.all.count == 2 * downs.count
    b.handle(.mouseMoved, moved(dx: 0))
    out["a move of nothing is not the owner"] = code { try b.check(run) } == "ok"
    let ours = moved(); ours.setIntegerValueField(.eventSourceUserData, value: ourMark); b.handle(.mouseMoved, ours)
    out["our own move is not the owner"] = code { try b.check(run) } == "ok"
    b.set(stopped: true)
    out["stopped"] = code { try b.check(run) } == "stopped"
    b.set(stopped: false)
    out["allowed again does not revive an old action"] = code { try b.check(run) } == "helper" && code { try b.check(b.run(ms: 5000)) } == "ok"
    out["too late"] = code { try b.check(Run(epoch: b.run(ms: 0).epoch, deadlineNs: 1)) } == "helper"
    b.set(locked: true); out["locked"] = code { try b.check(b.run(ms: 5000)) } == "locked"
  }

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
  out["never"] = isNever(pid: getpid(), owner: "x", title: "") && isNever(pid: 1, owner: "SecurityAgent", title: "") && isNever(pid: 1, owner: "Safari", title: "Desktop · claude-manager") && !isNever(pid: 1, owner: "Mail", title: "Inbox")
  out["clean"] = clean(" a\nb\u{202E}c ") == "a b c" && clean(String(repeating: "x", count: 999)).count == 200
  let q1: Json = ["ask": "a", "kind": "ask", "title": "T?", "lang": "id", "until": Date().timeIntervalSince1970 * 1000 + 9000]
  out["questions"] = code { guard try Question(q1).yes == "Ya, sekali ini" else { throw bad("") } } == "ok"
    && [["ask": ""], ["kind": "x"], ["title": 3], ["lang": "fr"], ["until": 5], ["until": "x"]].allSatisfy { v in code { _ = try Question(q1.merging(v) { $1 }) } == "bad-input" }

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
                                 ("long", ["title": long, "lang": "id", "kind": "ask", "crop": crop]), ("broken", ["title": String(repeating: "x", count: 190), "lang": "id", "kind": "ask", "crop": "AAAA"])]
  for (name, v) in cards {
    for (look, theme) in [(NSAppearance.Name.aqua, "light"), (.darkAqua, "dark")] {
      app.appearance = NSAppearance(named: look)
      let view = CardView(try! Question(v.merging(["ask": "a", "until": until]) { $1 }))
      view.appearance = app.appearance
      if name == "en" { view.focus = .no }
      let rep = view.bitmapImageRepForCachingDisplay(in: view.bounds)!
      view.cacheDisplay(in: view.bounds, to: rep)
      try! rep.representation(using: .png, properties: [:])!.write(to: folder.appendingPathComponent("\(name)-\(theme).png"))
    }
  }
  exit(0)
}
