// Moving, sizing, putting away and closing windows of the made-up Mac of PlaceTrial.swift.
import AppKit

func windowTest() -> [String: Bool] {
  TrialClock.start(); defer { TrialClock.stop() }
  var out: [String: Bool] = [:]
  let start = CGRect(x: 100, y: 100, width: 400, height: 300), other = CGRect(x: 1300, y: 0, width: 400, height: 300)
  func mac(_ frame: CGRect = start) -> MadeUpMac { MadeUpMac([.init(id: 10, pid: MadeUpMac.letter, title: "Letter", frame: frame), .init(id: 11, pid: MadeUpMac.letter, title: "Second", frame: start)]) }
  func step(_ mac: MadeUpMac, _ check: @escaping () throws -> Void = {}) -> WindowStep { WindowStep(MadeUpMac.el(10), id: 10, pid: MadeUpMac.letter, mac.calls, check: check) }
  /// The frame it was given is the one it holds, and that is said.
  func lies(_ op: WindowOp, from: CGRect = start, at want: CGRect) -> Bool {
    let mac = mac(from), got = try? step(mac).run(op)
    return got?.verdict == .done(.goal) && got?.holds == want && mac.windows[0].frame == want && mac.windows[1].frame == start
  }

  out["5 a window lies where it was put, with the size it was given"] = lies(.move(CGPoint(x: 0, y: 40)), at: CGRect(x: 0, y: 40, width: 400, height: 300)) && lies(.size(CGSize(width: 900, height: 700)), at: CGRect(x: 100, y: 100, width: 900, height: 700))
  let stubborn = mac(); stubborn.ignoresAll = true
  let ignored = [.move(CGPoint(x: 0, y: 40)), .size(CGSize(width: 900, height: 700)), .fill, .left, .right, .min, .full].map { (op: WindowOp) in try? step(stubborn).run(op).verdict }
  out["5 a window that ignores it is never done"] = ignored.allSatisfy { $0 == .other }
  let near = mac(CGRect(x: 2, y: 42, width: 400, height: 300)), far = mac(CGRect(x: 3, y: 40, width: 400, height: 300)); near.ignoresAll = true; far.ignoresAll = true
  out["5 two points off are the same place, three are not"] = (try? step(near).run(.move(CGPoint(x: 0, y: 40))).verdict) == .done(.goal) && (try? step(far).run(.move(CGPoint(x: 0, y: 40))).verdict) == .other

  let small = mac(); small.widest = 800
  let held = try? step(small).run(.size(CGSize(width: 900, height: 700)))
  out["6 a size that is not allowed is told as another one, with what the window holds"] = held?.verdict == .other && held?.holds?.size == CGSize(width: 800, height: 700)

  out["7 left, right and fill keep the menu bar and the Dock free, on the display of the window"] = lies(.left, from: other, at: CGRect(x: 1200, y: -75, width: 800, height: 975)) && lies(.right, from: other, at: CGRect(x: 2000, y: -75, width: 800, height: 975))
    && lies(.fill, from: other, at: CGRect(x: 1200, y: -75, width: 1601, height: 975)) && lies(.left, at: CGRect(x: 0, y: 25, width: 600, height: 800))
  let away = mac(), wide = mac()
  out["7 a window is minimised, or fills the whole screen"] = (try? step(away).run(.min).verdict) == .done(.goal) && away.windows[0].minimised && !away.windows[1].minimised && (try? step(wide).run(.full).verdict) == .done(.goal) && wide.full == [10]

  let saved = mac(), gone = try? step(saved).run(.close)
  out["8 a window that closes is gone"] = gone?.verdict == .done(.windowGone) && gone?.asks == nil && saved.windows.map(\.id) == [11] && saved.done == [kAXPressAction]
  let held3 = mac(); held3.closes = .takenOut
  out["8 a window that closes is gone, though its program holds on to it"] = (try? step(held3).run(.close).verdict) == .done(.windowGone) && held3.windows.count == 2
  for (what, change) in [("is minimised", { $0.windows[0].minimised = true }), ("is hidden with its program", { $0.hidden = [MadeUpMac.letter] }), ("goes with its desktop", { $0.windows[0].elsewhere = true })] as [(String, (MadeUpMac) -> Void)] {
    let mac = mac(); mac.closes = .ignores
    var calls = mac.calls
    let press = calls.press
    calls.press = { change(mac); return press($0, $1) }
    out["8 a window that \(what) as its button is pressed is not closed"] = (try? WindowStep(MadeUpMac.el(10), id: 10, pid: MadeUpMac.letter, calls, check: {}).run(.close).verdict) == .sent
  }
  let quiet = mac(); var silent = quiet.calls, asked = 0
  let drawn = silent.drawn
  silent.drawn = { asked += 1; return asked == 1 ? [] : drawn() }
  let unknown = try? WindowStep(MadeUpMac.el(10), id: 10, pid: MadeUpMac.letter, silent, check: {}).run(.close)
  out["8 a window that closes is gone, though macOS did not say before that it was there"] = asked > 1 && unknown?.verdict == .done(.windowGone)
  // The other way round: no answer after the press is not a window that is gone. `mute`: which desktop a window is on.
  for mute in [false, true] {
    let away = mac(); away.closes = .ignores
    var calls = away.calls, began = false
    let all = calls.all, press = calls.press
    calls.press = { began = true; away.windows[0].elsewhere = true; return press($0, $1) }
    if mute { calls.keeps = { _ in !began } } else { calls.all = { began ? [] : all() } }
    let told = try? WindowStep(MadeUpMac.el(10), id: 10, pid: MadeUpMac.letter, calls, check: {}).run(.close)
    out["8 a window that leaves the screen while macOS does not say \(mute ? "where the windows are" : "which there are") is not closed"] = told?.verdict == .sent
  }
  let unsaved = mac(); unsaved.closes = .asks
  let asks = try? step(unsaved).run(.close)
  out["8 a window with something unsaved stays, and its question is told but not answered"] = asks?.verdict == .sent && asks?.asks?["text"] as? String == "Keep the changes?" && asks?.asks?["buttons"] as? [String] == ["Save", "Delete"]
    && unsaved.windows.count == 2 && unsaved.done == [kAXPressAction]
  let deaf = mac(), fixed = mac(); deaf.closes = .ignores; fixed.closes = .never
  out["8 a window that ignores its close button is not done, and one without a button is refused"] = (try? step(deaf).run(.close)).map { $0.verdict == .sent && $0.asks == nil } == true && refusal { _ = try step(fixed).run(.close) }?.code == .disabled && fixed.done.isEmpty
  for (what, how) in [("ignores its close button", .ignores), ("asks first", .asks)] as [(String, MadeUpMac.Closes)] {
    let away = mac(); away.closes = how
    TrialClock.after(1) { away.windows[0].elsewhere = true }
    out["8 a window that \(what) and goes with its desktop meanwhile is not closed"] = (try? step(away).run(.close).verdict) == .sent
  }
  let held2 = mac(), stopped = step(held2) { throw Refused(.stopped, "Stopped.") }
  out["8 nothing goes out once the brake is on"] = [.close, .min, .fill].allSatisfy { (op: WindowOp) in refusal { _ = try stopped.run(op) }?.code == .stopped } && held2.done.isEmpty && !stopped.began

  func said(_ v: Json) -> String? { refusal { _ = try Act((["verb": "window", "snap": "s"] as Json).merging(v) { $1 }) }?.message }
  let ops = "A window takes move, size, fill, left, right, min, full or close.", stray = "Only move takes x,y and only size a width and height."
  let move = "A window is moved to x,y from -20000 to 20000: window move 0,40", size = "A window is 100 to 10000 points wide and high: window size 900x700"
  out["14 a window step that cannot be is refused in the words of the dashboard"] = said(["op": "x"]) == ops && said([:]) == ops && said(["op": "fill", "x": 1]) == stray && said(["op": "move", "x": 1, "y": 1, "w": 200]) == stray
    && said(["op": "move", "x": 30000, "y": 0]) == move && said(["op": "move", "x": 1.5, "y": 0]) == move && said(["op": "move"]) == move && said(["op": "size", "w": 50, "h": 50]) == size && said(["op": "size", "w": 10_001, "h": 700]) == size
    && [["op": "move", "x": -20000, "y": 20000], ["op": "size", "w": 100, "h": 10_000], ["op": "close"]].allSatisfy { said($0 as Json) == nil }
  let title = "Letter to the bank", target = windowTarget(Element(fake: MadeUpMac.el(10), role: kAXWindowRole, subrole: kAXStandardWindowSubrole, name: title, frame: start, kids: [], enabled: true), title, secure: false)
  out["8 what is asked about a window does not name it"] = target["name"] as? String == "" && target["role"] as? String == kAXWindowRole
  out.merge(oneOfSeveralTest()) { $0 && $1 }
  return out
}

