// Checks the rule for the result of a step with made-up witnesses and a clock of its own. One line per check; exit 1 when one fails.
import CoreGraphics
import CoreText
import Foundation

/// 40 × 25 squares of 32 points each. The button lies in square 164 and the one beside it, the field in 404 to 409.
private let window = CGRect(x: 100, y: 50, width: 1280, height: 800), button = CGRect(x: 240, y: 190, width: 40, height: 20), field = CGRect(x: 240, y: 382, width: 160, height: 20)
private let onButton = 164, onField = 406, clock = 5, count = 44, other = 200

/// Two numbers in a row are two colours far apart. `shade`: how far every pixel is off.
private func tiles(_ changed: [Int: Int] = [:], height: Int = 100, shade: Int = 0) -> Tiles {
  Tiles(width: 160, height: height, parts: (0..<40 * Tiles.count(height)).map { Tiles.Part(repeating: UInt8(truncatingIfNeeded: 100 + shade + 40 * (changed[$0] ?? 0))) })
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

private typealias Told = (verdict: Verdict, slept: Int, ms: Int, why: Why)
private func ns(_ ms: Int) -> UInt64 { UInt64(ms) * 1_000_000 }
/// One window and the steps in it, one after the other.
private struct Row {
  var ledger = Stillness(), ms = 1_000_000
  mutating func look(_ w: Witness) { ledger.see(at: ns(ms), w) }
  /// `world`: what is to be seen so many ms after this step, or before it. `takes`: how long the look begun then lasts.
  mutating func step(_ want: Want = .press, left: Bool = true, takes: (Int) -> Int = { _ in 0 }, _ world: (Int) -> Witness) -> Told {
    let zero = ms, before = world(-1)
    var now = ns(zero), slept = 0, why = Why(pictured: true)
    ledger.see(at: ns(zero - 1), before)
    ledger.step(at: now)
    func since() -> Int { Int(now / 1_000_000) - zero }
    let verdict = watched(want, before, left: left, &ledger, &why, now: { now }, sleep: { now += $0; slept += 1 }, look: { let ms = since(); now += ns(takes(ms)); return world(ms) }, late: { world(since()) })
    ms = zero + since()
    return (verdict, slept, since(), why)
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
private let all: [Want] = [.press, .mark, .menu, .drag, .hover, .key, .copy, .fill("abc"), .type("abc"), .scroll(x: false, y: true), .draw]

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
    ("gone at the second look", step(.fill("Rina")) { ms in witness { $0.text = ms < 100 ? "Rina" : nil; $0.targetThere = ms < 100 } }.verdict == .sent), ("no text at the second look", step(.fill("Rina")) { ms in witness { $0.text = ms < 100 ? "Rina" : nil } }.verdict == .sent),
    ("written in another way by the field",said(.fill("0812 34"), from: { $0.text = "" }) { $0.text = "0812-34" } == .sent), ("shown a little later", step(.fill("Rina")) { ms in witness { $0.text = ms < 100 ? "" : "Rina" } }.verdict == .done(.text))])
  func cut(at end: Int) -> Told { step(.fill("abcdef")) { ms in witness { $0.text = ms < end ? "abcdef" : "abc" } } }
  let kept = step(.fill("abcdef")) { _ in witness { $0.text = "abcdef" } }, back = step(.fill("abcdef")) { ms in witness { $0.text = (100..<150).contains(ms) ? "abc" : "abcdef" } }
  check("58 the text of a fill has to stand", [0, 1, 60, 150, 249].map { ms in let told = cut(at: ms); return ("cut after \(ms) ms: \(told)", told.verdict == .other) } + [("it stands: \(kept)", kept.verdict == .done(.text) && (250...260).contains(kept.ms)),
    ("another text in between, so the time starts anew: \(back)", back.verdict == .done(.text) && back.ms >= 400)])
  check("10 type", [("there already", said(.type("Rina"), from: { $0.text = "Rina" }) { _ in } == .sent), ("changed and holds it", said(.type("Rina"), from: { $0.text = "abc" }) { $0.text = "Rina" } == .done(.text)),
    ("only the number, as many more", said(.type("Rina"), from: { $0.count = 3 }) { $0.count = 7 } == .done(.text)), ("another number", said(.type("Rina"), from: { $0.count = 3 }) { $0.count = 6 } == .sent),
    ("a number as macOS counts", said(.type("é😀"), from: { $0.count = 0 }) { $0.count = 3 } == .done(.text)), ("another text", said(.type("Rina"), from: { $0.text = "abc" }) { $0.text = "ab" } == .sent), ("only the picture", said(.type("Rina")) { $0.tiles = tiles([other: 1]) } == .sent)])
  func typed(_ text: String, _ old: String, _ new: String) -> Verdict { said(.type(text), from: { $0.text = old; $0.count = old.utf16.count }) { $0.text = new; $0.count = new.utf16.count } }
  check("51 what the field held before does not prove a text typed", [("held already, something else came", typed("an", "banana", "banana!!!") == .sent), ("once more", typed("an", "banana", "bananaan") == .done(.text)), ("over all of it", typed("an", "banana", "an") == .done(.text)),
    ("beside what was there", typed("a", "a", "aa") == .done(.text)), ("something else went", typed("an", "banana split", "banana") == .sent)])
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
    ("a title", title.verdict == .done(.title) && title.ms >= 1_100), ("a name, its own tile alone says nothing", name.verdict == .done(.name) && name.ms >= 1_100), ("a change after the 400 ms", late.verdict == .sent && late.ms == 1_100), ("never longer than 1.6 s", changing.ms <= 1_600)])
  let fade = step { picture([count: $0 < 0 ? 0 : min($0 / 40, 3) + 1]) }, slow = step { picture([count: ($0 + 900) / 1_000]) }
  check("6a not proven yet: how often it changed does not matter, only whether it stands then", [("a fade", fade.verdict == .done(.picture)), ("1.1 s after its end, not \(fade.ms)", (1_220...1_260).contains(fade.ms)),
    ("every second", slow.verdict == .sent && (1_100...1_140).contains(slow.ms))])
  check("6b a name goes by the tiles under it", [("still", step(seen: 2_000) { ms in witness { $0.name = ms < 0 ? "Play" : "Pause" } }.ms == 0), ("they changed all the time", step(seen: 2_000) { ms in witness { $0.name = "\(ticks(ms))"; $0.tiles = tiles([onButton: ticks(ms)]) } }.verdict == .sent)])

  let typing: (inout Witness) -> Void = { $0.keys = "field"; $0.keysInField = true; $0.keysFrame = field }
  check("15 what lies over the target and the field with the keys", [("both", said(.press, from: typing) { $0.tiles = tiles([onButton: 1, onField: 1]) } == .sent), ("beside them", said(.press, from: typing) { $0.tiles = tiles([onButton: 1, count: 1]) } == .done(.picture)),
    ("the keys were elsewhere", said(.press) { $0.tiles = tiles([onField: 1]) } == .done(.picture)), ("a ring that reaches out", said(.press, from: { $0.target = CGRect(x: 230, y: 190, width: 60, height: 20) }) { $0.tiles = tiles([163: 1, 166: 1]) } == .sent),
    ("no place of the target", said(.press, from: { $0.target = nil }) { $0.tiles = tiles([count: 1]) } == .sent), ("no place of the field", said(.key, from: { typing(&$0); $0.keysFrame = nil }) { $0.tiles = tiles([count: 1]) } == .sent),
    ("nobody could say who has the keys", said(.press) { $0.keysInField = nil; $0.tiles = tiles([count: 1]) } == .sent), ("a target out of sight", said(.press, from: { $0.target = CGRect(x: -900, y: 0, width: 9, height: 9) }) { $0.tiles = tiles([count: 1]) } == .done(.picture))])

  let grown = CGRect(x: 100, y: 50, width: 1280, height: 900), noSize: (Weak) -> Bool = { $0 != .size }
  let drawnNew: (inout Witness) -> Void = { $0.window = grown; $0.tiles = tiles([count: 1], height: 113) }
  check("16 the window has another size", [("no tile counts", said(.press, proven: noSize, drawnNew) == .sent), ("nor in a picture of the old size", said(.press, proven: noSize) { $0.window = grown; $0.tiles = tiles([count: 1]) } == .sent), ("the size does", said(.press, drawnNew) == .done(.size)),
    ("known to stand", step(seen: 2_000) { ms in witness { if ms >= 0 { drawnNew(&$0) } } }.ms == 0), ("only moved", said(.press) { $0.window = window.offsetBy(dx: 5, dy: 5) } == .sent)])
}

