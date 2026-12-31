// What a hand does beyond one click, against a recorder and a made-up list. Called by `selfTest`: one entry per check.
import AppKit
import Carbon.HIToolbox

private let p = CGPoint(x: 10, y: 20), q = CGPoint(x: 200, y: 90)
private let click: Json = ["verb": "click", "snap": "s", "at": ["ref": 0]], drag: Json = ["verb": "drag", "snap": "s", "at": ["ref": 0], "to": ["ref": 1]]
private let scroll: Json = ["verb": "scroll", "snap": "s", "at": ["ref": 0]]
private func with(_ v: Json, _ more: Json) -> Json { v.merging(more) { $1 } }
private func key(_ keys: String, _ more: Json = [:]) -> Json { with(["verb": "key", "snap": "s", "keys": keys], more) }
private func after(_ s: Double, _ f: @escaping () -> Void) { DispatchQueue.global(qos: .userInteractive).asyncAfter(deadline: .now() + s, execute: f) }

/// Hands whose events only get written down. `during` comes right after each of them.
private final class Rig {
  let brake = Brake(), record = Recorder(), held: Held
  var during: (CGEvent) -> Void = { _ in }
  lazy var hands = Hands(brake: brake, held: held, renew: { false }) { [unowned self] e in record.add(e); brake.handle(e.type, e); during(e) }
  init(_ folder: URL) { held = Held(folder: folder); brake.onOwner = { [unowned self] _ in hands.release() } }

  func go(_ v: Json, ms: Int = 20_000, still: @escaping (Bool) throws -> Void = { _ in }, waits: () throws -> Void = {}) -> String {
    code { try hands.perform(try Act(v), at: p, to: q, run: brake.run(ms: UInt64(ms)), again: {}, still: still, waits: waits) }
  }
  func all(_ name: String) -> [Int] { record.all.map { $0[name] as? Int ?? -1 } }
  var types: [Int] { all("type") }
  var places: [CGPoint] { record.all.map { CGPoint(x: $0["x"] as! Double, y: $0["y"] as! Double) } }
  var times: [Double] { record.all.map { $0["ms"] as! Double } }
  /// The events of keys, without the move that proves the brake.
  var keys: [Json] { record.all.filter { [10, 11].contains($0["type"] as! Int) } }
  func have(_ flags: CGEventFlags) -> [Bool] { all("flags").map { $0 & Int(flags.rawValue) != 0 } }
  var hasNote: Bool { FileManager.default.fileExists(atPath: held.file.path) }
}

func handsTest(_ out: inout Json, _ folder: URL) {
  clickCases(&out, folder); noteCases(&out, folder); keyCases(&out, folder); letterCases(&out, folder); dragCases(&out, folder); endCases(&out, folder); wordCases(&out); scrollCases(&out)
}

private func clickCases(_ out: inout Json, _ folder: URL) {
  let three = Rig(folder), c = three.go(with(click, ["count": 3]))
  out["1 three clicks: states 1, 2, 3 at one place"] = c == "ok" && three.types == [5, 1, 2, 1, 2, 1, 2] && Array(three.all("clicks").dropFirst()) == [1, 1, 2, 2, 3, 3] && three.places.allSatisfy { $0 == p } && !three.hasNote
  let middle = Rig(folder), m = middle.go(with(click, ["button": "middle"]))
  out["2 a middle click is button 2, and nothing of the left one"] = m == "ok" && middle.types == [5, 25, 26] && middle.all("button").suffix(2) == [2, 2]

  let long = Rig(folder), l = long.go(with(click, ["ms": 300]))
  out["3 press and hold: one press, as long as asked"] = l == "ok" && long.types == [5, 1, 2] && (300...450).contains(long.times[2] - long.times[1])
  let cut = Rig(folder)
  cut.during = { if $0.type == .leftMouseDown { after(0.5) { cut.brake.handle(.mouseMoved, moved()) } } }
  let from = nowNs(), end = cut.go(with(click, ["ms": 2_000])), took = nowNs() - from
  out["3 the owner's hand ends a press and hold at once"] = end == "paused" && cut.types == [5, 1, 2] && !cut.hasNote && took < 900_000_000

  let wheel = Rig(folder), w = wheel.go(with(scroll, ["dx": 0, "dy": 50, "hold": ["cmd"]])), plain = wheel.go(with(scroll, ["dx": 0, "dy": 50]))
  out["10 a scroll with cmd, and the next one without"] = w == "ok" && plain == "ok" && wheel.types == [5, 22, 5, 22] && wheel.have(.maskCommand) == [false, true, false, false]
  let right = Rig(folder), r = right.go(with(click, ["hold": ["ctrl"]]))
  out["ctrl with a click is the left button with the flag"] = r == "ok" && right.types == [5, 1, 2] && right.have(.maskControl) == [false, true, true]
}

