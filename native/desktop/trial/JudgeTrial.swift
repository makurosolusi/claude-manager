// Checks the rule for the result of a step with made-up witnesses and a clock of its own. One line per check; exit 1 when one fails.
import CoreGraphics
import Foundation

/// 20 × 13 tiles of 64 points each. The button lies in tile 42, the field in 102 to 104.
private let window = CGRect(x: 100, y: 50, width: 1280, height: 800), button = CGRect(x: 240, y: 190, width: 40, height: 20), field = CGRect(x: 240, y: 382, width: 160, height: 20)
private let onButton = 42, onField = 103, clock = 5, count = 44, other = 200

private func tiles(_ changed: [Int: Int] = [:], height: Int = 100) -> Tiles {
  Tiles(width: 160, height: height, hashes: (0..<20 * ((height + 7) / 8)).map { UInt64(changed[$0] ?? 0) })
}
private func witness(_ change: (inout Witness) -> Void = { _ in }) -> Witness {
  var w = Witness(windowThere: true, window: window, title: "Trial", windows: [7], targetThere: true, target: button, name: "Save", keys: "page", keysInField: false, tiles: tiles())
  change(&w)
  return w
}
/// One look before and one after. Every part counts as still unless said otherwise, so that `sent` means more.
private func said(_ want: Want, left: Bool = true, proven: (Weak) -> Bool = { _ in true }, from: (inout Witness) -> Void = { _ in }, _ change: (inout Witness) -> Void) -> Verdict {
  let before = witness(from)
  var after = before
  change(&after)
  return judge(want, before, after, left: left, proven: proven)
}

private typealias Told = (verdict: Verdict, slept: Int, ms: Int)
private func ns(_ ms: Int) -> UInt64 { UInt64(ms) * 1_000_000 }
/// One window and the steps in it, one after the other.
private struct Row {
  var ledger = Stillness(), ms = 1_000_000
  mutating func look(_ w: Witness) { ledger.see(at: ns(ms), w) }
  /// `world`: what is to be seen so many ms after this step, or before it.
  mutating func step(_ want: Want = .press, left: Bool = true, _ world: (Int) -> Witness) -> Told {
    let zero = ms, before = world(-1)
    var now = ns(zero), slept = 0
    ledger.see(at: ns(zero - 1), before)
    ledger.step(at: now)
    func since() -> Int { Int(now / 1_000_000) - zero }
    let verdict = watched(want, before, left: left, &ledger, now: { now }, sleep: { now += $0; slept += 1 }, look: { world(since()) })
    ms = zero + since()
    return (verdict, slept, since())
  }
  /// Everything in it stood for 2 s.
  static func proven() -> Row { var row = Row(); for _ in 0...10 { row.look(witness()); row.ms += 200 }; return row }
}
/// The first step in a window. `seen`: since when somebody looked, every 100 ms.
private func step(_ want: Want = .press, left: Bool = true, seen: Int = 0, _ world: (Int) -> Witness) -> Told {
  var row = Row()
  let zero = row.ms
  for ms in stride(from: -seen, to: -1, by: 100) { row.ms = zero + ms; row.look(world(ms)) }
  row.ms = zero
  return row.step(want, left: left, world)
}
private func picture(_ changed: [Int: Int]) -> Witness { witness { $0.tiles = tiles(changed) } }

private var failed = false
private func check(_ name: String, _ parts: [(String, Bool)]) {
  let wrong = parts.filter { !$0.1 }.map(\.0)
  print(wrong.isEmpty ? "ok   \(name)" : "FAIL \(name): \(wrong.joined(separator: "; "))")
  if !wrong.isEmpty { failed = true }
}