private func ledgerCases() {
  let fast = step { $0 < 0 ? witness() : witness(gone) }, never = step(seen: 2_000) { _ in witness() }
  check("17 the looks", [("proven at once: no sleep", fast.verdict == .done(.targetGone) && fast.slept == 0 && fast.ms == 0), ("nothing ever changes, not \(never)", never.verdict == .sent && never.ms == 1_100 && never.why.looks == 11)])

  let more: (inout Witness) -> Void = { $0.windows = [7, 8] }, closed: (inout Witness) -> Void = { $0 = Witness(); $0.windowThere = false }
  /// A window that stood still, and what is there from `ms` on.
  func at(_ ms: Int, _ want: Want, _ change: @escaping (inout Witness) -> Void) -> Told { var row = Row.proven(); return row.step(want) { now in witness { if now >= ms { change(&$0) } } } }
  func isDone(_ told: Told, _ proof: Proof, at ms: Int) -> Bool { told.verdict == .done(proof) && (ms...ms + 40).contains(told.ms) }
  func isSent(_ told: Told, at ms: Int = 1_100) -> Bool { told.verdict == .sent && told.ms == ms }
  let new = at(700, .press, more), last = at(1_100, .press, more), over = at(1_101, .press, more), key = at(900, .key, more), away = at(800, .press, closed), early = at(200, .press, more)
  var row = Row.proven()
  let flash = row.step { ms in witness { if ms >= 100 { $0.tiles = tiles([onButton: 1]) }; if ms >= 700 { more(&$0) } } }
  check("52 a window that comes late", [("after 0.7 s, not \(new)", isDone(new, .newWindow, at: 700)), ("also when the button itself flashed, not \(flash)", isDone(flash, .newWindow, at: 700)), ("at the very end, not \(last)", isDone(last, .newWindow, at: 1_100)), ("a moment too late, not \(over)", isSent(over) && over.why.ended == .time),
    ("a key, not \(key)", isDone(key, .newWindow, at: 900)), ("its own window goes, not \(away)", isDone(away, .windowGone, at: 800)), ("one after 0.2 s is told as it comes, not \(early)", isDone(early, .newWindow, at: 200) && early.why.looks == 6)])
  let changes: [(String, (inout Witness) -> Void)] = [("a tile", { $0.tiles = tiles([count: 1]) }), ("the title", { $0.title = "x" }), ("the size", { $0.window = field }), ("the name", { $0.name = "x" }), ("the keys", { $0.keys = "field"; $0.keysInField = true; $0.keysFrame = field }),
    ("its state", { $0.on = 1; $0.selected = true; $0.open = true }), ("the target goes", gone), ("a window less", { $0.windows = [] }), ("nothing is read", nothingRead)]
  let ticking = step { ms in witness { if ms >= 0 { $0.tiles = tiles([clock: ms / 100 + 1]) }; if ms >= 1_000 { more(&$0) } } }
  let slow: [(String, Want)] = [("a hover", .hover), ("a menu", .menu), ("a scroll", .scroll(x: false, y: true)), ("a drag", .drag)]
  check("53 what else comes late proves nothing", changes.flatMap { what, change in [Want.press, .key].map { want -> (String, Bool) in let told = at(800, want, change); return ("\(what), \(want): \(told)", isSent(told)) } }
    + slow.map { what, want -> (String, Bool) in ("\(what) is not waited for", isSent(at(700, want, more), at: 400)) } + [("where something else moved in time, no window is waited for: \(ticking)", ticking.verdict == .sent && ticking.why.ended == .proof)])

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
  check("21 what changes by itself after a step", [("the step that started it", started.verdict == .done(.picture)), ("a dead button beside it", dead.verdict == .sent), ("nothing seen in time", nothing.verdict == .sent && nothing.ms == 1_100),
    ("1.4 s after a step: the next one has to wait", next.verdict == .done(.picture) && next.ms >= 1_100)])

  let canvas: (inout Witness) -> Void = { $0.target = window }, line: (inout Witness) -> Void = { $0.tiles = tiles([other: 1]) }
  check("22 a drawing", [("on the canvas", said(.draw, from: canvas, line) == .done(.picture)), ("no other step shows there", said(.press, from: canvas, line) == .sent), ("without a target", said(.draw, from: { $0.target = nil }, line) == .done(.picture)),
    ("only the title", said(.draw) { $0.title = "x" } == .sent), ("size and name", said(.draw) { $0.name = "x"; $0.window = window.insetBy(dx: 9, dy: 9) } == .sent), ("nothing", said(.draw, from: canvas) { _ in } == .sent), ("a new window", said(.draw) { $0.windows = [7, 8] } == .sent),
    ("over the field with the keys", said(.draw, from: { canvas(&$0); $0.keysInField = true; $0.keysFrame = field }) { $0.tiles = tiles([onField: 1]) } == .sent), ("beside a clock", step(.draw, seen: 2_000) { ms in witness { canvas(&$0); $0.tiles = tiles([clock: (ms + 100_000) / 200]) } }.verdict == .sent)])
}