/// Two windows of one title, the newer one (11) over the older one (10), which was chosen.
private func oneOfSeveralTest() -> [String: Bool] {
  typealias W = MadeUpMac.Window
  var out: [String: Bool] = [:]
  let older = CGRect(x: 300, y: 200, width: 500, height: 400), newer = CGRect(x: 200, y: 100, width: 500, height: 400), display = CGRect(x: 0, y: 0, width: 1200, height: 900)
  let old = W(id: 10, pid: MadeUpMac.letter, title: "surat.rtf", frame: older, subrole: kAXStandardWindowSubrole), new = W(id: 11, pid: MadeUpMac.letter, title: "surat.rtf", frame: newer, subrole: kAXStandardWindowSubrole)
  let sheet = W(id: 12, pid: MadeUpMac.letter, title: "", frame: CGRect(x: 400, y: 230, width: 300, height: 150), sheetOf: 10), newSheet = W(id: 13, pid: MadeUpMac.letter, title: "", frame: CGRect(x: 310, y: 130, width: 280, height: 150), sheetOf: 11)
  let menu = W(id: 14, pid: MadeUpMac.letter, title: "", frame: CGRect(x: 750, y: 300, width: 200, height: 150), layer: 101), panel = W(id: 15, pid: MadeUpMac.letter, title: "Colours", frame: CGRect(x: 700, y: 500, width: 200, height: 200), layer: 3, subrole: kAXFloatingWindowSubrole)
  /// `mute`: the program does not name its windows in time.
  func scene(_ windows: [W], behind: Bool = true, mute: Bool = false) throws -> Scene {
    let mac = MadeUpMac(windows); mac.focused[MadeUpMac.letter] = 10
    var calls = mac.calls
    let front = try Front(behind ? Pin(pid: MadeUpMac.letter, windowId: 10) : nil, nil, calls), value = calls.value
    if mute { calls.value = { el, name in if name == kAXWindowsAttribute { Late.note(.cannotComplete); return nil }; return value(el, name) } }
    return try Scene(of: front, on: display, all: calls.drawn(), behind: behind, calls)
  }
  func shows(_ windows: [W], _ ids: [CGWindowID], _ area: CGRect = older, behind: Bool = true, mute: Bool = false) -> Bool {
    (try? scene(windows, behind: behind, mute: mute)).map { $0.windows.map(\.id) == ids && $0.area == area } == true
  }
  let drawn = MadeUpMac([new, old]).calls.drawn(), mixed = Scene(10, frame: older, display: display, all: drawn)
  out["several 1 the older window alone is in the picture and bounds the list, where all that is drawn shows both"] = shows([new, old], [10]) && mixed.windows.map(\.id) == [11, 10] && mixed.area == older.union(newer)
  out["several 2 its sheet is in the picture, the sheet of the newer one is not"] = shows([newSheet, new, sheet, old], [12, 10])
  out["several 2 its menu and a panel of the program are in the picture"] = shows([menu, panel, new, old], [14, 15, 10], older.union(menu.frame).union(panel.frame))
  out["several 5 one window is as before, also when the program is slow"] = shows([old], [10]) && shows([old], [10], mute: true)
  out["several the one in front has no other in its picture, and stays as drawn when the program is slow"] = shows([new, old], [10], behind: false) && shows([menu, old], [14, 10], older.union(menu.frame), behind: false, mute: true)
  out["several from behind nothing is shown when the program does not say what is what"] = refusal { _ = try scene([new, old], mute: true) }?.code == .changed
  let alone = try? scene([new, old]), under = CGPoint(x: 500, y: 300), free = CGPoint(x: 750, y: 550)
  out["several a press on a pixel under the newer window is refused, beside it not"] = alone.map { $0.isCovered(under, in: drawn) && !$0.isCovered(free, in: drawn) } == true
  let hung = [menu, new, old], open = try? scene(hung)
  out["several a press on its menu is not refused"] = open?.isCovered(CGPoint(x: 800, y: 350), in: MadeUpMac(hung).calls.drawn()) == false
  return out
}