private let gone: (inout Witness) -> Void = { $0.targetThere = false; $0.target = nil }
private let everything: (inout Witness) -> Void = { gone(&$0); $0.windows = [7, 8]; $0.on = 1; $0.keys = "field"; $0.keysInField = true; $0.keysFrame = field; $0.title = "x"; $0.name = "x"; $0.tiles = tiles([count: 1]) }
private let nothingRead: (inout Witness) -> Void = { $0 = Witness() }
/// As every field but the window's own is set, so that one that got lost afterwards would show.
private let full: (inout Witness) -> Void = { $0.on = 0; $0.selected = false; $0.open = false; $0.text = "abc"; $0.count = 3; $0.caret = NSRange(location: 1, length: 0); $0.barX = 0; $0.barY = 0; $0.clipboard = 4 }
private let all: [Want] = [.press, .menu, .drag, .hover, .key, .copy, .fill("abc"), .type("abc"), .scroll(x: false, y: true), .draw]

private func strongCases() {
  check("1 the target is gone after a press", [("alone", said(.press, gone) == .done(.targetGone)), ("whatever else changed", said(.press, everything) == .done(.targetGone)),
    ("with its window", said(.press) { gone(&$0); $0.windowThere = false } == .done(.windowGone))])
  check("2 it never left", [("target gone", said(.press, left: false, gone) == .failed), ("nothing is looked at", step(left: false) { _ in witness(gone) }.slept == 0)] + all.map { ("\($0)", said($0, left: false, everything) == .failed) })
  check("3 nothing changed", all.filter { if case .fill = $0 { return false } else { return true } }.flatMap { [("\($0)", said($0, from: full) { _ in } == .sent), ("\($0), never left", said($0, left: false, from: full) { _ in } == .failed)] })
  check("7 nothing could be read after the step", all.map { ("\($0)", said($0, from: full, nothingRead) == .sent) })
  check("8 read only after the step", all.filter { if case .fill = $0 { return false } else { return true } }.flatMap { want in
    [("\(want): all of it", judge(want, Witness(), witness { full(&$0); $0.windows = [7, 8]; $0.targetThere = false; $0.windowThere = false }, left: true) { _ in true } == .sent), ("\(want): more of it", said(want, full) == .sent)]
  })

  check("9 fill", [("shown", said(.fill("Rina"), from: { $0.text = "" }) { $0.text = "Rina" } == .done(.text)), ("another text", said(.fill("Rina"), from: { $0.text = "" }) { $0.text = "Rin" } == .other),
    ("the old text", said(.fill("Rina"), from: { $0.text = "abc" }) { _ in } == .other), ("not readable", said(.fill("Rina"), from: { $0.text = "" }) { $0.text = nil } == .sent),
    ("written in another way by the field", said(.fill("0812 34"), from: { $0.text = "" }) { $0.text = "0812-34" } == .sent), ("shown a little later", step(.fill("Rina")) { ms in witness { $0.text = ms < 100 ? "" : "Rina" } }.verdict == .done(.text))])
  check("10 type", [("there already", said(.type("Rina"), from: { $0.text = "Rina" }) { _ in } == .sent), ("changed and holds it", said(.type("Rina"), from: { $0.text = "abc" }) { $0.text = "Rina" } == .done(.text)),
    ("only the number, as many more", said(.type("Rina"), from: { $0.count = 3 }) { $0.count = 7 } == .done(.text)), ("another number", said(.type("Rina"), from: { $0.count = 3 }) { $0.count = 6 } == .sent),
    ("a number as macOS counts", said(.type("é😀"), from: { $0.count = 0 }) { $0.count = 3 } == .done(.text)), ("another text", said(.type("Rina"), from: { $0.text = "abc" }) { $0.text = "ab" } == .sent), ("only the picture", said(.type("Rina")) { $0.tiles = tiles([other: 1]) } == .sent)])
  let box: (inout Witness) -> Void = { $0.stateful = true; $0.on = 0 }
  check("11 a check box", [("on", said(.press, from: box) { $0.on = 1 } == .done(.state)), ("only the picture", said(.press, from: box) { $0.tiles = tiles([count: 1]) } == .sent), ("its state cannot be read", said(.press, from: { $0.stateful = true }) { $0.tiles = tiles([count: 1]) } == .sent),
    ("a tab is selected", said(.press, from: { $0.selected = false }) { $0.selected = true } == .done(.state)), ("a triangle opens", said(.press, from: { $0.open = false }) { $0.open = true } == .done(.state))])
  let typing: (inout Witness) -> Void = { full(&$0); $0.keys = "field"; $0.keysInField = true; $0.keysFrame = field; $0.target = field }
  check("12 a key", [("caret", said(.key, from: typing) { $0.caret = NSRange(location: 2, length: 0) } == .done(.caret)), ("text", said(.key, from: typing) { $0.text = "ab"; $0.caret = nil } == .done(.text)),
    ("another element", said(.key, from: typing) { $0.keys = "button"; $0.keysInField = false } == .done(.keys)), ("the picture", said(.key) { $0.tiles = tiles([other: 1]) } == .done(.picture)),
    ("a press brings the keys into a field", said(.press) { $0.keys = "field"; $0.keysInField = true } == .done(.keys)), ("but only into a field", said(.press) { $0.keys = "button" } == .sent),
    ("a press on the field that has them already", said(.press, from: typing) { $0.targetHasKeys = true } == .done(.keys)), ("a press beside it", said(.press, from: typing) { $0.targetHasKeys = false } == .sent)])
  let more: (inout Witness) -> Void = { $0.windows = [7, 8] }, drawn: (inout Witness) -> Void = { $0.tiles = tiles([other: 1]) }, down = Want.scroll(x: false, y: true)
  check("13 menu, drag and hover", [("menu", said(.menu, more) == .done(.newWindow)), ("menu, only the picture", said(.menu, drawn) == .sent), ("a window less is none new", said(.menu) { $0.windows = [] } == .sent),
    ("drag, a new window", said(.drag, more) == .sent), ("drag, the piece moved", said(.drag) { $0.target = button.offsetBy(dx: 90, dy: 0) } == .done(.moved)), ("drag, the piece is gone", said(.drag, gone) == .done(.targetGone)),
    ("hover, a new window", said(.hover, more) == .done(.newWindow)), ("hover, the picture", said(.hover, drawn) == .done(.picture)), ("hover, the target moved", said(.hover) { $0.target = button.offsetBy(dx: 9, dy: 0) } == .sent)])
  check("14 copy and scroll", [("clipboard", said(.copy, from: full) { $0.clipboard = 5 } == .done(.clipboard)), ("only the picture", said(.copy, from: full, drawn) == .sent), ("a press does not copy", said(.press, from: full) { $0.clipboard = 5 } == .sent),
    ("bar", said(down, from: full) { $0.barY = 0.2 } == .done(.bar)), ("a page without a bar", said(down, from: { $0.target = nil }, drawn) == .done(.picture)), ("only its title", said(down) { $0.title = "x" } == .sent)])
  let both = Want.scroll(x: true, y: true), noBarX: (inout Witness) -> Void = { full(&$0); $0.barX = nil }
  check("23 a scroll is done when every way that was asked for moved", [("both", said(both, from: full) { $0.barX = 0.2; $0.barY = 0.2 } == .done(.bar)), ("only down", said(both, from: full) { $0.barY = 0.2 } == .sent), ("only to the right", said(both, from: full) { $0.barX = 0.2 } == .sent),
    ("one bar cannot be read", said(both, from: noBarX) { $0.barY = 0.2 } == .sent), ("nor later", said(both, from: full) { $0.barX = nil; $0.barY = 0.2 } == .sent), ("both, only the picture", said(both, from: full, drawn) == .sent),
    ("down, the other bar moved", said(down, from: full) { $0.barX = 0.2 } == .sent), ("down, the other cannot be read", said(down, from: noBarX) { $0.barY = 0.2 } == .done(.bar)), ("to the right", said(.scroll(x: true, y: false), from: full) { $0.barX = 0.2 } == .done(.bar))])

  let unknown: (inout Witness) -> Void = { $0.keys = nil; $0.keysInField = nil }, nobody: (inout Witness) -> Void = { $0.keys = "nobody"; $0.keysInField = false; $0.targetHasKeys = false }
  let inField: (inout Witness) -> Void = { $0.keys = "field"; $0.keysInField = true; $0.keysFrame = field }
  check("24 not known who has the keys is not nobody", [Want.press, .key].flatMap { want in [("\(want): unknown, then a field", said(want, from: unknown, inField) == .sent), ("\(want): a field, then unknown", said(want, from: inField, unknown) == .sent),
    ("\(want): nobody, then a field", said(want, from: nobody, inField) == .done(.keys)), ("\(want): nobody, and the picture", said(want, from: nobody, drawn) == .done(.picture)), ("\(want): unknown, and the picture", said(want, from: unknown, drawn) == .sent)] })
}