/// What no eye sees is no change, in either direction.
private func shadeCases() {
  func shaded(_ by: Int, _ changed: [Int: Int] = [:]) -> Witness { witness { $0.tiles = tiles(changed, shade: by) } }
  func quiet(_ by: Int) -> Bool {
    var pace = LookingOn(), ms = 0
    while let next = pace.next(after: shaded(ms < 600 ? 0 : by), begun: ns(ms)) { ms = Int(next / 1_000_000) }
    return ms == 1_200
  }
  check("28 every pixel shifts by a shade", [1, 4, -4].flatMap { by -> [(String, Bool)] in
    var row = Row.proven()
    row.look(shaded(by))
    return [("\(by): no part changed", weakChanges(.press, witness(), shaded(by)).isEmpty), ("\(by): still proven", row.ledger.proven(.tile(count), at: .max) && row.ledger.proven(.tile(onButton), at: .max)), ("\(by): it is quiet", quiet(by))]
  } + [("5 is a change", weakChanges(.press, witness(), shaded(5)).count > 900 && !quiet(5))])

  var dead = Row.proven(), across = Row.proven()
  let shift = dead.step { shaded($0 < 300 ? 0 : 1) }, both = across.step { shaded($0 < 0 ? -3 : 2) }
  check("29 a shade after a dead press in a window that stood still", [("sent, not \(shift)", shift.verdict == .sent && shift.ms == 1_100), ("a shade off before it, and the other way after it, not \(both)", both.verdict == .sent)])

  let label = step { shaded($0 < 1_000 ? 0 : 1, [count: $0 < 60 ? 0 : 1]) }
  check("30 a label changes and the window shifts by a shade while it stands", [("done after 1.1 s, not \(label)", label.verdict == .done(.picture) && (1_160...1_240).contains(label.ms))])

  func drifted(until end: Int) -> Bool {
    var ledger = Stillness()
    for ms in stride(from: 0, through: end, by: 100) { ledger.see(at: ns(ms), shaded(ms / 500)) }
    return !ledger.proven(.tile(count), at: .max)
  }
  check("31 a slow drift adds up", [("by 4 it is none", !drifted(until: 2_400)), ("by 5 it is one", drifted(until: 2_500))])
}