private func noteCases(_ out: inout Json, _ folder: URL) {
  /// What the next helper sends for a note, and that the note is gone then.
  func next(_ write: (Held) -> Void) -> Rig { let r = Rig(folder); write(r.held); r.held.releaseLeftover(post: r.record.add); return r }
  func left(_ down: Down) -> Rig { next { held in do { try held.write(down) } catch { log("no note: \(error)") } } }
  func old(_ text: String) -> Rig { next { do { try Data(text.utf8).write(to: $0.file) } catch { log("no note: \(error)") } } }

  let space = left(.key(49, flags: .maskCommand)), middle = left(.button(.middle, at: p, drag: false, flags: [])), ctrl = left(.button(.left, at: p, drag: false, flags: .maskControl))
  out["4 what a killed helper held is let go, without modifiers"] = space.types == [11] && space.all("key") == [49] && middle.types == [26] && middle.all("button") == [2] && ctrl.types == [2]
    && [space, middle, ctrl].allSatisfy { !$0.hasNote && $0.have([.maskCommand, .maskControl]) == [false] }
  let dragged = left(.button(.left, at: p, drag: true, flags: .maskAlternate))
  out["4 a drag goes back to its start first"] = dragged.types == [6, 2] && dragged.places == [p, p] && dragged.have(.maskAlternate) == [false, false] && !dragged.hasNote

  let right = old(#"{"right":true,"x":10,"y":20,"drag":false}"#), leftDrag = old(#"{"right":false,"x":10,"y":20,"drag":true}"#)
  out["5 a note of an older helper"] = right.types == [4] && !right.hasNote && leftDrag.types == [6, 2]
  let modifiers = [kVK_Shift, kVK_RightShift, kVK_Control, kVK_RightControl, kVK_Option, kVK_RightOption, kVK_Command, kVK_RightCommand]
  out["5 a broken note: three buttons and the modifiers"] = ["{broken", "[]", #"{"button":"fourth","x":1,"y":1}"#, #"{"key":-1}"#].allSatisfy { text in
    let r = old(text)
    return Set(r.types.prefix(3)) == [2, 4, 26] && r.all("key").dropFirst(3).sorted() == modifiers.sorted() && r.types.dropFirst(3).allSatisfy { $0 == 11 || $0 == 12 } && r.all("flags").dropFirst(3).allSatisfy { $0 == 0 || $0 == 256 } && !r.hasNote
  }
}

private func keyCases(_ out: inout Json, _ folder: URL) {
  let five = Rig(folder), f = five.go(key("right", ["times": 5])), downs = zip(five.keys, five.times.dropFirst()).filter { $0.0["type"] as? Int == 10 }.map(\.1)
  out["6 a key five times: whole presses, 30 ms apart"] = f == "ok" && five.keys.map { $0["type"] as! Int } == [10, 11, 10, 11, 10, 11, 10, 11, 10, 11] && five.keys.allSatisfy { $0["key"] as? Int == 124 && $0["again"] as? Int == 0 }
    && five.hands.typed == 5 && zip(downs, downs.dropFirst()).allSatisfy { $1 - $0 >= 30 }
  let two = Rig(folder)
  two.during = { _ in if two.keys.count == 4 { two.brake.set(stopped: true) } }
  let s = two.go(key("right", ["times": 5]))
  out["6 Stop after two: two are named, and no third"] = s == "stopped" && two.keys.count == 4 && two.hands.typed == 2 && two.hands.began
  let gone = Rig(folder), g = gone.go(key("right", ["times": 5]), still: { _ in if gone.keys.count == 6 { throw Refused(.changed, "") } })
  out["6 it looks before each press"] = g == "changed" && gone.keys.count == 6 && gone.hands.typed == 3
  // Each press puts the keyboard into the next field, as a Tab does.
  func tabs(_ next: @escaping (Int) -> Keys, in window: Set<AXUIElement>, secret: AXUIElement? = nil) -> (code: String, presses: Int) {
    let rig = Rig(folder), first = Keyed(next(0), entered: nil, says: { _ in false }) { nil }
    let c = rig.go(key("tab", ["times": 5]), still: { moving in
      let gets = next(rig.keys.count / 2)
      guard moving else { if case let .element(el) = gets, first?.el == el { return }; throw Refused(.changed, "") }
      let el = try keyAgain(gets, was: first, isIn: window.contains, isKeyWindow: { false }, says: { _ in false }, inPage: { nil })
      if try isSecret([el], subrole: { $0 == secret ? kAXSecureTextFieldSubrole as CFString : nil }) { throw Refused(.secure, "") }
    })
    return (c, rig.keys.count / 2)
  }
  let fields = (0..<6).map { AXUIElementCreateApplication(pid_t(9_600_000 + $0)) }
  out["6 Tab five times goes through five fields"] = tabs({ .element(fields[$0]) }, in: Set(fields)) == ("ok", 5)
  out["6 Tab: another window after two, and no third"] = tabs({ .element(fields[$0]) }, in: Set(fields[..<2])) == ("changed", 2) && tabs({ $0 < 2 ? .element(fields[$0]) : .nobody }, in: Set(fields)) == ("changed", 2)
  out["6 Tab: it stops in a password field"] = tabs({ .element(fields[$0]) }, in: Set(fields), secret: fields[2]) == ("secure", 2)

  let space = Rig(folder), ms = 1_000, h = space.go(key("space", ["ms": ms])), types = space.keys.map { $0["type"] as! Int }, again = space.keys.map { $0["again"] as! Int }
  let whole = (space.times.last ?? 0) - (space.times.dropFirst().first ?? 0), repeats = types.count - 2
  out["7 a held key: one press, its repeats marked, one end"] = h == "ok" && types.last == 11 && types.dropLast().allSatisfy { $0 == 10 } && again.first == 0 && again.dropFirst().dropLast().allSatisfy { $0 == 1 } && again.last == 0
    && space.keys.allSatisfy { $0["key"] as? Int == 49 } && whole >= 990 && whole < 1_200 && !space.hasNote
  // By the owner's own settings; with repeats switched off there are none.
  let delay = NSEvent.keyRepeatDelay, most = Int((Double(ms) / 1_000 - delay) / max(NSEvent.keyRepeatInterval, 0.01)) + 2
  out["7 as often as the keyboard would, not \(repeats)"] = delay < 0.9 ? (1...most).contains(repeats) : delay > 1.1 ? repeats == 0 : true

  let forWindow = ["cmd+k", "ctrl+a", "f5", "cmd+shift+s"], forField = ["a", "shift+a", "enter", "alt+f", "f"]
  out["13 only a shortcut or a function key needs no focused element"] = forWindow.allSatisfy { parseChord($0)?.isForWindow == true } && forField.allSatisfy { parseChord($0)?.isForWindow == false }
}

/// No keyboard sends several letters at once, and Calculator, for one, drops all but the first.
private func letterCases(_ out: inout Json, _ folder: URL) {
  func typing(_ text: String) -> Json { ["verb": "type", "snap": "s", "text": text] }
  func downs(_ r: Rig) -> [String] { r.keys.filter { $0["type"] as? Int == 10 }.map { let code = $0["key"] as! Int; return code == 0 ? $0["text"] as! String : "key \(code)" } }
  for (name, text, want) in [("10*9", "10*9", ["1", "0", "*", "9"]), ("marks and emoji", "é👨‍👩‍👧a", ["é", "👨‍👩‍👧", "a"]), ("Enter and Tab", "ab\n1\t2", ["a", "b", "key 36", "1", "key 48", "2"])] {
    let r = Rig(folder), c = r.go(typing(text)), sent = downs(r)
    out["14 one letter each time, \(name), not \(sent)"] = c == "ok" && sent == want && r.keys.count == 2 * want.count && r.hands.typed == text.unicodeScalars.count
  }
  let most = String((0..<textMax).map { Array("0123456789")[$0 % 10] }), long = Rig(folder), from = nowNs(), l = long.go(typing(most)), took = (nowNs() - from) / 1_000_000
  out["14 the longest text in time, \(took) ms"] = l == "ok" && downs(long).joined() == most && long.keys.count == 2 * textMax && took < 7_000
  let cut = Rig(folder)
  cut.during = { _ in if cut.keys.count == 10 { cut.brake.set(stopped: true) } }
  let s = cut.go(typing(String(most.prefix(120))))
  out["14 Stop after five letters: five are named, and no sixth"] = s == "stopped" && downs(cut) == ["0", "1", "2", "3", "4"] && cut.keys.count == 10 && cut.hands.typed == 5
}

private func dragCases(_ out: inout Json, _ folder: URL) {
  let r = Rig(folder); var looks = 0
  let c = r.go(with(drag, ["pauseMs": 1_000]), waits: { looks += 1 }), drags = r.record.all.filter { $0["type"] as? Int == 6 }
  let by = drags.map { $0["by"] as! [Int] }.reduce([0, 0]) { [$0[0] + $1[0], $0[1] + $1[1]] }
  out["11 a drag waits over its end"] = c == "ok" && r.types.last == 2 && r.places.last == q && r.times.last! - r.times[r.times.count - 2] >= 1_000 && looks >= 10 && by == [190, 70]
  let away = Rig(folder); looks = 0
  let end = away.go(with(drag, ["pauseMs": 1_000]), waits: { looks += 1; if looks == 3 { throw Refused(.changed, "") } })
  out["11 its end moves away meanwhile: back to the start, then let go"] = end == "changed" && away.types.suffix(2) == [6, 2] && away.places.suffix(2) == [p, p] && !away.hasNote
}

/// Whatever is held, and whatever ends it: the last event lets go, and the note is gone.
private func endCases(_ out: inout Json, _ folder: URL) {
  let holdings: [(name: String, act: Json, down: Int, up: Int)] = [("a press and hold", with(click, ["ms": 2_000]), 1, 2), ("the middle button", with(click, ["button": "middle"]), 25, 26), ("ctrl with the left button", with(click, ["hold": ["ctrl"]]), 1, 2),
    ("a right click", with(click, ["button": "right"]), 3, 4), ("a key", key("cmd+right", ["ms": 2_000]), 10, 11), ("a drag that waits", with(drag, ["pauseMs": 2_000]), 1, 2)]
  let ends: [(name: String, code: String, end: (Rig) -> Void)] = [("Stop", "stopped", { $0.brake.set(stopped: true) }), ("a lost connection", "helper", { $0.brake.newEpoch(); $0.hands.release() }), ("the lock screen", "locked", { $0.brake.set(locked: true) }),
    ("the time limit", "helper", { _ in usleep(620_000) }), ("the owner's hand", "paused", { $0.brake.handle(.mouseMoved, moved()) })]
  for h in holdings {
    for e in ends {
      let r = Rig(folder); var isOver = false
      func end() { if !isOver { isOver = true; e.end(r) } }
      let waits = h.act["pauseMs"] != nil
      if !waits { r.during = { if Int($0.type.rawValue) == h.down { end() } } }
      let c = r.go(h.act, ms: 600, waits: { if waits { end() } })
      let ups = r.types.filter { $0 == h.up }.count
      out["nothing stays held: \(h.name), \(e.name), not \(c) \(r.types.suffix(3))"] = isOver && c == e.code && r.types.last == h.up && ups == 1 && !r.hasNote && (!waits || r.places.last == p)
    }
  }
}

/// The same sentences as `badControl` and what it calls in src/desktop/desktop.gate.ts.
private func wordCases(_ out: inout Json) {
  func said(_ v: Json) -> String { do { _ = try Act(v); return "ok" } catch { return (error as? Refused)?.message ?? "\(error)" } }
  let held = "A button or key is held 100 ms to 10 s.", times = "A key is pressed 2 to 50 times, such as key right x5.", one = "Scroll by dx,dy, to an edge or to a name: one of them."
  let ctrl = "ctrl goes with a plain click or a scroll only: it is a right click.", clicks = "Three clicks are left clicks, and a middle click goes once.", single = "Press and hold is a single left click."
  let wrong: [(String, Json, String)] = [("count 4", with(click, ["count": 4]), "The click count is 1, 2 or 3."), ("ms 50", with(click, ["ms": 50]), held), ("ms 20000", key("a", ["ms": 20_000]), held), ("times 1", key("a", ["times": 1]), times), ("times 51", key("a", ["times": 51]), times),
    ("times and ms", key("a", ["times": 5, "ms": 500]), "Give a key either x5 or --for, not both."), ("edge and dy", with(scroll, ["edge": "top", "dx": 0, "dy": 5]), one), ("edge and until", with(scroll, ["edge": "top", "until": ["name": "a"]]), one),
    ("middle twice", with(click, ["button": "middle", "count": 2]), clicks), ("right three times", with(click, ["button": "right", "count": 3]), clicks), ("pause 6000", with(drag, ["pauseMs": 6_000]), "A drag pauses 1 ms to 5 s."),
    ("edge up", with(scroll, ["edge": "up"]), "An edge is top, bottom, left or right."), ("ctrl twice", with(click, ["hold": ["ctrl"], "count": 2]), ctrl), ("ctrl and a drag", with(drag, ["hold": ["ctrl"]]), ctrl), ("ctrl for long", with(click, ["hold": ["ctrl"], "ms": 500]), ctrl),
    ("hold and middle", with(click, ["button": "middle", "hold": ["shift"]]), "--hold does not work with a right or middle click."), ("ms twice", with(click, ["count": 2, "ms": 500]), single), ("ms with right", with(click, ["button": "right", "ms": 500]), single),
    ("button fourth", with(click, ["button": "fourth"]), "The button is left, right or middle.")]
  for (name, v, sentence) in wrong { out["12 \(name), not: \(said(v))"] = said(v) == sentence }
  let good = [with(click, ["count": 3]), with(click, ["button": "right", "count": 2]), with(click, ["ms": 100]), key("a", ["ms": 10_000]), key("a", ["times": 50]), with(drag, ["pauseMs": 5_000, "hold": ["alt"]]), with(scroll, ["edge": "left", "hold": ["ctrl"]]), with(scroll, ["until": ["name": "a", "kind": "row"]])]
  out["12 the limits themselves are allowed"] = good.allSatisfy { said($0) == "ok" }
}

// MARK: a list that is scrolled

/// 100 lines of 20 points in a view of 400. `growing`: 40 lines at first, 25 more each time its end comes near. `recycled`: only the lines in view are there, and nothing
/// but the bar tells that there are more.
private final class LongList {
  enum Kind { case whole, growing, recycled }
  private static let base: pid_t = 31_000_000, firstLine = 10 // above every real program: these elements are only names
  static let area = el(1), view = CGRect(x: 0, y: 0, width: 300, height: 400)
  private static let window = el(0), bar = el(2), list = el(3)
  let kind: Kind, lines: [String], canSet: Bool
  private(set) var offset = 0.0, sets = 0, wheels = 0
  private var made: Int, growsNs: UInt64?

  init(_ kind: Kind = .whole, canSet: Bool = true, lines: [String] = (1...100).map { "Line \($0)" }) { self.kind = kind; self.canSet = canSet; self.lines = lines; made = kind == .growing ? 40 : lines.count }
  private static func el(_ i: Int) -> AXUIElement { AXUIElementCreateApplication(base + pid_t(i)) }
  private var hidden: Double { Double(made) * 20 - Self.view.height }
  var place: Double { grow(); return offset / hidden }
  /// The new lines come a moment later, as from a server.
  private func grow() {
    guard let at = growsNs, nowNs() >= at else { return }
    growsNs = nil; made = min(lines.count, made + 25)
  }
  private func stand(_ to: Double) {
    grow()
    offset = min(hidden, max(0, to))
    if kind == .growing, made < lines.count, hidden - offset < 100, growsNs == nil { growsNs = nowNs() + 30_000_000 }
  }
  private func isThere(_ line: Int) -> Bool { line < made && (kind != .recycled || Self.view.intersects(at(line))) }
  private func at(_ line: Int) -> CGRect { CGRect(x: 0, y: Double(line) * 20 - offset, width: 280, height: 20) }
  func shows(_ name: String) -> Bool { lines.firstIndex(of: name).map { Self.view.contains(at($0)) } == true }

  private var rows: [AXUIElement] { lines.indices.filter(isThere).map { Self.el(Self.firstLine + $0) } }
  private func value(_ el: AXUIElement, _ name: String) -> AnyObject? {
    grow()
    let i = Int(axPid(el) - Self.base), isLine = i >= Self.firstLine, loose = kind == .recycled
    switch name {
    case kAXRoleAttribute: return (isLine ? kAXStaticTextRole : [kAXWindowRole, kAXScrollAreaRole, kAXScrollBarRole, kAXListRole][i]) as CFString
    case kAXParentAttribute: return i == 0 ? nil : isLine ? (loose ? Self.area : Self.list) : i == 1 ? Self.window : Self.area
    case kAXChildrenAttribute: return (i == 0 ? [Self.area] : i == 1 ? (loose ? rows : [Self.list]) + [Self.bar] : i == 3 ? rows : []) as CFArray
    case kAXContentsAttribute where i == 1 && !loose: return [Self.list] as CFArray
    case kAXVerticalScrollBarAttribute where i == 1: return Self.bar
    case kAXValueAttribute where i == 2: return place as CFNumber
    case kAXEnabledAttribute where i == 2 && loose: return kCFBooleanTrue
    default: return nil
    }
  }
  private func frame(_ el: AXUIElement) -> CGRect? {
    grow()
    switch Int(axPid(el) - Self.base) {
    case 0: return CGRect(x: 0, y: 0, width: 800, height: 600)
    case 1: return Self.view
    case 2: return CGRect(x: 285, y: 0, width: 15, height: 400)
    case 3: return CGRect(x: 0, y: -offset, width: 280, height: Double(made) * 20)
    case let i: return isThere(i - Self.firstLine) ? at(i - Self.firstLine) : nil
    }
  }
  private var calls: BehindCalls {
    var c = BehindCalls(actions: { _ in [] }, act: { _, _ in .actionUnsupported }, settable: { [self] el, name in canSet && el == Self.bar && name == kAXValueAttribute },
      set: { [self] _, _, to in sets += 1; stand((to as! Double) * hidden); return .success }, read: { [self] in value($0, $1) }, frame: { [self] in frame($0) }, inDocument: { _ in false },
      post: { _, _ in }, asked: { _ in nil }, fresh: { _, _ in }, keys: { _, _ in .nobody }, words: { _ in [] })
    c.listing = ListingCalls(read: { [self] el in
      guard let frame = frame(el), let role = value(el, kAXRoleAttribute) as? String else { return nil }
      let line = Int(axPid(el) - Self.base) - Self.firstLine
      return Element(fake: el, role: role, subrole: "", name: line >= 0 ? lines[line] : "", frame: frame, kids: axElements(value(el, kAXChildrenAttribute)), enabled: true)
    }, value: { [self] in value($0, $1) }, frame: { [self] in frame($0) }, ask: { _, _ in nil })
    return c
  }
  private var witness: WitnessCalls {
    WitnessCalls(windows: { [Win([kCGWindowNumber as String: 7, kCGWindowOwnerPID as String: 4242, kCGWindowBounds as String: CGRect(x: 0, y: 0, width: 800, height: 600).dictionaryRepresentation] as Json)].compactMap { $0 } },
      role: { [self] in (.success, value($0, kAXRoleAttribute) as? String) }, read: { [self] in value($0, $1) }, frame: { [self] in frame($0) }, settable: { [self] el, _ in canSet && el == Self.bar }, keys: { .nobody }, newest: { _ in },
      tiles: { _, _ in throw Refused(.permission, "") }, clipboard: { 0 }, pointer: { nil }, active: { nil })
  }

  /// As the helper does it: the real engine, then the real reader and judge. `front`: with a wheel. `still` is the look before each move.
  func run(_ more: Json, front: Bool = false, still: () throws -> Void = {}) -> (verdict: Verdict?, r: Refused?) {
    do {
      let act = try Act(with(scroll, more)), engine = BehindEngine(calls: calls)
      var aim = Aim(pid: 4242, window: 7, role: kAXScrollAreaRole, web: false, el: Self.area)
      if front { aim.hand = { [self] move in if case let .wheel(_, dy) = move { wheels += 1; stand(offset + dy) } } }
      let watch = try Watched(Want(act), of: Subject(pid: 4242, window: 7, el: Self.area, behind: !front), calls: witness, ledgers: Ledgers()) {}
      let left = try engine.send(Deed(act, front: front), to: aim, still: still, may: {}, deadlineNs: nowNs() + 12_000_000_000)
      watch.found = engine.found
      return (try watch.verdict(left: left), nil)
    } catch let e as Refused { return (nil, e) } catch { return (nil, Refused(.helper, "\(error)")) }
  }
}

private func scrollCases(_ out: inout Json) {
  let reached = Verdict.done(.goal), bottom: Json = ["edge": "bottom"], line: Json = ["until": ["name": "Line 80"]]
  let whole = LongList(), down = whole.run(bottom), stands = whole.place, again = whole.run(bottom), up = whole.run(["edge": "top"])
  out["8 to the bottom: the bar stands at 1, done"] = down.verdict == reached && stands == 1 && whole.offset == 0 && up.verdict == reached
  out["8 twice: at the end already"] = again.r?.code == .notFound && again.r?.message == "This is already scrolled all the way down." && again.r?.began == false
  let by = LongList(), moves = by.run(["dx": 0, "dy": 300]), loose = LongList(.recycled), looseMoves = loose.run(["dx": 0, "dy": 300])
  out["8 by 300 points in a list whose length is told, and in one with only a bar"] = moves.verdict == .done(.bar) && abs(by.offset - 300) < 1 && looseMoves.verdict == .done(.bar) && loose.offset > 0
  let grows = LongList(.growing), all = grows.run(bottom)
  out["8 a list that grows meanwhile is scrolled on, \(grows.sets) times"] = all.verdict == reached && grows.place == 1 && grows.shows("Line 100") && (4...10).contains(grows.sets)
  let front = LongList(canSet: false), turned = front.run(bottom, front: true), behind = LongList(canSet: false).run(bottom)
  out["8 without a bar that can be set: by the wheel until nothing moves twice, \(front.wheels) times"] = front.wheels == 3 && front.shows("Line 100") && turned.r == nil && turned.verdict != nil
  out["8 the same behind: refused, nothing moved"] = behind.r?.message == cannotScroll.message && behind.r?.began == false

  for (name, kind) in [("is there", LongList.Kind.whole), ("grows", .growing), ("has only what is in view", .recycled)] {
    let list = LongList(kind), got = list.run(line)
    out["9 to a name in a list that \(name): in view, done; not \(got)"] = got.verdict == reached && list.shows("Line 80")
  }
  let wheel = LongList(.growing, canSet: false), turnedTo = wheel.run(line, front: true)
  out["9 to a name by the wheel, \(wheel.wheels) times, not \(turnedTo)"] = turnedTo.verdict == reached && wheel.shows("Line 80") && wheel.wheels > 0
  let none = LongList(), missing = none.run(["until": ["name": "Line 800"]])
  out["9 no such name: not found, and it says where the list stands, not \(missing.r?.message ?? "")"] = missing.r?.code == .notFound && missing.r?.message == "Nothing there has this name. The list stays where the search ended." && missing.r?.began == true && none.place == 1
  let twice = LongList(lines: (1...100).map { $0 % 50 == 0 ? "Total" : "Line \($0)" }), two = twice.run(["until": ["name": "Total"]]), second = twice.run(["until": ["name": "Total", "nth": 2]])
  out["9 two of the name: ambiguous, nothing moved; or the one asked for"] = two.r?.code == .ambiguous && two.r?.began == false && second.verdict == reached && twice.place > 0.9
  let seen = LongList(), there = seen.run(["until": ["name": "Line 3"]])
  out["9 in view already: nothing moves"] = there.verdict == reached && seen.sets == 0
  var looks = 0
  let ended = LongList(), stop = ended.run(["until": ["name": "Line 800"]], still: { looks += 1; if looks == 3 { throw Refused(.stopped, "") } })
  out["9 an end meanwhile: no further"] = stop.r?.code == .stopped && stop.r?.began == true && ended.sets == 2
}