private func pictureCases() {
  func ticks(_ ms: Int) -> Int { (ms + 100_000) / 200 }
  let dead = step(seen: 2_000) { picture([clock: ticks($0)]) }
  check("4 a dead button beside a clock", [("sent", dead.verdict == .sent), ("at the next tick after the 400 ms, not \(dead.ms)", (560...640).contains(dead.ms)), ("the clock seen for the first time", step { picture([clock: ticks($0)]) }.verdict == .sent)])
  let counts = step(seen: 2_000) { picture([clock: ticks($0), count: $0 < 0 ? 0 : 1]) }
  check("5 a button with a count beside a clock", [("done", counts.verdict == .done(.picture)), ("at once", counts.slept == 0), ("a little later", step(seen: 2_000) { picture([clock: ticks($0), count: $0 < 90 ? 0 : 1]) }.ms == 120)])

  let first = step { picture([count: $0 < 50 ? 0 : 1]) }, again = step { picture([count: $0 < 50 ? 0 : $0 < 900 ? 1 : 2]) }, back = step { picture([count: $0 < 50 || $0 > 900 ? 0 : 1]) }
  let title = step { ms in witness { $0.title = ms < 0 ? "a" : "b" } }, name = step { ms in witness { $0.name = ms < 0 ? "Play" : "Pause"; $0.tiles = tiles([onButton: ms < 0 ? 0 : 1]) } }
  let changing = step { picture([other: $0 < 390 ? 0 : 1, count: $0 < 500 ? 0 : 1, clock: $0 < 1_000 ? 0 : 1]) }, late = step { picture([count: $0 < 500 ? 0 : 1]) }
  check("6 not proven yet: it has to stand", [("done", first.verdict == .done(.picture)), ("after 1.1 s, not \(first.ms)", (1_150...1_200).contains(first.ms)), ("changed again", again.verdict == .sent && (900...940).contains(again.ms)), ("changed back", back.verdict == .sent && back.ms < 960),
    ("a title", title.verdict == .done(.title) && title.ms >= 1_100), ("a name, its own tile alone says nothing", name.verdict == .done(.name) && name.ms >= 1_100), ("a change after the 400 ms", late.verdict == .sent && late.ms == 400), ("never longer than 1.6 s", changing.ms <= 1_600)])
  let fade = step { picture([count: $0 < 0 ? 0 : min($0 / 40, 3) + 1]) }, slow = step { picture([count: ($0 + 900) / 1_000]) }
  check("6a not proven yet: how often it changed does not matter, only whether it stands then", [("a fade", fade.verdict == .done(.picture)), ("1.1 s after its end, not \(fade.ms)", (1_220...1_260).contains(fade.ms)),
    ("every second", slow.verdict == .sent && (1_100...1_140).contains(slow.ms))])
  check("6b a name goes by the tiles under it", [("still", step(seen: 2_000) { ms in witness { $0.name = ms < 0 ? "Play" : "Pause" } }.ms == 0), ("they changed all the time", step(seen: 2_000) { ms in witness { $0.name = "\(ticks(ms))"; $0.tiles = tiles([onButton: ticks(ms)]) } }.verdict == .sent)])

  let typing: (inout Witness) -> Void = { $0.keys = "field"; $0.keysInField = true; $0.keysFrame = field }
  check("15 what lies over the target and the field with the keys", [("both", said(.press, from: typing) { $0.tiles = tiles([onButton: 1, onField: 1]) } == .sent), ("beside them", said(.press, from: typing) { $0.tiles = tiles([onButton: 1, count: 1]) } == .done(.picture)),
    ("the keys were elsewhere", said(.press) { $0.tiles = tiles([onField: 1]) } == .done(.picture)), ("a ring that reaches out", said(.press, from: { $0.target = CGRect(x: 230, y: 190, width: 60, height: 20) }) { $0.tiles = tiles([41: 1, 43: 1]) } == .sent),
    ("no place of the target", said(.press, from: { $0.target = nil }) { $0.tiles = tiles([count: 1]) } == .sent), ("no place of the field", said(.key, from: { typing(&$0); $0.keysFrame = nil }) { $0.tiles = tiles([count: 1]) } == .sent),
    ("nobody could say who has the keys", said(.press) { $0.keysInField = nil; $0.tiles = tiles([count: 1]) } == .sent), ("a target out of sight", said(.press, from: { $0.target = CGRect(x: -900, y: 0, width: 9, height: 9) }) { $0.tiles = tiles([count: 1]) } == .done(.picture))])

  let grown = CGRect(x: 100, y: 50, width: 1280, height: 900), noSize: (Weak) -> Bool = { $0 != .size }
  let drawnNew: (inout Witness) -> Void = { $0.window = grown; $0.tiles = tiles([count: 1], height: 113) }
  check("16 the window has another size", [("no tile counts", said(.press, proven: noSize, drawnNew) == .sent), ("nor in a picture of the old size", said(.press, proven: noSize) { $0.window = grown; $0.tiles = tiles([count: 1]) } == .sent), ("the size does", said(.press, drawnNew) == .done(.size)),
    ("known to stand", step(seen: 2_000) { ms in witness { if ms >= 0 { drawnNew(&$0) } } }.ms == 0), ("only moved", said(.press) { $0.window = window.offsetBy(dx: 5, dy: 5) } == .sent)])
}