/// A window as macOS would give its small picture: drawn as on a display with 2 pixels for a point, then made smaller. `at`: the upper left of a text of 12 points.
private func shot(_ size: CGSize, _ texts: [(text: String, at: CGPoint)] = [], boxes: [CGRect] = []) -> Tiles {
  func canvas(_ w: Int, _ h: Int) -> CGContext {
    CGContext(data: nil, width: w, height: h, bitsPerComponent: 8, bytesPerRow: 0, space: CGColorSpace(name: CGColorSpace.sRGB)!, bitmapInfo: CGImageAlphaInfo.premultipliedFirst.rawValue | CGBitmapInfo.byteOrder32Little.rawValue)!
  }
  let full = canvas(Int(size.width) * 2, Int(size.height) * 2), font = CTFontCreateUIFontForLanguage(.system, 12, nil)!
  full.scaleBy(x: 2, y: 2)
  full.setFillColor(CGColor(gray: 0.16, alpha: 1)); full.fill(CGRect(origin: .zero, size: size))
  full.setFillColor(CGColor(gray: 0.9, alpha: 1))
  for box in boxes { full.fill(CGRect(x: box.minX, y: size.height - box.maxY, width: box.width, height: box.height)) }
  for (text, at) in texts {
    let line = CTLineCreateWithAttributedString(NSAttributedString(string: text, attributes: [.init(kCTFontAttributeName as String): font, .init(kCTForegroundColorAttributeName as String): CGColor(gray: 0.9, alpha: 1)]))
    full.textPosition = CGPoint(x: at.x, y: size.height - at.y - CTFontGetAscent(font))
    CTLineDraw(line, full)
  }
  let small = pictureSize(size, scale: 2, maxWidth: Tiles.wide(size.width)), out = canvas(small.w, small.h)
  out.interpolationQuality = .high
  out.draw(full.makeImage()!, in: CGRect(x: 0, y: 0, width: small.w, height: small.h))
  return try! tiled(out.makeImage()!)
}
/// How far the farthest colour of two pictures is off.
private func farthest(_ a: Tiles, _ b: Tiles) -> Int {
  zip(a.parts, b.parts).map { Int((pointwiseMax($0, $1) &- pointwiseMin($0, $1)).max()) }.max() ?? 0
}

private func drawnCases() {
  let size = CGSize(width: 640, height: 400), button = CGRect(x: 40, y: 300, width: 80, height: 24), edit = CGRect(x: 300, y: 300, width: 200, height: 24)
  /// A label, a clock of seconds one line of text below it, a dot that blinks and a caret in the field with the keys.
  var seen: [String: Tiles] = [:]
  func screen(_ ms: Int, label: String = "Ready", clock: Bool = false, dot: Bool = false, caret: Bool = false) -> Witness {
    let time = clock ? "12:00:\(10 + (ms + 5_300) / 1_000)" : "12:00:00", on = (ms + 5_200) / 500 % 2 == 0, key = "\(label) \(time) \(dot && on) \(caret && on)"
    if seen[key] == nil {
      seen[key] = shot(size, [(label, CGPoint(x: 40, y: 40)), (time, CGPoint(x: 40, y: 56)), ("Save", CGPoint(x: 64, y: 305))], boxes: (dot && on ? [CGRect(x: 500, y: 60, width: 8, height: 8)] : []) + (caret && on ? [CGRect(x: 304, y: 303, width: 1, height: 18)] : []))
    }
    return witness { $0.window = CGRect(origin: .zero, size: size); $0.target = button; $0.tiles = seen[key]; if caret { $0.keysInField = true; $0.keys = "field"; $0.keysFrame = edit } }
  }
  // The label lies right above the digits that run, at every height within a square.
  let hidden = (0..<16).filter { y in
    func look(_ ms: Int) -> Witness {
      witness { $0.window = CGRect(origin: .zero, size: size); $0.target = button; $0.tiles = shot(size, [(ms < 60 ? "A" : "B", CGPoint(x: 82, y: 40 + y)), ("12:00:\(10 + (ms + 5_300) / 1_000)", CGPoint(x: 40, y: 56 + y))]) }
    }
    return step { look($0) }.verdict != .done(.picture)
  }
  let fresh = step { screen($0, label: $0 < 60 ? "Ready" : "Pressed", clock: true) }, known = step(seen: 2_000) { screen($0, label: $0 < 60 ? "Ready" : "Pressed", clock: true) }
  check("32 a clock one line of text below a label, in a window of 640 points", [("the label, seen for the first time, not \(fresh)", fresh.verdict == .done(.picture)), ("right above the seconds, hidden at \(hidden)", hidden.isEmpty), ("in a window that is known, not \(known)", known.verdict == .done(.picture)),
    ("the clock alone", step { screen($0, clock: true) }.verdict == .sent && step(seen: 2_000) { screen($0, clock: true) }.verdict == .sent)])
  check("33 a dead button", [0, 2_000].flatMap { seen in [("a clock, seen \(seen) ms", step(seen: seen) { screen($0, clock: true) }.verdict == .sent), ("a dot that blinks, seen \(seen) ms", step(seen: seen) { screen($0, dot: true) }.verdict == .sent),
    ("a caret, seen \(seen) ms", step(seen: seen) { screen($0, caret: true) }.verdict == .sent), ("all three, seen \(seen) ms", step(seen: seen) { screen($0, clock: true, dot: true, caret: true) }.verdict == .sent)] })

  var parts: [(String, Bool)] = [], digits: [Int] = []
  for wide in [300, 640, 1_600, 2_560] {
    let size = CGSize(width: wide, height: wide * 5 / 8 + 3), whole = CGRect(origin: .zero, size: size), now = shot(size, [("Total 41", CGPoint(x: 40, y: 40))])
    let corner = shot(size, [("Total 41", CGPoint(x: 40, y: 40))], boxes: [CGRect(x: size.width - 8, y: size.height - 8, width: 8, height: 8)]), changed = now.parts.indices.filter { !Tiles.same(now.parts[$0], corner.parts[$0]) }
    digits.append(farthest(now, shot(size, [("Total 42", CGPoint(x: 40, y: 40))])))
    parts += [("\(wide): \(now.width) px", (160...400).contains(now.width)), ("\(wide): every pixel has its square", now.parts.count == Tiles.count(now.width) * Tiles.count(now.height) && now.under(whole, in: whole)?.all == Array(now.parts.indices)), ("\(wide): the last corner, not \(changed)", changed.contains(now.parts.count - 1) && changed.allSatisfy { $0 % Tiles.count(now.width) >= Tiles.count(now.width) - 2 })]
  }
  check("34 windows of 300, 640, 1600 and 2560 points; one digit changes a colour by \(digits)", parts + [("a digit", digits[0] >= 20 && digits[1] >= 20 && digits[2] >= 20 && digits[3] > Int(Tiles.shade))])

  // As wide in pixels as before, so only the size tells that a square now shows another place.
  func sized(_ wide: Int) -> Witness { let size = CGSize(width: wide, height: 400); return witness { $0.window = CGRect(origin: .zero, size: size); $0.target = button; $0.tiles = shot(size, [("Total 41", CGPoint(x: wide / 2, y: 40))]) } }
  let old = sized(300), new = sized(301)
  var ledger = Stillness()
  for ms in stride(from: 0, through: 2_000, by: 200) { ledger.see(at: ns(ms), old) }
  ledger.step(at: ns(2_100)); ledger.see(at: ns(2_100), new)
  check("35 a window changes its size", [("no square is compared", weakChanges(.press, old, new) == [.size] && weakChanges(.press, old, sized(900)) == [.size]), ("nor is one known", old.tiles!.fits(new.tiles!) && old.tiles!.parts.indices.allSatisfy { !ledger.proven(.tile($0), at: .max) })])
}

