// Only for test/desktop.helper.test.ts, compiled with -D CM_TRIAL into a folder of its own; scripts/build.desktop.ts never
// sees this file. It must stay harmless on the owner's Mac: no event is posted, no tap made, no permission asked, no
// picture taken and no window shown, even when the shell that runs the tests happens to have the permissions. Only PageTrial.swift has a window: its own, invisible and behind.
import AppKit

/// The test proves that the shipped program does not contain it. Over 15 letters, since Swift hides shorter texts in the code.
let trialMarker = "CM_TRIAL_BUILD_NEVER_SHIPPED"

func trialMain() -> Never {
  let args = CommandLine.arguments
  switch args.dropFirst().first {
  case "\(trialMarker)-self": selfTest()
  case "\(trialMarker)-engine": engineTest()
  case "\(trialMarker)-listing": listingTest()
  case "\(trialMarker)-place": placeTest()
  case "\(trialMarker)-zones": zoneTest()
  case "\(trialMarker)-clear": clearTest()
  case "\(trialMarker)-badges": badgeTest()
  case "\(trialMarker)-opens": opensTest()
  case "\(trialMarker)-files": fileLabelTest()
  case "\(trialMarker)-roads": roadsTest()
  case "\(trialMarker)-reach": reachTest()
  case "\(trialMarker)-across": acrossTest()
  case "\(trialMarker)-screen": screenTest()
  case "\(trialMarker)-read": readTest()
  case "\(trialMarker)-panel": panelTest()
  case "\(trialMarker)-page": pageTest()
  case "\(trialMarker)-webkit": realPageTest()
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
  let field = FakeField(flag)
  // `slow`: an event takes 4 ms. A sleep would take longer than asked on a busy Mac.
  world.post = { if flag("slow") { let end = nowNs() + 4_000_000; while nowNs() < end {} }; record.add($0); field.take($0); if !flag("blind") { brake?.handle($0.type, $0) } } // as the tap would see it
  world.secureInput = { false }
  world.locked = { flag("locked") }
  world.brakeReady = { _, _ in !flag("no-tap") }
  // False under no-tap: a true one would let a question open its window. The seconds are noted, one line each.
  var renewed = ""
  world.brakeAnew = { renewed += "\($1)\n"; return FileManager.default.createFile(atPath: folder.appendingPathComponent("renewed").path, contents: Data(renewed.utf8)) && !flag("no-tap") }
  world.ax = { !flag("no-ax") && !flag("front-hangs") } // `front-hangs`: Accessibility is on, but neither the program in front nor Finder answers
  world.screen = { _ in !flag("no-screen") }
  world.ask = { _ in FileManager.default.createFile(atPath: folder.appendingPathComponent("asked").path, contents: nil) }
  world.camera = { FakeCamera(folder, flag) }
  world.eyes = { FakeEyes($0, folder, flag, field) }
  world.lingerSeconds = 1
  pretendDock(folder, flag)
  if flag("notifications") { pretendNotifications() }
  // Another program than the one worked in, unless `in-front`. `front-unknown`: macOS does not say.
  world.front = {
    FileManager.default.createFile(atPath: folder.appendingPathComponent("asked-front").path, contents: nil)
    return flag("front-unknown") ? nil : flag("in-front") ? 4242 : 4243
  }
  world.engine = { FakeBackground(folder, flag, field) }
  // `shrunk`: macOS says that the made-up window is put away. Each question about it is a letter in `asked-away`; any other window is really looked for.
  var askedAway = 0
  world.awayName = { what in
    switch what {
    case .window(let pin) where pin.pid != 4242 || pin.windowId != 7: return nameWhenPutAway(what)
    case .program(let name) where name != "Trial": return nameWhenPutAway(what)
    default: break
    }
    askedAway += 1
    FileManager.default.createFile(atPath: folder.appendingPathComponent("asked-away").path, contents: Data(count: askedAway))
    return flag("shrunk") ? "Trial" : nil
  }
  // `chrome`: the program worked in is like Chrome. What it is asked for is noted, one line each.
  var tree = ""
  world.whole = WholeTree(calls: WholeTreeCalls(started: { _ in 1 }, chromeLike: { _ in flag("chrome") }, isOn: { _, _ in false }, set: {
    tree += "\($0) \($1) \($2)\n"
    FileManager.default.createFile(atPath: folder.appendingPathComponent("tree").path, contents: Data(tree.utf8))
    return .success
  }))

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
func moved(dx: Int64 = 3, dy: Int64 = 0, to p: CGPoint = CGPoint(x: 5, y: 5), pid: Int64 = 0, marked: Bool = false, _ type: CGEventType = .mouseMoved) -> CGEvent {
  let e = CGEvent(mouseEventSource: nil, mouseType: type, mouseCursorPosition: p, mouseButton: .left)!
  e.setIntegerValueField(.eventSourceUnixProcessID, value: pid)
  if marked { e.setIntegerValueField(.eventSourceUserData, value: ourMark) }
  e.setIntegerValueField(.mouseEventDeltaX, value: dx); e.setIntegerValueField(.mouseEventDeltaY, value: dy)
  return e
}

/// Writes down what would have been sent.
final class Recorder {
  private(set) var all: [Json] = []
  private let file: URL?, lock = NSLock()
  init(file: URL? = nil) { self.file = file }
  func add(_ e: CGEvent) {
    var v: Json = ["type": Int(e.type.rawValue), "x": Double(e.location.x), "y": Double(e.location.y), "mark": e.getIntegerValueField(.eventSourceUserData) == ourMark,
                   "clicks": Int(e.getIntegerValueField(.mouseEventClickState)), "flags": Int(e.flags.rawValue), "ms": Double(nowNs()) / 1e6]
    let isKey = [.keyDown, .keyUp, .flagsChanged].contains(e.type)
    if !isKey {
      v["button"] = Int(e.getIntegerValueField(.mouseEventButtonNumber))
      v["by"] = [Int(e.getIntegerValueField(.mouseEventDeltaX)), Int(e.getIntegerValueField(.mouseEventDeltaY))]; v["pressure"] = e.getDoubleValueField(.mouseEventPressure)
    }
    if isKey {
      v["again"] = Int(e.getIntegerValueField(.keyboardEventAutorepeat))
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

/// What a step needs, one line each in `order`, as it was asked for.
private func inOrder(_ folder: URL, _ what: String) {
  let file = folder.appendingPathComponent("order")
  try! (((try? Data(contentsOf: file)) ?? Data()) + Data("\(what)\n".utf8)).write(to: file)
}

/// Notes each step in `engine.jsonl` as it goes out, and that it was cancelled. It keeps the promises of BehindEngine that EngineTrial.swift checks, and no others:
/// a cancel is final, nothing goes out once it has returned, `still` is asked before a step, before the second part of one and every 40 ms of typing, and `may` before
/// every single thing.
/// `moved-by-it` is there from the first part on: a scroll both ways, a repeated key or the fill of a program's own field moves what was judged.
/// `breaks-off`: the target changes after the first part.
/// `engine-refuses`: the element has no press. `renamed`: the target changes while it reads, and only our own look sees it. `engine-reads`: it reads until it is
/// cancelled or the flag goes, and then goes on. `engine-looks`: `looking` is there until the test takes it away, and our own look waits for that.
/// `engine-types`: a letter in `letters` every millisecond, without an end; with `engine-ends` as many as the text has.
/// `no-element`: the step itself is answered with "there is no such element". `engine-lasts`: it comes back just before the time of the step is over.
private final class FakeBackground: Background {
  private let folder: URL, flag: (String) -> Bool, field: FakeField, lock = NSLock()
  private var stopped = false
  private(set) var began = false, typed = 0
  let step: Double? = nil, hasSeconds = false, wasDoubted = false
  init(_ folder: URL, _ flag: @escaping (String) -> Bool, _ field: FakeField) { self.folder = folder; self.flag = flag; self.field = field; note(["made": true]); inOrder(folder, "engine") }
  func cancel() { lock.withLock { stopped = true; note(["cancelled": true]) } }
  private func note(_ v: Json) {
    let file = folder.appendingPathComponent("engine.jsonl"), line = try! JSONSerialization.data(withJSONObject: v, options: .sortedKeys)
    try! (((try? Data(contentsOf: file)) ?? Data()) + line + Data([10])).write(to: file)
  }
  private func out(_ may: () throws -> Void, _ go: () -> Void) throws {
    try may()
    try lock.withLock {
      guard !stopped else { throw Refused(.stopped, "The engine was stopped.") }
      go()
    }
  }
  func send(_ deed: Deed, to aim: Aim, still: () throws -> Void, may: @escaping () throws -> Void, deadlineNs: UInt64) throws -> Bool {
    if flag("engine-refuses") { throw Refused(.notFound, "The element cannot be pressed.") }
    if flag("renamed") { FileManager.default.createFile(atPath: folder.appendingPathComponent("changed").path, contents: nil) }
    if flag("engine-reads") {
      lock.withLock { note(["reads": true]) }
      while !lock.withLock({ stopped }) && flag("engine-reads") { usleep(5_000) }
    }
    if flag("engine-looks") { FileManager.default.createFile(atPath: folder.appendingPathComponent("looking").path, contents: nil) }
    inOrder(folder, "send")
    try still()
    var name = "\(deed)"
    if case let .key(c, times) = deed { name = "key(\(c.key), \(c.flags.rawValue))" + (times > 1 ? " x\(times)" : "") }
    try out(may) { note(["deed": name, "pid": Int(aim.pid), "window": Int(aim.window), "role": aim.role]) }
    if flag("engine-types") {
      var count = Int.max
      if case let .type(text) = deed, flag("engine-ends") { count = text.count }
      try type(count, still, may)
    }
    var parts = false
    if case .fill = deed, !aim.web { parts = true; field.enter() }
    if case let .scroll(dx, dy) = deed { parts = dx != 0 && dy != 0 }
    if case let .key(_, times) = deed { parts = times > 1; typed = parts ? 1 : 0 }
    if parts {
      let moved = folder.appendingPathComponent("moved-by-it")
      FileManager.default.createFile(atPath: moved.path, contents: nil)
      defer { try? FileManager.default.removeItem(at: moved) }
      if flag("breaks-off") { FileManager.default.createFile(atPath: folder.appendingPathComponent("changed").path, contents: nil) }
      do { try still() } catch var e as Refused { e.began = true; if case .key = deed { e.typed = typed }; throw e }
      try out(may) { note(["rest": true]) }
    }
    if case let .fill(text) = deed { field.set(text) }
    if flag("no-element") { began = parts; return false }
    began = true
    while flag("engine-lasts"), nowNs() + 100_000_000 < deadlineNs { usleep(5_000) }
    return true
  }
  private func type(_ count: Int, _ still: () throws -> Void, _ may: () throws -> Void) throws {
    let letters = folder.appendingPathComponent("letters").path
    var typed = 0, looked = nowNs()
    defer { lock.withLock { note(["typed": typed]) } }
    do {
      while typed < count {
        if nowNs() - looked > 40_000_000 { try still(); looked = nowNs() }
        try out(may) { typed += 1; FileManager.default.createFile(atPath: letters, contents: Data(count: typed)) }
        usleep(1_000)
      }
    } catch var e as Refused { e.began = true; e.typed = typed; throw e }
  }
}

/// Its pictures only say what they would show. Any other window than the made-up one is really looked for, so a test names only those that are refused.
/// `picture-takes`: the one of the made-up window is not done before the flag goes; `taking` says that it has begun.
private final class FakeCamera: Camera {
  private let folder: URL, flag: (String) -> Bool
  init(_ folder: URL, _ flag: @escaping (String) -> Bool) { self.folder = folder; self.flag = flag }
  override func screen() throws -> (jpeg: Data, w: Int, h: Int) { try pretend(wait: 0); return (Data("display".utf8), 1440, 900) }
  override func behind(_ pin: Pin) throws -> (jpeg: Data, w: Int, h: Int) {
    guard pin.pid == 4242 && pin.windowId == 7 else { return try super.behind(pin) }
    try pretend(wait: 0) { while flag("picture-takes") { FileManager.default.createFile(atPath: folder.appendingPathComponent("taking").path, contents: nil); usleep(5_000) } }
    return (Data("window 7 of 4242".utf8), 1280, 800)
  }
}
private extension Camera {
  /// Waits as a real capture does, and takes nothing.
  func pretend(wait: Double, _ f: () -> Void = {}) throws {
    guard busy.wait(timeout: .now() + wait) == .success else { throw Refused(.busy, "The last picture is still being taken.") }
    defer { busy.signal() }
    f()
  }
}

private final class FakeEyes: Eyes {
  private let camera: Camera, folder: URL, flag: (String) -> Bool, field: FakeField
  init(_ camera: Camera, _ folder: URL, _ flag: @escaping (String) -> Bool, _ field: FakeField) { self.camera = camera; self.folder = folder; self.flag = flag; self.field = field; super.init(camera) }
  override func inField(_ act: Act) throws -> Bool { try field.ready() }
  /// The real reading back, of a pretended field. A box is one of our own process, which answers for its role.
  override func readBack(_ act: Act, on: Bool?) -> ReadBack? {
    inOrder(folder, "read-back")
    let read = field.read(act) { [folder] in FileManager.default.createFile(atPath: folder.appendingPathComponent("read").path, contents: nil) }
    if act.verb == .fill { return ReadBack(.text(act.text), of: FakeField.handle(FakeField.ref(act)), read: read) }
    if act.verb == .set || act.verb == .select { return ReadBack(.goal(act.goal!), of: AXUIElementCreateApplication(getpid())) } // it has no such value
    return act.verb == .click ? on.map { ReadBack(.on($0), of: AXUIElementCreateApplication(getpid()), read: read) } : nil
  }
  /// Holds the end of a connection, so the test can make the next one meanwhile.
  override func forget() {
    super.forget()
    while flag("hold-end") { FileManager.default.createFile(atPath: folder.appendingPathComponent("holding").path, contents: nil); usleep(5_000) }
  }
  /// The pictures it gave, by id. `s1` is all of a window of 1600x1000 points on a 2x display.
  private var pictures: [String: (size: CGSize, area: CGRect)] = ["s1": (CGSize(width: 1280, height: 800), CGRect(x: 100, y: 50, width: 1600, height: 1000))]
  override func see(image: Bool, zoom: Zoom? = nil, since: String? = nil) throws -> Json {
    if image { try camera.pretend(wait: 1.5) }
    guard let zoom else { return ["id": "s1", "nodes": [Json]()] }
    guard let was = pictures[zoom.snap] else { throw Refused(.seeFirst, "This picture is not the newest one.") }
    if flag("moved") { throw Refused(.changed, "The screen changed.") }
    let part = try zoom.frame(picture: was.size, of: was.area, scale: 2), size = pictureSize(part.size, scale: 2, maxWidth: partWidth(part.size)), id = "z\(pictures.count)"
    pictures[id] = (CGSize(width: size.w, height: size.h), part)
    return ["id": id, "nodes": [Json](), "view": ["frame": rect(part), "px": [size.w, size.h]] as Json]
  }
  /// `away`: the owner put the made-up window away. `silent`: its program does not answer.
  private func here() throws {
    if flag("away") { throw putAway("Trial") }
    if flag("silent") { throw noAnswer }
  }
  override func front() throws -> Json {
    try here()
    try world.whole.ask(4242, may: may)
    return ["pid": 4242, "app": "Trial", "bundleId": "com.example.trial", "title": "Trial", "windowId": 7]
  }
  /// `front-none`: no window is in front. `front-untold`: nobody can say what is.
  override func nowInFront() -> Any? {
    if flag("front-untold") { return nil }
    return flag("front-none") ? NSNull() : ["pid": 4242, "app": "Trial", "bundleId": "com.example.trial", "title": "Trial", "windowId": 7] as Json
  }
  /// Only "Trial" is a made-up program; any other name is really looked for.
  override func window(of name: String) throws -> Pin {
    if name == "Trial" && flag("silent-name") { throw noAnswer }
    return name == "Trial" ? Pin(pid: 4242, windowId: 7) : try super.window(of: name)
  }
  /// `native-field`: it does not lie in a web page.
  override func aim(_ before: Aim?) throws -> Aim { let at = pin ?? Pin(pid: 4242, windowId: 7); inOrder(folder, "aim"); return Aim(pid: at.pid, window: at.windowId, role: "AXButton", web: !flag("native-field"), el: field.target) }
  override func sight() -> Sight { FakeSight(folder: folder) }
  override func knows(_ id: String) -> Bool { pictures[id] != nil || super.knows(id) }
  /// A made-up Save window that takes no written value, so all of its text goes out as keys. `panel-asks`: the file is there already. `panel-stays`: it does nothing.
  override func panelStep(send: @escaping PanelStep.Send, still: @escaping () throws -> Void, check: @escaping () throws -> Void) throws -> PanelStep {
    let desk = PanelDesk("save-panel")
    desk.deaf = true; desk.answer = flag("panel-asks") ? .asks : flag("panel-stays") ? .ignores : .goes
    return try desk.step(send: send, still: still, check: check)
  }
  /// Another title each time while `restless` is there. `glanced`: it got a picture.
  override func calm() -> (Double) -> Calm? {
    var n = 0
    return { [flag, folder, camera] seconds in
      n += 1
      FileManager.default.createFile(atPath: folder.appendingPathComponent("settling").path, contents: nil)
      guard (try? camera.pretend(wait: seconds)) != nil else { return nil }
      FileManager.default.createFile(atPath: folder.appendingPathComponent("glanced").path, contents: nil)
      return Calm(windowId: 7, title: flag("restless") ? "\(n)" : "Trial", focus: nil, picture: nil)
    }
  }
  /// `no-picture`: macOS gives none.
  override func view(_ act: Act, _ look: Look) -> Json? { flag("no-picture") ? nil : ["image": "BBBB", "size": [1280, 800]] }
  private var looks = ""
  /// Each one is a letter in `looks`. `turned`: the button has another name now, which only this look sees. `around`: the texts around it do.
  override func look(_ act: Act, crop: Bool = false) throws -> Look {
    try here()
    looks += "x"
    field.look(at: FakeField.ref(act))
    inOrder(folder, "look")
    FileManager.default.createFile(atPath: folder.appendingPathComponent("looks").path, contents: Data(looks.utf8))
    guard knows(act.snap) else { throw Refused(.seeFirst, "This picture is not the newest one.") }
    // `turns-around`: only once the pointer is on its way.
    let around = flag("around") || (flag("turns-around") && flag("posted.jsonl")) ? "a2" : "a1", json: Json = ["hash": "h1", "around": "a1"]
    if act.snap != "s1", let seen = pictures[act.snap], case let .px(x, y)? = act.at {
      return Look(hash: "h1", around: around, json: json, secure: false, at: try pixelPoint(x, y, picture: seen.size, of: seen.area), to: nil)
    }
    if case let .px(x, y)? = act.at { _ = try pixelPoint(x, y, picture: CGSize(width: 100, height: 100), of: CGRect(x: 0, y: 0, width: 100, height: 100)) }
    if flag("never") { throw Refused(.never, "Agents may not touch this window.") }
    // Only what a `fill` goes to: the text drawn in the field, or its clear button.
    if act.verb == .fill { _ = try fieldAt([flag("clear-button") ? "AXButton" : "AXStaticText", "AXTextField", "AXWindow"]) }
    let turned = flag("turns") && flag("posted.jsonl") // the button gets another name while the pointer is on its way
    if act.verb == .draw {
      let lines = try onScreen(act.lines, act.at == nil ? nil : FakeCanvas.frame, picture: (CGSize(width: 500, height: 400), FakeCanvas.window))
      _ = try ground(lines, window: FakeCanvas.window, bundleId: flag("finder") ? "com.apple.finder" : "com.example.trial", given: act.at == nil ? nil : FakeCanvas.canvas, FakeCanvas.under(flag))
      return Look(hash: flag("changed") ? "h2" : "h1", around: around, json: json, secure: flag("secure"), at: lines[0][0], to: nil, lines: lines)
    }
    return Look(hash: flag("changed") || flag("turned") || turned ? "h2" : "h1", around: around, json: json.merging(crop ? ["crop": "AAAA"] : [:]) { $1 }, secure: flag("secure"), at: CGPoint(x: 100, y: 100), to: CGPoint(x: 300, y: 200))
  }
  /// `moved`: the window got elsewhere. `busy`: the program answers one look of a line only after 200 ms; the flag goes as that begins, and `answered` comes with its end.
  override func still(_ act: Act, dragging: Bool, at start: CGPoint? = nil) throws {
    if dragging && flag("busy") {
      try? FileManager.default.removeItem(at: folder.appendingPathComponent("busy"))
      usleep(200_000)
      FileManager.default.createFile(atPath: folder.appendingPathComponent("answered").path, contents: Data("\(Double(nowNs()) / 1e6)".utf8))
    }
    while flag("looking") { usleep(5_000) }
    try here()
    let under = FakeCanvas.under(flag), moved = !near(FakeCanvas.window, FakeCanvas.window.offsetBy(dx: flag("moved") ? 30 : 0, dy: 0))
    let blocked = try start.map { under.blocker(try under.hit($0), on: FakeCanvas.canvas) != nil } ?? false
    if flag("changed") || moved || blocked || (flag("moved-by-it") && !dragging) { throw Refused(.changed, "The screen changed.") }
  }
  /// `end-moved`: what a drag waits over got elsewhere.
  override func waits() throws { if flag("end-moved") { throw Refused(.changed, "The screen changed.") } }
}

// MARK: single parts

func code(_ f: () throws -> Void) -> String { do { try f(); return "ok" } catch let e as Refused { return e.code.rawValue } catch { return "error" } }
private func parsed(_ v: Json) -> String { code { _ = try Act(v) } }

/// What works behind and the owner's hand. The program worked in is 4242.
private func brakeTest(_ out: inout Json) {
  final class Mac { var front: pid_t? = 1, asked = 0 }
  func setup() -> (Brake, Mac) { let b = Brake(), mac = Mac(); b.front = { mac.asked += 1; return mac.front }; return (b, mac) }
  func hand(_ b: Brake) { b.handle(.mouseMoved, moved()) }
  func may(_ b: Brake, _ run: Run) -> String { code { try b.check(run) } }
  func later() { usleep(50_000) } // the last answer is too old now

  do {
    let (b, mac) = setup(), run = b.run(ms: 5000, behind: 4242)
    mac.front = 4242
    out["behind: without his hand nobody asks what is in front"] = may(b, run) == "ok" && mac.asked == 0
    mac.front = 1; hand(b)
    out["behind: his hand in another program"] = may(b, run) == "ok" && may(b, run) == "ok" && mac.asked == 1
    later()
    out["behind: an answer lasts 40 ms"] = may(b, run) == "ok" && mac.asked == 2
    mac.front = 4242; later()
    let there = may(b, run)
    mac.front = 1; later()
    out["behind: refused once is refused for good"] = there == "paused" && may(b, run) == "paused" && may(b, b.run(ms: 5000, behind: 4242)) == "ok"
    mac.front = nil; later()
    out["behind: not known what is in front"] = may(b, b.run(ms: 5000, behind: 4242)) == "paused"
  }
  for (name, end, why) in [("Stop", { $0.set(stopped: true) }, "stopped"), ("a lock", { $0.set(locked: true) }, "locked"), ("a lost connection", { $0.newEpoch() }, "helper"),
                           ("Esc", { $0.handle(.keyDown, CGEvent(keyboardEventSource: nil, virtualKey: CGKeyCode(escKey), keyDown: true)!) }, "stopped")] as [(String, (Brake) -> Void, String)] {
    let (b, _) = setup(), run = b.run(ms: 5000, behind: 4242)
    hand(b)
    let before = may(b, run)
    end(b)
    let ended = may(b, run)
    b.set(stopped: false); b.set(locked: false)
    out["behind: \(name) ends it"] = before == "ok" && ended == why && may(b, run) == "helper"
    let (c, _) = setup(), asking = c.run(ms: 5000, behind: 4242)
    hand(c)
    c.front = { end(c); return 1 }
    out["behind: \(name) while macOS is asked ends it"] = may(c, asking) == why
  }
  do {
    let (b, _) = setup(), run = b.run(ms: 5000, behind: 4242), seen = DispatchSemaphore(value: 0)
    var free = false
    hand(b)
    b.front = { DispatchQueue.global(qos: .userInteractive).async { hand(b); seen.signal() }; free = seen.wait(timeout: .now() + 1) == .success; return 1 }
    out["the tap goes on while macOS is asked"] = may(b, run) == "ok" && free
  }
  do {
    // This thread is the main one, and busy: so macOS cannot answer.
    let answered = DispatchSemaphore(value: 0), from = nowNs()
    var front: pid_t? = 1, took: UInt64 = 0
    DispatchQueue.global(qos: .userInteractive).async { front = World().front(); took = nowNs() - from; answered.signal() }
    out["no answer in 100 ms is none"] = answered.wait(timeout: .now() + 2) == .success && front == nil && took >= 90_000_000 && took < 300_000_000
  }
  do {
    let (b, mac) = setup(), begun = b.run(ms: 20_000, behind: 4242), infront = b.run(ms: 20_000)
    hand(b)
    let refused = b.run(ms: 20_000, behind: 4242)
    mac.front = 4242
    let first = may(b, refused), front = may(b, infront), soon = b.sawHand
    mac.front = 1
    usleep(5_100_000)
    let asked = mac.asked
    out["behind: refused stays refused when his pause is over"] = first == "paused" && may(b, refused) == "paused"
    out["in front: his hand ends it for good"] = front == "paused" && may(b, infront) == "helper"
    out["behind: a hand long ago is no matter to a new step"] = may(b, b.run(ms: 5000, behind: 4242)) == "ok" && mac.asked == asked
    mac.front = 4242
    out["behind: a hand since it began matters"] = may(b, begun) == "paused" && mac.asked == asked + 1
    out["the hand is a sign of life for a second"] = soon && !b.sawHand && !Brake().sawHand
  }
}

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
  out["one letter each, emoji whole"] = pieces("10é👨‍👩‍👧") == [.text([49], characters: 1), .text([48], characters: 1), .text([233], characters: 1), .text(Array("👨‍👩‍👧".utf16), characters: 5)]
  out["many marks"] = pieces("e" + String(repeating: "\u{301}", count: 90)).allSatisfy { if case let .text(u, _) = $0 { return u.count <= 20 } else { return false } }
  out["breaks and tabs are keys"] = pieces("a\r\nb\tc") == [.text([97], characters: 1), .key(36, characters: 2), .text([98], characters: 1), .key(48, characters: 1), .text([99], characters: 1)]

  // Missing, wrong and too much.
  let act: Json = ["verb": "click", "snap": "s", "at": ["ref": 0]]
  func with(_ v: Json) -> Json { act.merging(v) { $1 } }
  out["good acts"] = [act, with(["button": "right", "count": 2]), with(["at": ["px": [1, 2.5]]]), with(["verb": "drag", "to": ["ref": 1]]), with(["verb": "scroll", "dx": 0, "dy": -50]),
                      ["verb": "type", "snap": "s", "text": String(repeating: "👍", count: 2000)], ["verb": "key", "snap": "s", "keys": "cmd+shift+s"]].allSatisfy { parsed($0) == "ok" }
  out["good holds, hovers and fills"] = [with(["hold": ["shift", "cmd"]]), with(["verb": "drag", "to": ["ref": 1], "hold": ["alt"]]), with(["verb": "hover"]), with(["verb": "fill", "text": ""]), with(["verb": "fill", "text": "a\nb"])].allSatisfy { parsed($0) == "ok" }
  out["bad holds, hovers and fills"] = [with(["hold": ["ctrl"], "count": 2]), with(["hold": "shift"]), with(["hold": [1]]), with(["verb": "hover", "hold": ["shift"]]), ["verb": "hover", "snap": "s"], with(["verb": "fill"]), with(["verb": "fill", "text": "a\tb"]),
                                        ["verb": "fill", "snap": "s", "text": "a"], with(["verb": "fill", "text": String(repeating: "x", count: 2001)])].allSatisfy { parsed($0) == "bad-input" }
  out["what a field shows"] = sameText(" Rina \n Sari", "Rina  Sari") == true && sameText("", "") == true && sameText(nil, "a") == nil && sameText("0812-34", "0812 34") == .some(nil) && sameText("RINA", "rina") == .some(nil)
    && sameText("Rina 2", "Rina") == false && sameText("Rina", "") == false && sameText("", "Rina") == false && sameText("0812-35", "0812 34") == false
  out["bad acts"] = [[:], with(["verb": "press"]), with(["snap": 1]), with(["at": ["ref": -1]]), with(["at": ["ref": true]]), with(["at": ["px": [1]]]), with(["at": ["px": ["a", "b"]]]), with(["count": 4]),
                     with(["button": "middle", "count": 2]), with(["verb": "drag"]), with(["verb": "scroll", "dx": 1]), with(["verb": "scroll", "dx": 0, "dy": 1e9]),
                     ["verb": "type", "snap": "s", "text": ""], ["verb": "type", "snap": "s", "text": String(repeating: "x", count: 2001)], ["verb": "type", "snap": "s", "text": "a\u{1B}b"],
                     ["verb": "type", "snap": "s", "text": "\u{F700}"], ["verb": "key", "snap": "s", "keys": ""], ["verb": "key", "snap": "s", "keys": "cmd+"], ["verb": "key", "snap": "s", "keys": "foo+a"]].allSatisfy { parsed($0) == "bad-input" }
  out["keys"] = parseChord("return")?.code == 36 && parseChord("Escape")?.code == 53 && parseChord("cmd+q")?.flags == .maskCommand && parseChord("arrowdown")?.code == 125
    && parseChord("cmd+shift+enter")?.isPlainEnter == false && parseChord("shift+enter")?.isPlainEnter == true && parseChord("cmd+é") == nil
  out["plus is a key"] = ["+", "shift++", "cmd++", " + "].allSatisfy { parseChord($0)?.key == "+" } && parseChord("+")?.code == parseChord("shift++")?.code && parseChord("cmd++")?.flags.contains(.maskCommand) == true
    && ["cmd+", "++a", "a++", "", "+++"].allSatisfy { parseChord($0) == nil }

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
    // The last look of a drag is the sixth one with true; what ends it there has already let go.
    let (b, r, h) = setup(); var asked = 0
    let c = code { try h.perform(try Act(["verb": "drag", "snap": "s", "at": ["ref": 0], "to": ["ref": 1]]), at: p, to: q, run: b.run(ms: 5000), again: {}, still: { if $0 { asked += 1; if asked == 6 { b.newEpoch(); h.release() } } }) }
    out["ended right before its release: a drag is not done"] = c == "helper" && asked == 6 && h.began && r.all.last?["type"] as? Int == 2 && r.all.last?["x"] as? Double == 10
  }
  do {
    func points(_ all: [[Double]]) -> [CGPoint] { all.map { CGPoint(x: $0[0], y: $0[1]) } }
    func times(_ all: [[Double]]) -> [Int] { let sent = sentPoints(points(all)); return points(all).map { p in sent.filter { $0 == p }.count } }
    out["starts, ends and corners go out three times"] = times([[0, 0], [10, 0], [20, 0], [20, 10], [20, 20]]) == [3, 1, 3, 1, 3] && times([[0, 0], [10, 0], [20, 3], [30, 6]]) == [3, 1, 1, 3]
      && sentPoints(points([[0, 0], [10, 0], [10, 0], [10, 10]])).filter { $0 == CGPoint(x: 10, y: 0) }.count >= 3 && sentPoints(points([[0, 0], [10, 0], [0, 0.5], [9, 9]])).count == 12
    let ready = points([[0, 0], [0, 0], [0, 0], [10, 0], [10, 9], [10, 9], [10, 9]])
    out["what comes with its repeats stays so"] = sentPoints(ready) == ready
    let long = (0..<20_000).map { _ in CGPoint.zero } + [CGPoint(x: 1, y: 1)], from = nowNs()
    out["many equal points are no work"] = sentPoints(Array(long.dropFirst(19_998)) + long).count > 20_000 && nowNs() - from < 1_000_000_000
    func draw(_ v: Any) -> String { parsed(["verb": "draw", "snap": "s", "strokes": v]) }
    let two = [[1, 2.5], [3, 4]]
    out["drawings"] = draw([two]) == "ok" && draw(Array(repeating: two, count: 400)) == "ok" && draw([Array(repeating: [1, 1], count: 20_000)]) == "ok"
    out["bad drawings"] = [Array(repeating: two, count: 401), [Array(repeating: [1, 1], count: 20_001)], [[[1, 1]]], [], [[]], [two, [[1, Double.nan], [1, 1]]], [[[1, Double.infinity], [1, 1]]], [[[1, 1, 1], [1, 1]]], [[["a", 1], [1, 1]]], "x"].allSatisfy { draw($0) == "bad-input" }
      && parsed(["verb": "draw", "snap": "s"]) == "bad-input" && parsed(["verb": "draw", "snap": "s", "at": ["ref": -1], "strokes": [two]]) == "bad-input"
    out["the gap"] = (try? gapMs(nil)) == 6 && (try? gapMs(20)) == 20 && [0, 21, 1.5, "6", NSNull()].allSatisfy { v in code { _ = try gapMs(v) } == "bad-input" }
    func ms(_ strokes: Any, _ gap: Any = 6) -> UInt64? { drawingMs(["m": "act", "gapMs": gap, "act": ["verb": "draw", "strokes": strokes] as Json]) }
    out["its time"] = ms([Array(repeating: [1, 1], count: 600)]) == 12_300 && ms([two, two], 10) == 3_676 && ms(Array(repeating: Array(repeating: [1, 1], count: 50), count: 400)) == 110_000 && ms("x") == 3_000 && drawingMs(["m": "act", "act": act]) == nil && drawingMs(["m": "probe"]) == nil
    let placed = try? onScreen([points([[0, 0], [250.5, 400]])], nil, picture: (CGSize(width: 500, height: 400), CGRect(x: 10, y: 20, width: 1000, height: 800)))
    out["pixels of the picture"] = placed == [points([[10, 20], [511, 820]])] && code { _ = try onScreen([], nil, picture: nil) } == "bad-input"

    // Each look during a line notes how many events had gone out when it began and when it ended.
    func confirmed(_ line: [[Double]], _ corners: [[Double]]) -> Bool {
      let (b, r, h) = setup(); var looks: [Int] = []
      let pen = Pen(lines: [points(line)], gapMs: 6, start: { _ in })
      let c = code { try h.perform(try Act(["verb": "draw", "snap": "s", "strokes": [line]]), at: nil, to: nil, run: b.run(ms: 5000), again: {}, still: { if $0 { looks.append(r.all.count) } }, pen: pen) }
      let at = { (v: Json) in CGPoint(x: v["x"] as! Double, y: v["y"] as! Double) }
      let drags = r.all.enumerated().filter { $0.element["type"] as? Int == 6 }
      return c == "ok" && points(corners).allSatisfy { p in
        let copies = drags.filter { at($0.element) == p }.map(\.offset)
        return copies.count == 3 && looks.contains(copies[2] + 1)
      } && drags.map { at($0.element) } == sentPoints(points(line))
    }
    out["a corner is confirmed before the line goes on"] = confirmed([[10, 10], [14, 10], [18, 10], [18, 14], [18, 18]], [[10, 10], [18, 10]])
    out["so is one that comes with its repeats, which stay three"] = confirmed([[10, 10], [10, 10], [10, 10], [14, 10], [18, 10], [18, 10], [18, 10], [18, 14], [18, 18], [18, 18], [18, 18]], [[10, 10], [18, 10]])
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
    out["too late"] = [nil, 4242].allSatisfy { (behind: pid_t?) in let late = b.run(ms: 0, behind: behind); usleep(1_000); return code { try b.check(late) } == "helper" }
    b.set(locked: true); out["locked"] = code { try b.check(b.run(ms: 5000)) } == "locked"
  }
  brakeTest(&out)
  handsTest(&out, folder)

  do {
    let (b, r, h) = setup()
    b.onOwner = { _ in h.release() }
    _ = code { try h.perform(try Act(["verb": "drag", "snap": "s", "at": ["ref": 0], "to": ["ref": 1], "hold": ["alt"]]), at: p, to: q, run: b.run(ms: 5000), again: {}, still: { if $0 { b.handle(.mouseMoved, moved()) } }) }
    let held = r.all.map { ($0["flags"] as! Int) & Int(CGEventFlags.maskAlternate.rawValue) != 0 }
    out["a drag with Alt that is stopped copies nothing"] = h.began && !held[0] && held[1] && held[2] && held.suffix(2) == [false, false] && r.all.last?["type"] as? Int == 2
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
  do {
    let b = Brake(); b.seed(at: at(500, 400), screens: [])
    let run = b.run(ms: 5000), own = moved(dx: 0, to: at(100, 100), pid: Int64(getpid()), marked: true)
    own.setIntegerValueField(.eventTargetUnixProcessID, value: 4242) // macOS fills it on a normal move too
    b.handle(.mouseMoved, own)
    out["our own move counts, whatever program macOS says it is for"] = b.seenMoves == (1, at(100, 100)) && code { try b.check(run) } == "ok" && b.lastJump(by: { $0 == 0 }) == 0
  }
  do {
    // This program sends nothing without one of its marks, so an event that has none is not taken for ours.
    let b = Brake(), run = b.run(ms: 5000)
    b.handle(.mouseMoved, moved(pid: Int64(getpid())))
    out["our pid without our mark counts"] = code { try b.check(run) } == "paused"
  }
  out["steps behind other windows are always there"] = world.engine() is BehindEngine
  do {
    func deed(_ v: Json) -> String { (try? Deed(try Act(v))).map { "\($0)" } ?? "no" }
    out["what goes behind"] = deed(act) == "press" && deed(with(["button": "right"])) == "menu" && deed(with(["verb": "fill", "text": "a"])) == "fill(\"a\")" && deed(["verb": "type", "snap": "s", "text": "a"]) == "type(\"a\")"
      && deed(with(["verb": "scroll", "dx": 0, "dy": -50])) == "scroll(dx: 0.0, dy: -50.0)" && deed(with(["verb": "scroll", "dx": 3, "dy": 0])) == "scroll(dx: 3.0, dy: 0.0)"
      && deed(["verb": "key", "snap": "s", "keys": "right", "times": 5]).hasSuffix("times: 5)") && deed(with(["verb": "scroll", "edge": "top"])).hasPrefix("goal(") && deed(with(["verb": "scroll", "until": ["name": "a"]])).hasPrefix("until(")
    out["what does not go behind"] = [with(["count": 2]), with(["count": 3]), with(["button": "middle"]), with(["ms": 500]), ["verb": "key", "snap": "s", "keys": "a", "ms": 500], with(["hold": ["ctrl"]]), with(["verb": "scroll", "dx": 0, "dy": 5, "hold": ["cmd"]]), with(["hold": ["shift"]]), with(["at": ["px": [1, 2]]]), with(["verb": "hover"]), with(["verb": "drag", "to": ["ref": 1]]), ["verb": "draw", "snap": "s", "strokes": [[[1, 1], [2, 2]]]]]
      .allSatisfy { v in parsed(v) == "ok" && code { _ = try Deed(try Act(v)) } == "bad-input" }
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
  do {
    // Program 900 has window 7. macOS lists every window; `kept` are those it keeps a desktop for.
    let pin = Pin(pid: 900, windowId: 7), its = win(7, 900)!, second = win(8, 900)!, strip = win(9, 900, CGRect(x: 0, y: 0, width: 2000, height: 24))!
    func pinned(_ all: [Win], kept: Set<CGWindowID>) -> Bool { isPutAway(pin, all: all, hasDesktop: kept.contains) }
    func only(_ drawn: [Win], _ all: [Win], named: [CGRect] = [], kept: Set<CGWindowID>) -> Bool { hasOnlyPutAway(900, drawn: drawn, all: all, named: named, hasDesktop: kept.contains) }
    out["the pinned window is put away"] = pinned([its], kept: [7]) && pinned([second, its], kept: [7, 8])
    out["the pinned window is closed"] = !pinned([], kept: []) && !pinned([its], kept: []) && !pinned([second], kept: [8]) && !pinned([win(7, 901)!], kept: [7])
    out["a program with nothing but windows put away"] = only([], [its], kept: [7]) && only([win(1, 901)!], [its], named: [its.frame], kept: [7]) && only([strip], [its, strip], kept: [7, 9])
    out["a program with a window drawn, or with none"] = !only([second], [its, second], kept: [7, 8]) && !only([], [], kept: []) && !only([], [its], kept: []) && !only([], [strip], kept: [9])
      && !only([], [its], named: [its.frame.offsetBy(dx: 50, dy: 0)], kept: [7]) && !only([], [win(7, 901)!], kept: [7])
    // Front to back: a strip and another program's window lie over 8 and 7.
    let there = [strip, win(6, 901)!, win(8, 900, CGRect(x: 50, y: 50, width: 400, height: 300))!, its]
    func first(_ named: [(frame: CGRect, title: String)], _ drawn: [Win]? = nil) -> CGWindowID? { frontmost(of: 900, drawn: drawn ?? there, named: named)?.id }
    out["neither a main nor a focused window: the frontmost one it names"] = first([(its.frame, ""), (there[2].frame, "")]) == 8 && first([(its.frame, "")]) == 7
    out["neither a main nor a focused window: none that it names is drawn"] = first([]) == nil && first([(strip.frame, "")]) == nil && first([(its.frame, "")], []) == nil && first([(its.frame, "")], [win(6, 901)!]) == nil
    out["two that it names on one place: the title tells"] = first([(its.frame, "a"), (its.frame, "")]) == 7 && first([(its.frame, "a"), (its.frame, "b")]) == nil && first([(its.frame, ""), (its.frame, "")]) == nil
    out["a window that is not there is not put away"] = nameWhenPutAway(.window(Pin(pid: 900, windowId: CGWindowID.max))) == nil
    let no = putAway("Trial")
    out["what is put away has a name"] = no.code == .away && no.app == "Trial" && !hasDesktop(CGWindowID.max)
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

  do {
    // Held as by another capture, longer than both wait: so nothing here gets as far as asking macOS for a picture.
    let camera = Camera(), nowhere = Scene(1, frame: .zero, display: .zero, all: [])
    camera.busy.wait()
    func take(_ wait: Double?) -> (String, ms: UInt64) {
      let from = nowNs(), scene = { nowhere }, black = { (_: CGRect) -> [CGRect]? in nil }
      let c = code { if let wait { _ = try camera.window(1, on: 0, wait: wait, scene: scene, black: black) } else { _ = try camera.window(1, on: 0, scene: scene, black: black) } }
      return (c, (nowNs() - from) / 1_000_000)
    }
    let live = take(0), agent = take(nil)
    out["another capture goes on: the live view does not wait, the agent does"] = live.0 == "busy" && live.ms < 200 && agent.0 == "busy" && agent.ms >= 1_400
    camera.busy.signal()
  }
  let fields = SecureFields(), asked: [pid_t] = [-1], searched = CGRect(x: 0, y: 0, width: 800, height: 600)
  fields.search(asked, within: searched)
  out["password fields belong to their programs"] = !fields.isDue(asked, within: searched) && fields.isDue([-2], within: searched)
  out["a menu makes the area larger: search again"] = fields.isDue(asked, within: searched.union(CGRect(x: -86, y: 100, width: 200, height: 150))) && !fields.isDue(asked, within: searched.insetBy(dx: 50, dy: 50))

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

  // What a picture shows. The window is 5 of program 900 on the second display; its menu 6 ends 86 points left of it, the submenu 7 touches only the menu.
  let screen = CGRect(x: 800, y: 0, width: 1600, height: 1000), shown = CGRect(x: 1000, y: 200, width: 800, height: 600), menu = CGRect(x: 914, y: 400, width: 200, height: 150)
  func scene(_ over: Win?..., frame: CGRect = shown) -> Scene { Scene(5, frame: frame, display: screen, all: (over + [win(5, 900, frame), win(9, 900, screen)]).compactMap { $0 }) }
  let lone = scene(), hung = scene(win(3, 901), win(6, 900, menu)), size = pictureSize(hung.area.size, scale: 2, maxWidth: 1280)
  out["a menu left of the window: the area starts there"] = hung.area == CGRect(x: 914, y: 200, width: 886, height: 600) && hung.windows.map(\.id) == [6, 5] && !hung.whole && size == (1280, 867)
  do {
    let c = CGContext(data: nil, width: size.w, height: size.h, bitsPerComponent: 8, bytesPerRow: 0, space: CGColorSpace(name: CGColorSpace.sRGB)!, bitmapInfo: CGImageAlphaInfo.premultipliedLast.rawValue)!
    c.setFillColor(.white); c.fill(CGRect(x: 0, y: 0, width: size.w, height: size.h))
    // The field is 186 points right of the area and 100 below its top; a point is 1280 / 886 = 1.4447 pixels.
    let field = CGRect(x: 1100, y: 300, width: 150, height: 20), image = try! painted(c.makeImage()!, of: hung.area, black: [field]), whole = CGSize(width: size.w, height: size.h)
    out["with a menu: black at the field's true place"] = dark(image, 270, 146) && dark(image, 484, 172) && !dark(image, 255, 158) && !dark(image, 499, 158) && !dark(image, 145, 146)
    let item = try! pixelPoint(72, 361, picture: whole, of: hung.area), text = try! pixelPoint(377, 158, picture: whole, of: hung.area), beside = try! pixelPoint(20, 20, picture: whole, of: hung.area)
    out["with a menu: a pixel is what is drawn there"] = near(CGRect(origin: item, size: .zero), CGRect(x: 964, y: 450, width: 0, height: 0)) && hung.window(at: item)?.id == 6 && field.contains(text) && hung.window(at: text)?.id == 5 && hung.window(at: beside) == nil
    let piece = NSBitmapImageRep(data: Data(base64Encoded: cropped(image, around: field, point: text, area: hung.area)!)!)!
    func ink(_ x: Int, _ y: Int) -> Bool { piece.colorAt(x: x, y: y)!.redComponent < 0.1 }
    let k = CGFloat(piece.pixelsWide) / 480, left = Int((1100 - 935) * k), top = Int(100 * k) // the piece starts at 935, 200
    out["with a menu: the question's piece fits it"] = piece.pixelsWide == 640 && ink(left + 4, top + 12) && ink(left + Int(146 * k), top + 12) && !ink(left - 14, top + 12) && !ink(left + Int(162 * k), top + 12)
  }
  // A part of that picture: the menu's left half and some of the window. Its elements and pixels count in the part, a question's piece in all.
  let half = CGRect(x: 1014, y: 300, width: 200, height: 160), part = hung.part(half)
  out["a part: its own area, the same windows"] = part.area == half && part.windows.map(\.id) == [6, 5] && part.window(at: at(1050, 450))?.id == 6 && part.window(at: at(1150, 450))?.id == 5 && !part.same(hung)
  do {
    // The field starts 100 points right of the part's left edge and ends 50 points beyond its right one; 2 pixels are a point.
    let c = CGContext(data: nil, width: 400, height: 320, bitsPerComponent: 8, bytesPerRow: 0, space: CGColorSpace(name: CGColorSpace.sRGB)!, bitmapInfo: CGImageAlphaInfo.premultipliedLast.rawValue)!
    c.setFillColor(.white); c.fill(CGRect(x: 0, y: 0, width: 400, height: 320))
    let field = CGRect(x: 1114, y: 400, width: 150, height: 20), image = try! painted(c.makeImage()!, of: half, black: [field])
    out["a part: black where only half of the field is in it"] = dark(image, 204, 220) && dark(image, 398, 220) && !dark(image, 188, 220) && !dark(image, 398, 188) && !dark(image, 398, 252)
    let corner = try! painted(c.makeImage()!, of: half, black: [CGRect(x: 1204, y: 450, width: 100, height: 40)])
    out["a part: black where only a corner of the field is in it"] = dark(corner, 398, 318) && dark(corner, 384, 304) && !dark(corner, 360, 318) && !dark(corner, 398, 280)
    let cut = cutOut(image, CGRect(x: 1114, y: 400, width: 50, height: 20), of: half)!
    out["a part cut out of a full picture"] = cut.width == 100 && cut.height == 40 && dark(cut, 0, 0) && dark(cut, 99, 39)
  }
  func zoomed(_ px: [Any], _ size: CGSize = CGSize(width: 1280, height: 867), scale: CGFloat = 2) throws -> CGRect { try Zoom(["snap": "s", "px": px] as Json).frame(picture: size, of: hung.area, scale: scale) }
  let odd = try! zoomed([33.3, 41, 77, 55]), all1 = try! zoomed([0, 0, 1e300, 1e300])
  out["a part lies on whole pixels, inside the picture"] = [odd.minX, odd.minY, odd.width, odd.height].allSatisfy { ($0 * 2).rounded() == $0 * 2 } && hung.area.contains(odd) && abs(odd.minX - 937.05) <= 0.25 && all1 == hung.area
  do {
    // A window of 1600x1000 points, sent 1280 px wide: a point is 0.8 pixels.
    let window = CGRect(x: 100, y: 50, width: 1600, height: 1000), sent = CGSize(width: 1280, height: 800), size = CGSize(width: 300, height: 200)
    func piece(_ p: CGPoint, _ area: CGRect = window) -> CGRect? { pieceArea(of: area, around: .null, point: p, size: size) }
    out["view: the pixel of the sent picture"] = pixelOf(at(900, 550), picture: sent, of: window) == [640, 400] && pixelOf(at(100, 50), picture: sent, of: window) == [0, 0]
      && pixelOf(at(964, 450), picture: CGSize(width: 1280, height: 867), of: hung.area) == [72, 361]
    out["view: no pixel outside the picture"] = [at(99, 550), at(1700, 550), at(900, 49), at(900, 1050)].allSatisfy { pixelOf($0, picture: sent, of: window) == nil }
    out["view: the crop is around the middle"] = piece(at(900, 550)) == CGRect(x: 750, y: 450, width: 300, height: 200)
    out["view: the crop is moved inside at a corner"] = piece(at(104, 54)) == CGRect(x: 100, y: 50, width: 300, height: 200) && piece(at(1696, 1046)) == CGRect(x: 1400, y: 850, width: 300, height: 200)
      && pixelOf(at(1696, 1046), picture: sent, of: window) == [1276, 796]
    out["view: a small window is all of the crop"] = piece(at(150, 80), CGRect(x: 100, y: 50, width: 200, height: 120)) == CGRect(x: 100, y: 50, width: 200, height: 120)
    let middle = { (keys: Bool, focus: CGRect?, press: CGPoint?) in viewMiddle(keys: keys, focus: focus, press: press, in: window) }
    out["view: the middle is the press, or that of what has the keyboard"] = middle(false, window, at(120, 60)) == at(120, 60) && middle(false, window, nil) == nil
      && middle(true, window, nil) == at(900, 550) && middle(true, nil, at(1, 1)) == nil && middle(true, .zero, nil) == nil
    out["view: of a long list the part that shows"] = middle(true, CGRect(x: 100, y: 150, width: 1600, height: 40_000), nil) == at(900, 600) && middle(true, CGRect(x: 100, y: -9_000, width: 1600, height: 9_650), nil) == at(900, 350)
      && middle(true, CGRect(x: 100, y: 5_000, width: 1600, height: 100), nil) == nil
  }
  out["a part is never larger than on the display"] = pictureSize(CGSize(width: 250, height: 125), scale: 2, maxWidth: partWidth(CGSize(width: 250, height: 125))) == (500, 250)
    && pictureSize(CGSize(width: 250, height: 125), scale: 1, maxWidth: partWidth(CGSize(width: 250, height: 125))) == (250, 125) && pictureSize(CGSize(width: 500, height: 1000), scale: 2, maxWidth: partWidth(CGSize(width: 500, height: 1000))) == (640, 1280)
  out["not a part"] = [[0, 0, 10], [0, 0, 10, "9"], [0, 0, 10, true], [0, 0, Double.nan, 10], [0, 0, 10, Double.infinity], [-1, 0, 50, 50], [0, 0, 7.9, 50]].allSatisfy { px in code { _ = try zoomed(px) } == "bad-input" }
  out["nothing hangs out: the window's own frame"] = lone.area == shown && lone.windows.map(\.id) == [5] && !lone.whole && scene(win(6, 900, menu.offsetBy(dx: 200, dy: 0))).area == shown
    && pictureSize(shown.size, scale: 2, maxWidth: 1280) == (1280, 960) && pictureSize(shown.size, scale: 1, maxWidth: 1280) == (800, 600)
  out["what is not ours stays out"] = scene(win(3, 901, menu), win(4, 900, CGRect(x: 850, y: 100, width: 60, height: 60)), win(6, getpid(), menu)).area == shown && !hung.windows.contains { [3, 9].contains($0.id) }
  let icon = win(8, 900, CGRect(x: 1200, y: 0, width: 30, height: 24)).map { [kCGWindowNumber as String: 8, kCGWindowOwnerPID as String: 900, kCGWindowLayer as String: 25, kCGWindowBounds as String: $0.frame.dictionaryRepresentation] as Json }.flatMap(Win.init)
  out["its icon in the menu bar stays out"] = icon?.layer == 25 && scene(icon, frame: CGRect(x: 1000, y: 24, width: 800, height: 600)).windows.map(\.id) == [5]
  out["a submenu belongs to its menu"] = scene(win(7, 900, CGRect(x: 814, y: 420, width: 100, height: 90)), win(6, 900, menu)).area.minX == 814
  let across = shown.offsetBy(dx: 1000, dy: 0), split = scene(win(6, 900, menu.offsetBy(dx: 1000, dy: 0)), frame: across)
  out["over the display's edge"] = scene(frame: across).whole && scene(frame: across).area == across && !split.whole && split.area == CGRect(x: 1914, y: 200, width: 486, height: 600)
  out["the same windows or not"] = hung.same(scene(win(6, 900, menu))) && !hung.same(lone) && !hung.same(scene(win(6, 900, menu.offsetBy(dx: 0, dy: 5)))) && !hung.same(scene(win(7, 900, menu))) && Scene(5, frame: shown, display: screen, all: []).windows.isEmpty

  // Where to press: a checkbox whose frame counts its label in, a link over two lines, something that is covered.
  let box = CGRect(x: 100, y: 50, width: 205, height: 22), tries = pressPoints(box), small = pressPoints(CGRect(x: 0, y: 0, width: 10, height: 10))
  out["the middle, then the left end"] = Array(tries.prefix(2)) == [at(202.5, 61), at(108, 61)] && tries.allSatisfy(box.contains) && small.first == at(5, 5) && Set(small.map { "\($0)" }).count == small.count
  out["a checkbox is pressed at its box"] = firstPoint(tries) { $0.x < 116 ? .itself : .other } == at(108, 61) && firstPoint(tries) { _ in .itself } == at(202.5, 61)
  out["a covered element has no point"] = firstPoint(tries) { _ in .other } == nil && code { _ = try firstPoint(tries) { _ in throw Refused(.never, "") } } == "never"
  out["its group counts only when nothing better does"] = firstPoint(tries) { $0.y < 60 && $0.x > 250 ? .itself : .around } == at(297, 55.5) && firstPoint(tries) { _ in .around } == at(202.5, 61)

  // What a press there reaches. Each element is a number and its role; a way goes from the innermost one out to the window.
  func handle(_ i: Int) -> AXUIElement { AXUIElementCreateApplication(pid_t(9_700_000 + i)) }

  // The owner's picture of window 5, element 5: the program's other real windows are not in it.
  typealias Listed = (el: Int, subrole: String, frame: CGRect)
  /// The windows in that picture and its area; `list`: what the program names besides window 5.
  func owners(_ over: [Win?], _ list: [Listed], own: Bool = true, late: Bool = false) throws -> (ids: [CGWindowID], area: CGRect) {
    let itself: [Listed] = own ? [(5, kAXStandardWindowSubrole, shown)] : [], list = itself + list
    let all = (over + [win(5, 900, shown), win(9, 900, screen)]).compactMap { $0 }
    func named(_ el: AXUIElement) -> Listed { list.first { CFEqual(handle($0.el), el) }! }
    let left = try withoutOthers(all, 5, own: handle(5), listed: { if late { Late.note(.cannotComplete) }; return list.map { handle($0.el) } }, subrole: { named($0).subrole as CFString }, frame: { named($0).frame })
    let s = Scene(5, frame: shown, display: screen, all: left)
    return (s.windows.map(\.id), s.area)
  }
  let otherAt = shown.offsetBy(dx: -90, dy: 40), touching = CGRect(x: 850, y: 200, width: 150, height: 600)
  func alone(_ frame: CGRect) -> Bool { (try? owners([win(6, 900, frame)], [(6, kAXStandardWindowSubrole, frame)])).map { $0 == ([5], shown) } == true }
  out["owner's picture: another real window over it stays out"] = alone(otherAt)
  out["owner's picture: one with its very frame stays out, it does not"] = alone(shown)
  out["owner's picture: one beside it that touches it stays out"] = alone(touching)
  out["owner's picture: its menus, sheets and dialogs stay"] = (try? owners([win(6, 900, menu)], []))?.ids == [6, 5]
    && [kAXDialogSubrole, "AXSheet", kAXFloatingWindowSubrole].allSatisfy { kind in (try? owners([win(6, 900, menu)], [(6, kind, menu)]))?.ids == [6, 5] }
  out["owner's picture: the program did not name its windows"] = code { _ = try owners([win(6, 900, otherAt)], [], late: true) } == "changed" && code { _ = try owners([win(6, 900, otherAt)], [], own: false) } == "changed"
  /// What a picture asks of the program before it is painted, in order.
  func asks(_ chromeLike: Bool?) -> [String] {
    var asked: [String] = []
    let c = code { _ = try secretsBehind(chromeLike: chromeLike, refresh: { asked.append("refresh") }) { asked.append("search"); return [] } }
    return asked + [c]
  }
  out["owner's picture: a Chrome-like program is refreshed before the search"] = asks(true) == ["refresh", "search", "ok"]
  out["owner's picture: another program is only searched"] = asks(false) == ["search", "ok"]
  out["owner's picture: none of a program the agent has not looked at"] = asks(nil) == ["changed"]

  func reached(_ way: [(Int, String)], _ wanted: Int, around: [Int] = [], twin: Bool = false) -> Under {
    lies(way.map { handle($0.0) }, on: handle(wanted), around: ([wanted] + around).map(handle), role: { el in way.first { CFEqual(handle($0.0), el) }!.1 }) { _ in twin }
  }
  let inRow = [(2, "AXCell"), (1, "AXRow"), (0, "AXWindow")], onDelete = [(4, "AXImage"), (3, "AXButton")] + inRow
  let line = pressPoints(CGRect(x: 0, y: 0, width: 600, height: 20)), pressed = firstPoint(line) { reached((250...350).contains($0.x) ? onDelete : inRow, 1) }
  out["a button in the middle of a row: pressed beside it"] = pressed == at(8, 10) && reached(onDelete, 1) == .other && reached(Array(onDelete.dropFirst()), 2) == .other
  out["a button all over a row: no point"] = firstPoint(line) { _ in reached(onDelete, 1) } == nil
  out["the button itself, by its picture too"] = reached(onDelete, 3) == .itself && reached(Array(onDelete.dropFirst()), 3) == .itself
  out["a row by its cell, text or field; a link by its text"] = reached(inRow, 1) == .itself && reached([(5, "AXStaticText")] + inRow, 1) == .itself && reached([(5, "AXTextField")] + inRow, 1) == .itself
    && reached([(5, "AXStaticText"), (6, "AXGroup"), (7, "AXLink"), (0, "AXWindow")], 7) == .itself
  out["a button that fills its link is the link"] = reached([(5, "AXButton"), (7, "AXLink")], 7, twin: true) == .itself && reached([(5, "AXButton"), (7, "AXLink")], 7) == .other
  out["a group around it, or something else"] = reached([(2, "AXCell"), (1, "AXRow")], 9, around: [2, 1]) == .around && reached(inRow, 9) == .other
  out["the field for a fill"] = (try? fieldAt(["AXStaticText", "AXTextField", "AXLink"])) == 1 && (try? fieldAt(["AXTextField"])) == 0 && (try! fieldAt(["AXButton", "AXWindow"])) == nil
    && [["AXButton", "AXTextField"], ["AXImage", "AXButton", "AXTextField"], ["AXButton", "AXComboBox"]].allSatisfy { roles in code { _ = try fieldAt(roles) } == "bad-input" }

  // The menu item of a shortcut, by its place in the menus.
  func item(_ char: String, _ modifiers: Int?, on: Bool = true, code: Int? = nil) -> MenuKeys { MenuKeys(char: char, code: code, modifiers: modifiers, enabled: on) }
  func chosen(_ keys: String, _ items: MenuKeys...) -> Int? {
    items.indices.reduce(nil) { found, i in items[i].counts(for: parseChord(keys)!, after: found.map { items[$0] }) ? i : found }
  }
  func said(_ e: AXError) -> Int? { var e = e; return MenuKeys.modifiers(AXValueCreate(.axError, &e)!) }
  out["a shortcut's item: no modifiers named is none"] = chosen("cmd+s", item("S", MenuKeys.modifiers(0 as NSNumber))) == 0 && [AXError.noValue, .attributeUnsupported].allSatisfy { chosen("cmd+s", item("S", said($0))) == 0 }
  out["a shortcut's item: other modifiers, or not read"] = [1, 8, 16, said(.cannotComplete), said(.failure)].allSatisfy { chosen("cmd+s", item("S", $0)) == nil }
  out["a shortcut's item: one that is on goes first"] = chosen("cmd+w", item("W", 0, on: false), item("W", 0), item("W", 0)) == 1 && chosen("cmd+w", item("W", 0), item("W", 0, on: false)) == 0
  out["a shortcut's item: switched off when there is no other"] = chosen("cmd+w", item("N", 0), item("W", 0, on: false), item("W", 0, on: false)) == 1
  out["a shortcut's item: a sign that needs Shift"] = chosen("cmd++", item("+", 0)) == 0 && chosen("cmd++", item("+", 1)) == 0 && chosen("cmd++", item("+", 2)) == nil
  out["a shortcut's item: a letter with Shift"] = chosen("cmd+shift+s", item("S", 0), item("s", 1)) == 1 && chosen("cmd+shift+s", item("S", 0)) == nil
  out["a shortcut's item: by its key alone"] = chosen("ctrl+cmd+f", item("", 4, code: 3)) == 0 && chosen("ctrl+cmd+f", item("", 0, code: 3)) == nil && chosen("cmd++", item("=", 0, code: Int(parseChord("+")!.code))) == nil
  out["a shortcut's item: without Command"] = chosen("ctrl+s", item("S", 4), item("S", 12)) == 1

  // An attribute that did not come in time; one that is not there, or a place, says nothing.
  func late(_ e: AXError) -> Int { var e = e; let n = Late.count; Late.note(AXValueCreate(.axError, &e)! as AnyObject); return Late.count - n }
  var spot = CGPoint.zero
  let counted = Late.count
  Late.note(AXValueCreate(.cgPoint, &spot)! as AnyObject); Late.note("text" as AnyObject); Late.note(AXError.success)
  out["what did not come in time is counted"] = Late.count == counted && late(.cannotComplete) == 1 && late(.noValue) == 0 && late(.attributeUnsupported) == 0

  out["one that did not answer may be the right one"] = code { _ = try answered { Late.note(.cannotComplete); return 1 } } == "helper" && (try? answered { Late.note(.noValue); return 1 }) == 1
  out["either title is enough for our page"] = isNever(pid: 1, owner: "Safari", titles: ["claude-manager: Mouse & keyboard", ""]) && isNever(pid: 1, owner: "Safari", titles: ["", "claude-manager: Mouse & keyboard"]) && !isNever(pid: 1, owner: "Safari", titles: ["", "Inbox"])

  // Who gets the keys of a program, and what is asked for that, in order. Every answer after the last is the same.
  let ours = handle(100), another = handle(101), urlBar = handle(102), itself = handle(103)
  func gets(_ answers: [(AXError, AXUIElement?)], active: AXUIElement? = ours, _ told: AXError = .success, in up: [AXUIElement] = [ours, itself]) -> [String] {
    var asked: [String] = [], n = -1
    let keys = whoGetsKeys(in: ours, of: itself, named: { asked.append("named"); n += 1; let a = answers[min(n, answers.count - 1)]; Late.note(a.0); return a }, active: { asked.append("window"); return (told, active) }, around: { asked.append("around"); return [$0] + up })
    switch keys {
    case let .element(e): return asked + [CFEqual(e, urlBar) ? "address bar" : "?"]
    case .page: return asked + ["page"]
    case .nobody: return asked + ["nobody"]
    case .unknown: return asked + ["unknown"]
    }
  }
  out["keys: WebKit names nothing, so the page has them"] = gets([(.noValue, nil)]) == ["named", "window", "named", "page"]
  out["keys: the address bar is named"] = gets([(.success, urlBar)]) == ["named", "around", "named", "address bar"]
  out["keys: a time-out or an error is neither the page nor nobody"] = [[(.cannotComplete, nil)], [(.noValue, nil), (.cannotComplete, nil)], [(.failure, nil)], [(.attributeUnsupported, nil)]].allSatisfy { gets($0).last == "unknown" }
  out["keys: the program has none"] = gets([(.noValue, nil)], active: nil, .noValue).last == "nobody"
  out["keys: its window cannot be read"] = [AXError.cannotComplete, .failure, .attributeUnsupported, .success].allSatisfy { gets([(.noValue, nil)], active: nil, $0).last == "unknown" }
  out["keys: another window of the program has them"] = gets([(.noValue, nil)], active: another).last == "nobody" && gets([(.success, urlBar)], in: [another, itself]).last == "nobody"
  out["keys: the way up to the window broke off"] = gets([(.success, urlBar)], in: []).last == "unknown" && gets([(.success, urlBar)], in: [another]).last == "unknown"
  out["keys: they moved on meanwhile"] = [[(.success, urlBar), (.success, another)], [(.noValue, nil), (.success, urlBar)], [(.success, urlBar), (.noValue, nil)]].allSatisfy { gets($0).last == "unknown" }

  // A window with an address bar (2), and a page (3) that holds a group (4) with two fields (5, 6) and another one (7) with a third (8).
  let holds = [0: [1, 3], 1: [2], 3: [4, 7], 4: [5, 6], 7: [8]]
  func inPage(_ focused: Set<Int>, limit: Int = 4000, ms: UInt64 = 400, late: Int? = nil) -> (hit: Int?, read: [Int]) {
    var read: [Int] = []
    let hit = focusedInPage(handle(110), limit: limit, ms: ms) { el in
      let i = (0...8).first { CFEqual(handle(110 + $0), el) }!
      read.append(i)
      if i == late { Late.note(.cannotComplete); return nil }
      return (i == 3 ? "AXWebArea" : "AXGroup", focused.contains(i), (holds[i] ?? []).map { handle(110 + $0) })
    }
    return (hit.map { h in (0...8).first { CFEqual(handle(110 + $0), h) }! }, read)
  }
  out["page: its field, also a later one"] = inPage([5]) == (5, Array(0...8)) && inPage([8]).hit == 8
  out["page: the innermost of several"] = inPage([4, 6]).hit == 6 && inPage([3, 4, 5]).hit == 5 && inPage([3]).hit == 3
  out["page: what lies outside of it does not count"] = inPage([2]).hit == nil && inPage([0, 1, 2, 5]).hit == 5 && inPage([]).hit == nil
  out["page: two apart, or no answer: nobody"] = inPage([5, 8]).hit == nil && inPage([5, 6]).hit == nil && inPage([5], late: 8).hit == nil && inPage([5], late: 2).hit == nil
  out["page: it ends at its limits"] = inPage([4], limit: 5) == (nil, [0, 1, 2, 3, 4]) && inPage([4], limit: 7).hit == 4 && inPage([8], limit: 8).hit == nil && inPage([5], ms: 0) == (nil, [])

  // Which element that is: every question about it is noted.
  func judgedBy(_ keys: Keys, entered: AXUIElement?, says: Bool, finds: AXUIElement?) -> (keyed: Keyed?, asked: [String]) {
    var asked: [String] = []
    let keyed = Keyed(keys, entered: entered, says: { _ in asked.append("says"); return says }) { asked.append("search"); return finds }
    return (keyed, asked)
  }
  func isIt(_ x: (keyed: Keyed?, asked: [String]), _ el: AXUIElement?, _ asked: [String]) -> Bool { x.asked == asked && (el.map { e in x.keyed.map { CFEqual($0.el, e) } == true } ?? (x.keyed == nil)) }
  let field5 = handle(115), field8 = handle(118)
  out["the field entered last, without a search"] = isIt(judgedBy(.page, entered: field5, says: true, finds: field8), field5, ["says"])
  out["another one since, or none entered: a search"] = isIt(judgedBy(.page, entered: field5, says: false, finds: field8), field8, ["says", "search"]) && isIt(judgedBy(.page, entered: nil, says: true, finds: field8), field8, ["search"]) && isIt(judgedBy(.page, entered: nil, says: true, finds: nil), nil, ["search"])
  out["a named one: nothing is asked or searched"] = isIt(judgedBy(.element(urlBar), entered: field5, says: true, finds: field8), urlBar, []) && [Keys.nobody, .unknown].allSatisfy { isIt(judgedBy($0, entered: field5, says: true, finds: field8), nil, []) }
  do {
    let paged = judgedBy(.page, entered: field5, says: true, finds: nil).keyed!, named = judgedBy(.element(urlBar), entered: nil, says: true, finds: nil).keyed!
    out["the quick look: still the same one"] = paged.stands(.page) { CFEqual($0, field5) } && named.stands(.element(urlBar)) { _ in false }
    out["the quick look: the keys go elsewhere"] = !paged.stands(.page) { _ in false } && !paged.stands(.element(urlBar)) { _ in true } && !named.stands(.element(field5)) { _ in true } && !named.stands(.page) { _ in true } && [Keys.nobody, .unknown].allSatisfy { gone in !paged.stands(gone) { _ in true } && !named.stands(gone) { _ in true } }
  }

  // All of a Chrome-like program's tree: asked for once, and switched off again only by who switched it on.
  let manual = "AXManualAccessibility", enhanced = "AXEnhancedUserInterface"
  /// What was set on program 7 while `f` ran, which can also start that program anew or end it (nil).
  func tree(chrome: Bool = true, on: String? = nil, _ answers: [String: AXError] = [:], _ f: (WholeTree, _ start: (UInt64?) -> Void) -> Void) -> [String] {
    var set: [String] = [], started: UInt64? = 1
    f(WholeTree(calls: WholeTreeCalls(started: { _ in started }, chromeLike: { _ in chrome }, isOn: { $1 == on }, set: { set.append("\($1) \($2)"); return answers[$1] ?? .success })), { started = $0 })
    return set
  }
  func ask(_ w: WholeTree, _ stopped: Bool = false) -> String { code { try w.ask(7) { if stopped { throw Refused(.stopped, "") } } } }
  out["another program is not asked"] = tree(chrome: false) { w, _ in _ = ask(w, true); out["it does not count as Chrome-like"] = ask(w, true) == "ok" && !w.isChromeLike(7) && w.asked(7) == nil; w.letGo() } == []
  out["asked once, and switched off once"] = tree { w, _ in
    let from = nowNs()
    _ = ask(w); let at = w.asked(7); usleep(2_000)
    out["asking again starts no new wait"] = ask(w, true) == "ok" && w.isChromeLike(7) && at.map { $0 >= from } == true && w.asked(7) == at
    w.letGo(); w.letGo()
  } == ["\(manual) true", "\(manual) false"]
  out["after a release it is asked anew"] = tree { w, _ in _ = ask(w); w.letGo(); _ = ask(w) } == ["\(manual) true", "\(manual) false", "\(manual) true"]
  out["one that is on already is left on"] = [manual, enhanced].allSatisfy { flag in tree(on: flag) { w, _ in _ = ask(w, true); out["on already: \(flag) counts as asked"] = w.asked(7) != nil; w.letGo() } == [] }
  out["Chrome's own flag when it does not know the first"] = tree([manual: .attributeUnsupported, enhanced: .notImplemented]) { w, _ in _ = ask(w); w.letGo() } == ["\(manual) true", "\(enhanced) true", "\(enhanced) false"]
  out["neither known: nothing to wait for or switch off"] = tree([manual: .attributeUnsupported, enhanced: .attributeUnsupported]) { w, _ in
    _ = ask(w); _ = ask(w); out["neither known: not asked"] = w.asked(7) == nil && w.isChromeLike(7); w.letGo()
  } == ["\(manual) true", "\(enhanced) true"]
  out["the same number for a new program is asked anew"] = tree { w, start in _ = ask(w); start(2); _ = ask(w); w.letGo() } == ["\(manual) true", "\(manual) true", "\(manual) false"]
  out["a program that is gone is not touched"] = tree { w, start in _ = ask(w); start(nil); w.letGo(); _ = ask(w) } == ["\(manual) true"]
  out["one whose number another has now is not touched"] = tree { w, start in _ = ask(w); start(2); w.letGo() } == ["\(manual) true"]
  out["a brake before the flag: not set, and asked later"] = tree { w, _ in out["the brake's refusal comes through"] = ask(w, true) == "stopped" && w.asked(7) == nil; _ = ask(w) } == ["\(manual) true"]
  out["nothing is switched on after the last switching off"] = tree { w, _ in _ = ask(w); w.letGo(forGood: true); _ = ask(w) } == ["\(manual) true", "\(manual) false"]

  for chrome in [true, false] {
    _ = tree(chrome: chrome) { w, _ in
      let before = w.chromeLike(7); _ = ask(w); let looked = w.chromeLike(7); w.letGo()
      out["not looked at, Chrome-like or not: \(chrome)"] = before == nil && looked == chrome && w.chromeLike(7) == nil && !w.isChromeLike(7)
    }
  }

  // Names as `find` compares them, kinds and reading order.
  out["plain names"] = ["nama", " Nama: ", "NAMA *", "Nama…", "na\u{6D}a :"].allSatisfy { plainName($0) == "nama" } && plainName("Save  \u{A0} as") == "save as" && plainName("*") == "*" && plainName("Don't Save") != plainName("Save")
  func fits(_ kind: String, _ role: String, _ subrole: String = "") -> Bool { Kind(rawValue: kind)!.fits(role, subrole) }
  out["kinds"] = fits("button", "AXPopUpButton") && fits("menu", "AXPopUpButton") && fits("tab", "AXRadioButton", "AXTabButton") && !fits("tab", "AXRadioButton") && fits("text", "AXHeading") && !fits("button", "AXLink") && fits("row", "AXCell")
  func seen(_ name: String, _ x: CGFloat, _ y: CGFloat, _ role: String = "AXButton", inside: Int? = nil, first: Bool = false) -> Seen {
    Seen(el: AXUIElementCreateApplication(pid_t(9_000_000 + Int(x) * 1000 + Int(y))), role: role, subrole: "", name: name, frame: CGRect(x: x, y: y, width: 50, height: 20), secure: false, enabled: true, on: nil, inside: inside, first: first)
  }
  func meant(_ v: Json, _ all: [Seen]) -> [String] { matches(try! Named(v), all).map { "\($0.role) \(Int($0.frame.minX)),\(Int($0.frame.minY))" } }
  out["reading order"] = readingOrder([seen("d", 5, 60), seen("c", 200, 10), seen("b", 90, 18), seen("a", 10, 14)]).map(\.name) == ["a", "b", "c", "d"]
  out["an open sheet goes first"] = meant(["name": "save"], [seen("Save", 1, 1), seen("Save", 2, 200, first: true)]) == ["AXButton 2,200"]
  out["the whole name before a beginning"] = meant(["name": "invoice", "starts": true], [seen("Invoice 12", 1, 1), seen("Invoice", 2, 50)]) == ["AXButton 2,50"]
    && meant(["name": "invoice", "starts": true], [seen("Invoice 12", 1, 1), seen("My invoice", 2, 50)]) == ["AXButton 1,1"] && meant(["name": "invoice"], [seen("Invoice 12", 1, 1)]).isEmpty
  func begins(_ name: String, _ all: String...) -> [String] { beginnings(try! Named(["name": name]), all.enumerated().map { seen($1, 1, CGFloat($0 * 50)) }).map(\.name) }
  out["a beginning ends where a word or number does"] = begins("5", "56", "5.25", "5,000", "5½", "5 items", "5.", "5, 6") == ["5 items", "5.", "5, 6"] && begins("sav", "Saving…", "Saved").isEmpty && begins("total", "Total: 5", "My total 5") == ["Total: 5"]
    && begins("don", "Don't save", "Don’t save").isEmpty && begins("sign", "Sign-in failed", "Sign\u{2011}in", "Sign - now", "Sign-") == ["Sign - now", "Sign-"]
    && begins("5", "5 000", "5\u{A0}000", "5\u{202F}000", "5-6", "5 items") == ["5 items"] && begins("selesai dalam", "Selesai dalam 2.1 detik") == ["Selesai dalam 2.1 detik"]
  out["any is only for a wait"] = [["any": 1], ["any": true, "gone": true], ["any": true, "scroll": true], ["any": true, "to": ["name": "b"]]].allSatisfy { v in code { _ = try Wish((["named": ["name": "a"], "wait": 0, "scroll": false] as Json).merging(v) { $1 }) } == "bad-input" }
  out["a part with the same name is the same thing"] = meant(["name": "a"], [seen("A", 1, 1, "AXLink"), seen("A", 2, 1, inside: 0)]) == ["AXLink 1,1"]
  out["bad names"] = [["name": ""], ["name": 1], ["name": "a", "kind": "x"], ["name": "a", "nth": 0], ["name": "a", "starts": 1], ["name": String(repeating: "x", count: 201)]].allSatisfy { v in code { _ = try Named(v) } == "bad-input" }

  // Its own row first: two buttons of one name in two rows.
  func row(_ roles: [String], _ texts: [[String]]) -> [String] { ownRow(roles, own: "Hapus") { texts[$0] } }
  let inTable = ["AXButton", "AXCell", "AXRow", "AXTable", "AXWindow"], andi = row(inTable, [[], ["Hapus"], ["Andi", "Hapus"], ["x"], ["x"]]), budi = row(inTable, [[], ["Hapus"], ["Budi", "Hapus"], ["x"], ["x"]])
  out["the own row"] = andi == ["Andi", "Hapus"] && budi == ["Budi", "Hapus"]
  out["a list entry is a row"] = row(["AXButton", "AXGroup", "AXGroup", "AXList"], [[], ["Hapus"], ["Citra"], ["x"]]) == ["Citra"]
  out["no row"] = row(["AXButton", "AXGroup", "AXWindow"], [[], ["x"], ["x"]]).isEmpty && row(["AXButton", "AXList"], [["Hapus"], ["x"]]).isEmpty && row([], []).isEmpty
  func hashes(_ row: [String], _ target: Json = [:], _ more: Json = [:]) -> (hash: String, around: String) {
    let own: Json = ["name": "Hapus", "role": "AXButton", "row": row, "context": row + ["Kontak"]]
    return try! hashesOf((["title": "Kontak", "target": own.merging(target) { $1 }] as Json).merging(more) { $1 }, ["snap": "s"])
  }
  let one = hashes(andi)
  let busier = hashes(andi, ["context": andi + ["Kontak", "3 baru"]])
  out["the row is the target, the other texts are around it"] = hashes(budi).hash != one.hash && busier.hash == one.hash && busier.around != one.around && one.hash.count == 64 && one.around.count == 64
  let retitled = hashes(andi, [:], ["title": "Lain"])
  out["the title is around the target"] = retitled.hash == one.hash && retitled.around != one.around
  out["the title of our own page is another target"] = hashes(andi, [:], ["title": "Claude-Manager"]).hash != one.hash
  func drop(_ name: String, _ text: String) -> (hash: String, around: String) { hashes(andi, [:], ["to": ["name": name, "context": [text]] as Json]) }
  out["where a drag ends has both too"] = drop("A", "x").hash == drop("A", "y").hash && drop("A", "x").around != drop("A", "y").around && drop("A", "x").hash != drop("B", "x").hash
  func address(_ text: String) -> Json { ["enterIn": ["web": false, "text": text] as Json] }
  out["the view is in neither"] = hashes(andi, [:], ["view": ["image": "AAAA", "size": [1, 1]] as Json]) == one
  out["the crop and the address are in neither"] = hashes(andi, [:], ["crop": "AAAA"]) == one && hashes(andi, [:], address("a")) == hashes(andi, [:], address("ab"))
  let ofTarget: [Json] = [["name": "Simpan"], ["role": "AXLink"], ["subrole": "x"], ["help": "x"], ["secure": true], ["trash": true]]
  let ofProbe: [Json] = [["pid": 2], ["bundleId": "x"], ["effect": "Send"], ["on": true], ["enabled": false], address("")]
  out["everything else is the target"] = (ofTarget.map { hashes(andi, $0) } + ofProbe.map { hashes(andi, [:], $0) }).allSatisfy { $0.hash != one.hash && $0.around == one.around }

  // Still or not: the same twice, never two rounds that saw nothing.
  func rounds(_ ms: Int, _ all: [Calm?]) -> Int { var n = 0; try? settled(ms: ms, { _ in n += 1; return all[min(n, all.count) - 1] }, check: {}); return n }
  func calm(_ title: String, _ picture: String? = nil, _ window: CGWindowID = 1, focus: pid_t? = nil) -> Calm { Calm(windowId: window, title: title, focus: focus.map(AXUIElementCreateApplication), picture: picture.map { Tiles(width: 12, height: 4, parts: Array(repeating: Tiles.Part(repeating: UInt8($0)!), count: 3)) }) } // wider than a caret
  out["still when twice the same"] = rounds(5_000, [calm("a", "1")]) == 2
  out["any of the four differs: not still"] = calm("a", "1") != calm("a", "60") && calm("a", "1") != calm("a") && calm("a", "1") != calm("b", "1") && calm("a", "1") != calm("a", "1", 2) && calm("a") != calm("a", focus: 9_000_001)
  out["the same focus is the same"] = calm("a", focus: 9_000_001) == calm("a", focus: 9_000_001) && calm("a", focus: 9_000_002) != calm("a", focus: 9_000_001)
  out["still only after the last change"] = rounds(5_000, [calm("a", "1"), calm("a", "60"), calm("b", "60"), calm("b", "60")]) == 4
  out["a shade that no eye sees is still"] = rounds(5_000, [calm("a", "1"), calm("a", "5")]) == 2
  out["nothing seen is not still"] = (2...4).contains(rounds(200, [nil])) && code { try settled(ms: 900, { _ in nil }) { throw Refused(.paused, "") } } == "paused"

  // Which field gets an Enter.
  var reads = 0
  func enter(_ role: String, _ up: [String], secure: Bool = false, _ value: String = "example.com") -> String { enterField(role: role, up: up, secure: secure) { reads += 1; return value }.map { "\($0.web) \($0.text)" } ?? "none" }
  out["Enter in a page: its text is not read"] = enter("AXTextField", ["AXGroup", "AXWebArea", "AXScrollArea", "AXWindow"]) == "true " && enter("AXTextField", ["AXGroup"]) == "true " && enter("AXTextField", ["AXWindow"], secure: true) == "false " && reads == 0
  out["Enter in a field of the program itself"] = enter("AXTextField", ["AXToolbar", "AXWindow", "AXApplication"]) == "false example.com" && enter("AXTextArea", ["AXWindow"], String(repeating: "é", count: 999)) == "false " + String(repeating: "é", count: 300)
  out["Enter elsewhere"] = ["AXList", "AXOutline", "AXButton", ""].allSatisfy { enter($0, ["AXWindow"]) == "none" }
  out["never"] = isNever(pid: getpid(), owner: "x", title: "") && isNever(pid: 1, owner: "SecurityAgent", title: "") && isNever(pid: 1, owner: "Safari", title: "Mouse & keyboard · claude-manager") && isNever(pid: 1, owner: "Safari", title: "Mouse dan keyboard · claude-manager - Safari")
    && ["Inbox", "Overview · claude-manager", "Mouse & keyboard - Wikipedia"].allSatisfy { !isNever(pid: 1, owner: "Mail", title: $0) }
  out["clean"] = clean(" a\nb\u{202E}c ") == "a b c" && clean(String(repeating: "x", count: 999)).count == 200
  let q1: Json = ["ask": "a", "kind": "ask", "title": "T?", "lang": "id", "until": Date().timeIntervalSince1970 * 1000 + 9000]
  out["questions"] = code { guard try Question(q1).yes == "Ya, sekali ini", try Question(q1.merging(["kind": "allow"]) { $1 }).yes == "Ya" else { throw bad("") } } == "ok"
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

  // Which program is in front: AppKit drops its last answer only when the main run loop goes round, and an idle one sleeps. So it must have
  // gone round after each question; this shows it without switching programs. While it cannot, there is no answer instead of an old one.
  var rounds = 0, anew: [Bool] = [], blocked = false
  CFRunLoopAddObserver(CFRunLoopGetMain(), CFRunLoopObserverCreateWithHandler(nil, CFRunLoopActivity.beforeTimers.rawValue, true, 0) { _, _ in rounds += 1 }, .commonModes)
  Thread.detachNewThread {
    for _ in 1...3 { usleep(100_000); let before = rounds; _ = try? Front(); anew.append(rounds > before) }
    let hold = DispatchSemaphore(value: 0), holds = DispatchSemaphore(value: 0)
    DispatchQueue.main.async { holds.signal(); hold.wait() }
    holds.wait(); blocked = frontApp() == nil; hold.signal()
    DispatchQueue.main.async { CFRunLoopStop(CFRunLoopGetMain()) }
  }
  CFRunLoopRun()
  out["the program in front is asked anew each time"] = anew == [true, true, true]
  out["no old answer while the main thread is busy"] = blocked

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