private func ledgerCases() {
  let fast = step { $0 < 0 ? witness() : witness(gone) }, never = step(seen: 2_000) { _ in witness() }
  check("17 the looks", [("proven at once: no sleep", fast.verdict == .done(.targetGone) && fast.slept == 0 && fast.ms == 0), ("nothing ever changes", never.verdict == .sent && never.ms == 400 && never.slept == 10)])

  var pair = Row.proven()
  let first = pair.step { picture([count: $0 < 0 ? 0 : 1]) }, second = pair.step { _ in picture([count: 1]) }
  check("18 empty text, and two steps in a row", [("emptied", said(.fill(""), from: { $0.text = "abc" }) { $0.text = "" } == .done(.text)), ("not emptied", said(.fill(""), from: { $0.text = "abc" }) { _ in } == .other),
    ("the first step", first.verdict == .done(.picture)), ("its change is no proof for the second", second.verdict == .sent)])

  /// What is known of a tile after these looks. Each is seen again `every` so many ms until the next one.
  func knows(_ looks: [(ms: Int, w: Witness)], step: Int? = nil, every: Int = 100, _ part: Weak = .tile(count)) -> Bool {
    var ledger = Stillness(), stepped = false
    for (i, look) in looks.enumerated() {
      for ms in stride(from: look.ms, to: i + 1 < looks.count ? looks[i + 1].ms : look.ms + 1, by: every) {
        if let step, !stepped, ms >= step { ledger.step(at: ns(step)); stepped = true }
        ledger.see(at: ns(ms), look.w)
      }
    }
    return ledger.proven(part, at: ns(looks.last!.ms))
  }
  let same = witness(), changed = picture([count: 1]), again = picture([count: 2])
  var stale = Stillness()
  stale.see(at: 0, same); stale.step(at: ns(2_000)); stale.see(at: ns(1_999), changed)
  check("19 the ledger", [("one look", !knows([(0, same)])), ("just too close", !knows([(0, same), (1_099, same)])), ("far enough", knows([(0, same), (1_100, same)])), ("changed by itself", !knows([(0, same), (2_000, same), (2_100, changed)])),
    ("another part of it", knows([(0, same), (2_000, same), (2_100, changed)], .tile(other))), ("a step in between does not matter", knows([(0, same), (1_100, same)], step: 500)),
    ("the first change after a step", knows([(0, same), (2_000, same), (2_500, changed)], step: 2_100)), ("the second", !knows([(0, same), (2_000, same), (2_200, changed), (2_300, again)], step: 2_100)),
    ("later than 0.4 s after it", !knows([(0, same), (2_000, same), (2_501, changed)], step: 2_100)), ("an effect alone proves nothing", !knows([(0, same), (200, changed)], step: 100)), ("stood again", knows([(0, same), (2_000, same), (2_100, changed), (3_200, changed)])),
    ("another size: every tile anew", !knows([(0, same), (2_000, witness { $0.window = window.insetBy(dx: 9, dy: 9) })])), ("a look that read nothing", knows([(0, same), (1_000, Witness()), (1_200, same)])), ("a name never by itself", !knows([(0, same), (2_000, same)], .name)),
    ("a look from before the step came late", stale.standing(.tile(count), last: .max) == .no && !stale.proven(.tile(count), at: ns(3_000)))])

  // It blinks once a second; both looks before the press see it in the same state.
  let dot: (Int) -> Witness = { picture([clock: ($0 + 100_200) / 500 % 2]) }, gap = [(0, same), (50, Witness()), (5_000, same)], twice = 100_000
  var blinks = Row()
  blinks.look(dot(-2_000)); blinks.ms += 2_000
  let dead = blinks.step { dot($0) }
  var kept = Row.proven()
  kept.ms += 30_000
  let effect = kept.step { picture([count: $0 < 0 ? 0 : 1]) }
  check("25 it stood only when somebody looked", [("two looks 1.2 s apart", !knows([(0, same), (1_200, same)], every: twice)), ("every 150 ms", knows([(0, same), (1_200, same)], every: 150)), ("every 450 ms", knows([(0, same), (1_350, same)], every: 450)), ("every 451 ms", !knows([(0, same), (1_804, same)], every: 451)),
    ("it stands anew after a gap", knows(gap + [(6_100, same)]) && !knows(gap + [(6_000, same)])), ("a dead press beside a dot that blinks, not \(dead)", dead.verdict == .sent), ("30 s nobody looked", knows([(0, same), (1_200, same), (1_201, Witness()), (31_200, same)]) && effect.verdict == .done(.picture) && effect.slept == 0)])
}