private func slowCases() {
  let slow = { (from: Int) in { (ms: Int) in (from..<from + 100).contains(ms) ? 600 : 0 } }, changes: (Int) -> Witness = { picture([count: $0 < 60 ? 0 : 1]) }
  var row = Row(), short = Row(), blinks = Row()
  let late = row.step(takes: slow(500), changes), quick = short.step(takes: { (500..<600).contains($0) ? 300 : 0 }, changes)
  let dot = blinks.step(takes: slow(500)) { picture([clock: ($0 + 100_200) / 500 % 2]) }
  check("36 one look takes 0.6 s while a change stands", [("done, 1.1 s after the look that came next, not \(late)", late.verdict == .done(.picture) && (2_150...2_350).contains(late.ms)), ("0.3 s is no gap, not \(quick)", quick.verdict == .done(.picture) && quick.ms < 1_300), ("a dot that blinks, not \(dot)", dot.verdict == .sent)])

  // Every square of the largest picture, all of them changed in every second look.
  let size = CGSize(width: 1_600, height: 1_000), space = CGColorSpace(name: CGColorSpace.sRGB)!
  let images = [0.2, 0.8].map { gray -> CGImage in
    let c = CGContext(data: nil, width: 400, height: 250, bitsPerComponent: 8, bytesPerRow: 0, space: space, bitmapInfo: CGImageAlphaInfo.premultipliedFirst.rawValue | CGBitmapInfo.byteOrder32Little.rawValue)!
    c.setFillColor(CGColor(gray: gray, alpha: 1)); c.fill(CGRect(x: 0, y: 0, width: 400, height: 250))
    return c.makeImage()!
  }
  var ledger = Stillness(), pace = LookingOn(), times: [Double] = [], was = witness()
  for i in 0..<61 {
    let began = DispatchTime.now().uptimeNanoseconds
    let now = witness { $0.window = CGRect(origin: .zero, size: size); $0.target = button; $0.tiles = try! tiled(images[i % 2]) }
    ledger.see(at: ns(i * 50), now)
    _ = judge(.press, was, now, left: true, changed: ledger.changed) { ledger.proven($0, at: .max) }
    _ = pace.next(after: now, begun: ns(i * 50))
    times.append(Double(DispatchTime.now().uptimeNanoseconds - began) / 1_000_000)
    was = now
  }
  let ms = times.sorted()[times.count / 2]
  check("37 the books of one look at 400 x 250 px take \(String(format: "%.2f", ms)) ms", [("under 2 ms", ms < 2)])
}

