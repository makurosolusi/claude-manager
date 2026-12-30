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
  out["5 a window that ignores it is never done"] = ignored.allSatisfy { $0 == .sent }
  let near = mac(CGRect(x: 2, y: 42, width: 400, height: 300)), far = mac(CGRect(x: 3, y: 40, width: 400, height: 300)); near.ignoresAll = true; far.ignoresAll = true
  out["5 two points off are the same place, three are not"] = (try? step(near).run(.move(CGPoint(x: 0, y: 40))).verdict) == .done(.goal) && (try? step(far).run(.move(CGPoint(x: 0, y: 40))).verdict) == .sent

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
  return out
}