/// How long it looks on beside the work queue, and what of it comes into the ledger.
private func lookingOnCases() {
  func looks(_ world: (Int) -> Witness) -> (at: [Int], ledger: Stillness) {
    var pace = LookingOn(), at: [Int] = [], ledger = Stillness(), next: UInt64? = ns(1_000_000)
    while let now = next { let ms = Int(now / 1_000_000) - 1_000_000; at.append(ms); ledger.see(at: now, world(ms)); next = pace.next(after: world(ms), begun: now) }
    return (at, ledger)
  }
  let still = looks { _ in witness() }, clocked = looks { picture([clock: $0 / 200]) }, once = looks { picture([count: $0 < 500 ? 0 : 1]) }
  check("26 it looks on until nothing changed for 1.2 s, for 3 s at most", [("every 150 ms, not \(still.at)", still.at == Array(stride(from: 0, through: 1_200, by: 150))), ("then the window is known", still.ledger.proven(.tile(count), at: .max) && still.ledger.proven(.title, at: .max)), ("a clock, not \(clocked.at)", clocked.at.last == 3_000 && !clocked.ledger.proven(.tile(clock), at: .max) && clocked.ledger.proven(.tile(count), at: .max)),
    ("1.2 s from the last change", once.at.last == 1_800), ("a new window", looks { ms in witness { $0.windows = ms < 500 ? [7] : [7, 8] } }.at.last == 1_800), ("the window is gone", looks { ms in witness { if ms >= 300 { $0.windowThere = false } } }.at == [0, 150, 300]),
    ("a picture that did not come is no change", looks { ms in witness { if ms == 600 { $0.tiles = nil } } }.at.last == 1_200), ("no permission for pictures", looks { _ in witness { $0.tiles = nil } }.at.last == 1_200), ("nothing to be read", looks { _ in Witness() }.at == [0])])

  var inbox = Inbox()
  func put(_ ms: Int, _ round: Int) { inbox.put(Inbox.Look(ns: ns(ms), id: 7, pid: 1, seen: witness()), of: round) }
  func taken() -> [Int] { inbox.take().map { Int($0.ns / 1_000_000) } }
  let first = inbox.begin()
  put(20, first); put(10, first)
  let order = taken(), again = taken()
  put(30, first)
  let second = inbox.begin()
  put(40, first); put(50, second)
  let rounds = taken(), on = !inbox.isOn(first) && inbox.isOn(second)
  inbox.end()
  put(60, second)
  check("27 the looks wait in order, and count only while their round is on", [("oldest first", order == [10, 20]), ("once", again.isEmpty), ("those of the round before stay, a late one does not count, not \(rounds)", rounds == [30, 50]), ("one round at a time", on), ("ended", taken().isEmpty && !inbox.isOn(second))])
}