/// Looks whose picture comes too late. `blind`: which of them, the first is 0.
private func blindCases() {
  func go(_ row: Row, takes: Int = 0, blind: @escaping (Int) -> Bool, from: (inout Witness) -> Void = { _ in }, _ world: @escaping (Int) -> [Int: Int]) -> Told {
    var row = row, n = -1
    let start = witness { from(&$0) }
    return row.step(takes: { _ in blind(n + 1) ? takes : 0 }) { ms in
      if ms < 0 { return start }
      n += 1
      return witness { $0.tiles = blind(n) ? nil : tiles(world(ms)) }
    }
  }
  let list = { (_: Int) in [count: 1] }, new = Row()
  let third = go(new, takes: 150, blind: { $0 < 2 }, list), known = go(.proven(), takes: 150, blind: { $0 < 2 }, list)
  check("45 the first two pictures are too late", [("done once it stood, not \(third)", third.verdict == .done(.picture) && (1_400...1_600).contains(third.ms)), ("at once where it stood before, not \(known)", known.verdict == .done(.picture) && known.ms == 300)])
  let one = go(new, takes: 500, blind: { $0 == 1 }, list), all = go(new, takes: 100, blind: { $0 > 0 }, list), odd = go(new, takes: 500, blind: { $0 % 2 == 1 }, list)
  check("46 a late picture ends no wait that has begun", [("done, not \(one)", one.verdict == .done(.picture) && (1_600...1_800).contains(one.ms)), ("it is gone again", go(new, takes: 500, blind: { $0 == 1 }) { $0 < 200 ? [count: 1] : [:] }.verdict == .sent),
    ("no more pictures: \(all)", all.verdict == .sent && all.ms < 4_000 && all.why.standing == 1 && all.why.changed == 1 && all.why.ended == .proof), ("every second one: \(odd)", odd.verdict == .sent && odd.ms < 4_500)])
  let none = go(.proven(), takes: 500, blind: { _ in true }, list), after = go(.proven(), takes: 500, blind: { $0 == 0 }, list), late = go(new, takes: 500, blind: { $0 == 0 }, list), bare = go(.proven(), blind: { _ in false }, from: { $0.tiles = nil }, list)
  check("47 not one picture in time", [("one more look, then sent: \(none)", none.verdict == .sent && none.why.looks == 4 && none.why.blind == 4 && none.why.ended == .picture && none.ms == 2_700), ("the extra one shows it: \(after)", after.verdict == .done(.picture)),
    ("where nothing is known of that place it has to stand first: \(late)", late.verdict == .done(.picture) && (1_600...1_700).contains(late.ms)),("none before the step: \(bare)", bare.verdict == .sent && bare.ms == 1_100 && !bare.why.before && bare.why.ended == .picture)])
  let calm = go(.proven(), blind: { _ in false }) { _ in [:] }, ticks = go(new, blind: { _ in false }) { [clock: $0 / 100 + 1] }, flash = go(.proven(), blind: { _ in false }) { _ in [onButton: 1] }
  check("48 the numbers of a step that is only sent", [("nothing changed: \(calm)", calm.verdict == .sent && calm.ms == 1_100 && calm.why.changed == 0 && calm.why.hidden == 0 && calm.why.blind == 0 && calm.why.gapNs == ns(40) && calm.why.ended == .time),
    ("a clock: \(ticks)", ticks.verdict == .sent && ticks.why.changed == 1 && ticks.why.ended == .proof), ("only the button: \(flash)", flash.verdict == .sent && flash.why.changed == 0 && flash.why.hidden == 1 && flash.why.ended == .time)])
  let dead = [{ $0 == 0 }, { $0 == 1 }, { $0 % 2 == 0 }, { $0 < 3 }] as [(Int) -> Bool]
  check("49 a dead button while pictures are late is never done", dead.enumerated().map { i, blind in
    ("\(i)", [go(.proven(), takes: 500, blind: blind) { _ in [:] }, go(new, takes: 500, blind: blind) { _ in [:] }, go(new, takes: 500, blind: blind) { [clock: $0 / 100 + 1] }].allSatisfy { $0.verdict == .sent })
  })

  // A slow Mac: one look takes 700 ms, and what the step opens is there after 1.5 s.
  func slow(_ takes: Int, _ world: @escaping (Int) -> Witness) -> Told { var row = Row(); return row.step(takes: { _ in takes }, world) }
  func opens(_ at: Int) -> (Int) -> Witness { { ms in witness { if ms >= at { $0.windows = [7, 9] } } } }
  let panel = [400, 700, 900].map { slow($0, opens(1_500)) }, nothing = [400, 700, 900].map { slow($0) { _ in witness() } }, quick = slow(0) { _ in witness() }
  check("54 nothing changed is never told after one look", [("a window after 1.5 s: \(panel)", panel.allSatisfy { $0.verdict == .done(.newWindow) }), ("nothing at all: \(nothing)", nothing.allSatisfy { $0.verdict == .sent && $0.why.looks >= 3 && $0.ms <= 3 * Int(Stillness.stillNs / 1_000_000) && $0.why.ended == .time }),
    ("a fast one waits no longer: \(quick)", quick.verdict == .sent && quick.ms == 1_100)])
  let clocked = slow(700) { ms in witness { $0.tiles = tiles(ms >= 500 ? [clock: ms / 100] : [:]) } }
  check("55 a picture that changes late on a slow Mac proves nothing", [("\(clocked)", clocked.verdict == .sent && clocked.why.ended == .proof)])

  // The same where everything had stood long before the step, so that one look at a change is enough.
  func drawnAt(_ at: Int, _ want: Want = .press, takes: (Int) -> Int = { _ in 500 }, from: @escaping (inout Witness) -> Void = { _ in }, _ change: @escaping (inout Witness) -> Void) -> Told {
    var row = Row.proven()
    return row.step(want, takes: takes) { ms in witness { from(&$0); if ms >= at { change(&$0) } } }
  }
  let tile: (inout Witness) -> Void = { $0.tiles = tiles([count: 1]) }, inTime = drawnAt(150, .press, tile), turned = drawnAt(150, from: { $0.on = 0 }) { $0.on = 1 }
  let alone: [(String, Told)] = [("a tile", drawnAt(1_000, .press, tile)), ("the title", drawnAt(1_000) { $0.title = "x" }), ("the target goes", drawnAt(1_000, .press, gone)), ("the keys", drawnAt(1_000, .key, from: { $0.keys = "a" }) { $0.keys = "b" }),
    ("its state", drawnAt(1_000, from: { $0.on = 0 }) { $0.on = 1 })]
  // The third look begins after 420 ms and is short, so that two more would confirm the state it shows.
  let soon = drawnAt(410, takes: { [0: 190, 190: 230, 420: 10][$0] ?? 300 }, from: { $0.on = 0 }) { $0.on = 1 }
  check("56 on a slow Mac only what was seen in time or in the second look counts", alone.map { ("\($0) by itself after 1 s: \($1)", $1.verdict == .sent) } + [("its state by itself just before the third look: \(soon)", soon.verdict == .sent && soon.why.looks > 2), ("an effect in the second look: \(inTime)", inTime.verdict == .done(.picture) && inTime.why.looks == 2),
    ("a state in the second look: \(turned)", turned.verdict == .done(.state)), ("a window counts later too", drawnAt(1_000) { $0.windows = [7, 9] }.verdict == .done(.newWindow))])

  // The field gives no text before the third look.
  func inThird(_ want: Want, _ text: String) -> Told { drawnAt(1_000, want, from: { $0.text = nil }) { $0.text = text } }
  let filled = inThird(.fill("abc"), "abc"), wrong = inThird(.fill("abc"), "abd"), typed = drawnAt(1_000, .type("abc"), from: { $0.text = "x" }) { $0.text = "xabc" }
  check("57 on a slow Mac the text of a fill counts whenever it is seen", [("first in the third look: \(filled)", filled.verdict == .done(.text) && filled.why.looks == 5), ("another text: \(wrong)", wrong.verdict == .other), ("what was typed is not the whole text: \(typed)", typed.verdict == .sent)])

  struct Stopped: Error {}
  var ledger = Stillness(), why = Why(pictured: true), now = ns(1_000), n = 0, stopped = false
  ledger.see(at: now - 1, witness()); ledger.step(at: now)
  do {
    _ = try watched(.press, witness(), left: true, &ledger, &why, now: { now }, sleep: { now += $0 }, look: { n += 1; if n == 2 { throw Stopped() }; now += ns(500); return witness { $0.tiles = nil } }, late: { witness() })
  } catch { stopped = error is Stopped }
  var still = Stillness(), told = Why(pictured: true), from = ns(1_000), ended = false
  still.see(at: from - 1, witness()); still.step(at: from)
  do {
    _ = try watched(.press, witness(), left: true, &still, &told, now: { from }, sleep: { from += $0 }, look: { witness() }, late: { throw Stopped() })
  } catch { ended = error is Stopped }
  let json = why.json, words = json.values.compactMap { $0 as? String }
  check("50 the brake during the extra picture", [("it ends at once", stopped && n == 2 && now == ns(1_500)), ("while a late window is waited for", ended && from == ns(1_400) && told.ended == .brake), ("the numbers say so: \(json)", json["ended"] as? String == "brake" && json["looks"] as? Int == 1 && json["blind"] as? Int == 1 && json["longestMs"] as? Int == 500),
    ("one fixed word, the rest numbers", words == ["brake"] && Set(json.keys) == ["looks", "blind", "longestMs", "gapMs", "before", "changed", "hidden", "standing", "ended"])])
}