/// Steps of a list follow each other much faster than anything can stand.
private func rowCases() {
  var digits = Row.proven()
  let three = (1...3).map { n in digits.ms += 60; return digits.step { picture([count: $0 < 0 ? n - 1 : n]) } }
  var two = Row.proven()
  let a = two.step { picture([count: $0 < 0 ? 0 : 1]) }, b = two.step { picture([count: 1, other: $0 < 0 ? 0 : 1]) }
  check("20 a list in a window that stood still", [("the same place three times, \(three)", three.allSatisfy { $0.verdict == .done(.picture) && $0.slept == 0 }), ("one place, then another", a.verdict == .done(.picture) && b.verdict == .done(.picture) && a.slept + b.slept == 0)])

  var running = Row.proven()
  let started = running.step { picture([count: $0 < 0 ? 0 : 1 + $0 / 60]) }
  running.ms += 100
  let dead = running.step { picture([count: 1 + ($0 + 100) / 60]) }
  var late = Row.proven()
  let nothing = late.step { _ in witness() }
  late.ms += 300
  late.look(picture([count: 1]))
  late.ms += 60
  let next = late.step { picture([count: $0 < 0 ? 1 : 2]) }
  check("21 what changes by itself after a step", [("the step that started it", started.verdict == .done(.picture)), ("a dead button beside it", dead.verdict == .sent), ("nothing seen in time", nothing.verdict == .sent && nothing.ms == 400),
    ("0.7 s after a step: the next one has to wait", next.verdict == .done(.picture) && next.ms >= 1_100)])

  let canvas: (inout Witness) -> Void = { $0.target = window }, line: (inout Witness) -> Void = { $0.tiles = tiles([other: 1]) }
  check("22 a drawing", [("on the canvas", said(.draw, from: canvas, line) == .done(.picture)), ("no other step shows there", said(.press, from: canvas, line) == .sent), ("without a target", said(.draw, from: { $0.target = nil }, line) == .done(.picture)),
    ("only the title", said(.draw) { $0.title = "x" } == .sent), ("size and name", said(.draw) { $0.name = "x"; $0.window = window.insetBy(dx: 9, dy: 9) } == .sent), ("nothing", said(.draw, from: canvas) { _ in } == .sent), ("a new window", said(.draw) { $0.windows = [7, 8] } == .sent),
    ("over the field with the keys", said(.draw, from: { canvas(&$0); $0.keysInField = true; $0.keysFrame = field }) { $0.tiles = tiles([onField: 1]) } == .sent), ("beside a clock", step(.draw, seen: 2_000) { ms in witness { canvas(&$0); $0.tiles = tiles([clock: (ms + 100_000) / 200]) } }.verdict == .sent)])
}

func judgeTest() -> Never {
  strongCases(); pictureCases(); ledgerCases(); lookingOnCases(); rowCases()
  exit(failed ? 1 : 0)
}