private func goalCases() {
  func shows(_ goal: Goal, _ now: Shown?, before: Shown? = nil, step: Double? = nil) -> Verdict { said(.goal(goal), from: { $0.shown = before }) { $0.shown = now; $0.step = step } }
  let forty = Goal.value(.percent(0.4)), date = Goal.value(.moment(Moment(year: 2026, month: 12, day: 31)))
  func number(_ n: Double) -> Shown { .number(n, min: 0, max: 100) }
  check("38 a value that was to be set", [("there", shows(forty, number(40)) == .done(.goal)), ("another", shows(forty, number(30)) == .other), ("nearer than one step", shows(forty, number(43), step: 10) == .done(.goal)), ("one step off", shows(forty, number(50), step: 10) == .other), ("not readable", shows(forty, nil) == .sent),
    ("a percentage of an unknown range", shows(forty, .number(40, min: nil, max: nil)) == .sent), ("a date", shows(date, .moment(Moment(year: 2026, month: 12, day: 31, hour: 9, minute: 0))) == .done(.goal)), ("day and month mixed up", shows(date, .moment(Moment(year: 2026, month: 1, day: 31))) == .other),
    ("a new picture says nothing", said(.goal(forty)) { $0.tiles = tiles([onButton: 1]); $0.windows = [7]; $0.name = "x" } == .sent), ("it never left", said(.goal(forty), left: false) { $0.shown = number(40) } == .failed)])

  let word = Goal.marked(Mark(text: "no", end: nil, nth: 2)), at = Shown.marked(text: "no no", NSRange(location: 3, length: 2)), was = Shown.marked(text: "no no", NSRange(location: 0, length: 0))
  check("39 a text that was to be marked", [("marked", shows(word, at, before: was) == .done(.goal)), ("the first one instead", shows(word, .marked(text: "no no", NSRange(location: 0, length: 2)), before: was) == .other), ("the text changed", shows(word, .marked(text: "no no!", NSRange(location: 3, length: 2)), before: was) == .other), ("not readable", shows(word, nil, before: was) == .sent)])

  let rows = Goal.rows(["Ada", "Ben  B"])
  check("40 rows that were to be picked", [("both, in any order", shows(rows, .rows([["Ben", "Ben B"], ["Ada", "Ada A"]])) == .done(.goal)), ("one more", shows(rows, .rows([["Ada"], ["Ben B"], ["Cid"]])) == .other), ("one less", shows(rows, .rows([["Ada"]])) == .other), ("one of them twice", shows(rows, .rows([["Ada"], ["Ada"]])) == .other), ("none", shows(rows, .rows([])) == .other), ("not readable", shows(rows, nil) == .sent)])

  func bar(_ n: Double) -> Shown { .number(n, min: 0, max: 1) }
  let bottom = Goal.edge(.bottom), top = Goal.edge(.top)
  check("41 a scroll to an edge or to a name", [("at the bottom", shows(bottom, bar(1), before: bar(0)) == .done(.goal)), ("at the top", shows(top, bar(0), before: bar(1)) == .done(.goal)), ("half way", shows(bottom, bar(0.5), before: bar(0)) == .other), ("the other end", shows(top, bar(1), before: bar(1)) == .other), ("no bar to read", shows(bottom, nil) == .sent),
    ("in view", shows(.inView, .inView(true)) == .done(.goal)), ("not in view", shows(.inView, .inView(false)) == .other), ("nobody says", shows(.inView, nil) == .sent)])
}

/// A drag into another window. `world`: what is to be seen so many ms after it was let go.
private func crossingCases() {
  typealias Kind = Crossing.Kind
  let list = [Kind(role: "AXRow", name: "Old.txt"): 1, Kind(role: "AXStaticText", name: "12:00"): 1]
  func both(_ change: (inout Crossing) -> Void = { _ in }) -> Crossing {
    var c = Crossing(startThere: true, start: button, holds: list, window: window, tiles: tiles())
    change(&c)
    return c
  }
  func go(_ before: Crossing = both(), marked: [CGRect] = [], _ world: (Int) -> Crossing) -> (verdict: Verdict, ms: Int) {
    var ledger = Stillness(), now = ns(1_000_000)
    let zero = now
    ledger.see(at: zero - 1, Witness(window: before.window, tiles: before.tiles)); ledger.step(at: zero)
    let verdict = crossed(before, marked: marked, &ledger, now: { now }, sleep: { now += $0 }, look: { _ in world(Int((now - zero) / 1_000_000)) })
    return (verdict, Int((now - zero) / 1_000_000))
  }
  let new = Kind(role: "AXRow", name: "Report.txt"), arrived = both { $0.holds?[new] = 1 }, lit = both { $0.tiles = tiles([other: 1]) }
  let there = go { _ in arrived }
  check("42 what tells that a dragged thing arrived", [("a new row", there.verdict == .done(.arrived)), ("not before anything stands, but at \(there.ms)", there.ms >= 1_100), ("gone from the start", go { _ in both { $0.startThere = false } }.verdict == .done(.targetGone)),
    ("the start is elsewhere", go { _ in both { $0.start = button.offsetBy(dx: 60, dy: 0) } }.verdict == .done(.moved)), ("a longer text", go(both { $0.count = 3 }) { _ in both { $0.count = 40 } }.verdict == .done(.text)),
    ("a picture that stands", go { _ in lit }.verdict == .done(.picture)), ("it comes a second late", go { $0 < 1_000 ? both() : arrived }.verdict == .done(.arrived))])
  let flies = go { $0 < 900 ? lit : both() }
  check("43 a refused drag is never done", [("nothing changed", go { _ in both() }.verdict == .sent), ("it flies back", flies.verdict == .sent), ("it showed there and left", go { $0 < 700 ? arrived : both() }.verdict == .sent),
    ("a message comes up", go { _ in both { $0.asks = true; $0.holds?[Kind(role: "AXButton", name: "OK")] = 1; $0.tiles = tiles([other: 1]) } }.verdict == .sent)])
  let spot = CGRect(x: window.minX, y: window.minY, width: window.width, height: window.height)
  check("44 what else changes there tells nothing", [("the clock as a text", go { _ in both { $0.holds?[Kind(role: "AXStaticText", name: "12:00")] = nil; $0.holds?[Kind(role: "AXStaticText", name: "12:01")] = 1 } }.verdict == .sent),
    ("what the pointer lights up", go(marked: [spot]) { _ in lit }.verdict == .sent), ("a picture that never stands", go { ms in both { $0.tiles = tiles([clock: ms / 100]) } }.verdict == .sent),
    ("nothing was read", go { _ in Crossing() }.verdict == .sent), ("the window has another size", go { _ in both { $0.window = window.insetBy(dx: 0, dy: 20); $0.tiles = tiles([other: 1]) } }.verdict == .sent)])
}

func judgeTest() -> Never {
  crossingCases(); goalCases();strongCases(); pictureCases(); ledgerCases(); lookingOnCases(); rowCases(); shadeCases(); drawnCases(); slowCases(); blindCases()
  exit(failed ? 1 : 0)
}
