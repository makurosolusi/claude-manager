// What a page knows of a step from behind: `realPageTest` asks a page of WebKit in an invisible window of its own, `pageTest` a made-up program.
import AppKit
import WebKit

private let reached = Verdict.done(.goal)
private func tell(_ out: [String: Bool]) -> Never {
  print(String(decoding: try! JSONSerialization.data(withJSONObject: out, options: .sortedKeys), as: UTF8.self))
  exit(0)
}
private func set(_ value: String) -> Json { ["verb": "set", "value": value] }
private func to(_ edge: String) -> Json { ["verb": "scroll", "edge": edge] }

// MARK: a made-up program

/// Sees one window, never all of it.
private struct CutSight: Sight {
  let mac: Program, window: AXUIElement
  func round(_ named: [Named], whole: Bool, check: () throws -> Void) throws -> Round {
    let got = try gathered([Root(el: window, clip: .infinite, first: false)], named, whole: whole, mac.listing, check: check)
    return Round(place: Whereabouts(pid: Program.pid, windowId: 7, frame: .zero, bundleId: ""), seen: got.seen, complete: false, page: false)
  }
  func reaches(_ s: Seen, _ place: Whereabouts, for use: Use?) -> Bool { true }
  func same(_ s: Seen, _ place: Whereabouts) -> Bool { true }
  func bring(_ s: Seen) {}
}

func pageTest() -> Never {
  TrialClock.start()
  var out: [String: Bool] = [:]

  /// A date in a page, whose parts note whether they had the focus with each step. `takes`: whether a part takes it, `steals`: whether the page moves it
  /// to another field after so many steps.
  func date(_ start: [Double] = [2, 1, 2026], takes: Bool = true, stopAfter: Int = .max, focused at: Int? = nil, other: Bool = false, steals: @escaping (Int) -> Bool = { _ in false }) -> (verdict: Verdict?, r: Refused?, sent: [String], held: [Bool], focus: String) {
    let mac = Program(), parts = start.map { mac.add(kAXIncrementorRole, [kAXValueAttribute: $0, kAXMinValueAttribute: -3.4e38, kAXMaxValueAttribute: 3.4e38], offers: [kAXIncrementAction, kAXDecrementAction]) }
    let el = mac.add("AXDateTimeArea", kids: parts), field = mac.add(kAXTextFieldRole), page = mac.add("AXWebArea", kids: [el, field])
    _ = mac.add(kAXWindowRole, kids: [page])
    func now() { mac.show(el, kAXValueAttribute, Calendar(identifier: .gregorian).date(from: DateComponents(year: Int(mac.number(parts[2])), month: Int(mac.number(parts[1])), day: Int(mac.number(parts[0]))))!) }
    now()
    for part in parts { mac.show(part, kAXValueDescriptionAttribute, String(Int(mac.number(part)))) }
    var held: [Bool] = []
    mac.focused = other ? field : at.map { parts[$0] }
    mac.onAct = { part, name in
      held.append(mac.focused == part)
      mac.show(part, kAXValueAttribute, mac.number(part) + (name == kAXIncrementAction ? 1 : -1)); now()
      if steals(held.count) { mac.focused = field }
    }
    if !takes { mac.noFocus = Set(parts) }
    let got = mac.run(set("2026-02-04"), on: el, web: true) { _ in if held.count >= stopAfter { throw Refused(.paused, "The owner has the mouse.") } }
    return (got.verdict, got.r, mac.sent, held, mac.focused.map { $0 == field ? "other" : parts.firstIndex(of: $0).map(String.init) ?? "?" } ?? "none")
  }
  let focus = "\(kAXFocusedAttribute)=", up = kAXIncrementAction, plain = date(), own = date(focused: 1), other = date(other: true), deaf = date(takes: false), same = date([4, 2, 2026]), stopped = date(stopAfter: 1)
  out["1 each part has the focus while it is stepped, then it is taken away: \(plain)"] = plain.verdict == reached && plain.sent == [focus, up, up, focus, up, focus] && plain.held == [true, true, true] && plain.focus == "none"
  out["1 a field that had it keeps it: \(own)"] = own.verdict == reached && own.held == [true, true, true] && own.focus == "1"
  out["1 a part that does not take it is stepped all the same: \(deaf)"] = deaf.verdict == reached && deaf.held == [false, false, false] && deaf.sent == [focus, up, up, focus, up]
  out["3 another field gets it back: \(other)"] = other.verdict == reached && other.focus == "other"
  out["4 right already: nothing is written: \(same)"] = same.verdict == reached && same.sent.isEmpty
  out["the brake is asked for the focus too: \(stopped)"] = stopped.r?.code == .paused && stopped.sent == [focus, up]

  // The page hears of a step only while the part has the focus.
  let stolen = date([1, 1, 2026], steals: { $0 == 1 }), always = date([1, 1, 2026], steals: { _ in true }), short = date(steals: { _ in true })
  out["11 the page moves the focus once: it is given once more: \(stolen)"] = stolen.verdict == reached && stolen.held == [true, true, true, true]
  out["11 it moves it after every step: no step goes unheard, and it is not told as done: \(always)"] = always.r == nil && [.sent, .other].contains(always.verdict) && always.held == [true, true]
  out["11 so does a date that needs no more: \(short)"] = short.verdict == reached && short.held == [true, true, true]

  /// A date as WebKit keeps it: an empty part starts at its least, goes round at its ends, and the page hears only when the date of the whole field is
  /// another one; none while a part is empty or there is no such day. `heard`: these dates. `back`: whether the page puts the old date back after so many
  /// steps, `stopAt`: the brake is pulled after so many, `types`: whether digits do something, `leaves`: the page shows each digit 50 ms later and gives the
  /// keyboard to another field with that many. `strays` are those that land there.
  var strays = ""
  func kept(_ start: [Double], to want: String, types: Bool = false, leaves: Int = .max, back: @escaping (Int) -> Bool = { _ in false }, stopAt: Int = .max) -> (verdict: Verdict?, r: Refused?, now: [Int], heard: [String], steps: Int, atStop: Int) {
    let mac = Program(), ends = [31.0, 12, 275_760], parts = start.map { mac.add(kAXIncrementorRole, [kAXValueAttribute: $0, kAXMinValueAttribute: -3.4e38, kAXMaxValueAttribute: 3.4e38], offers: [kAXIncrementAction, kAXDecrementAction]) }
    let el = mac.add("AXDateTimeArea", kids: parts)
    _ = mac.add(kAXWindowRole, kids: [mac.add("AXWebArea", kids: [el])])
    var gregorian = Calendar(identifier: .gregorian); gregorian.timeZone = .current
    func now() -> [Int] { parts.map { Int(mac.number($0)) } }
    func date() -> Date? {
      let n = now(), want = DateComponents(year: n[2], month: n[1], day: n[0])
      return n.contains(0) ? nil : gregorian.date(from: want).flatMap { gregorian.component(.day, from: $0) == want.day ? $0 : nil }
    }
    func text() -> String { date().map { let c = gregorian.dateComponents([.year, .month, .day], from: $0); return String(format: "%04d-%02d-%02d", c.year!, c.month!, c.day!) } ?? "" }
    func tell() { mac.show(el, kAXValueAttribute, date() ?? Date()); for part in parts { mac.show(part, kAXValueDescriptionAttribute, String(Int(mac.number(part)))) } }
    var heard: [String] = [], steps = 0, atStop = 0, last = text(), digits = ""
    func show(_ part: AXUIElement, _ n: Double) {
      mac.show(part, kAXValueAttribute, n)
      if text() != last { last = text(); heard.append(last) }
      if back(steps) { for (part, n) in zip(parts, start) { mac.show(part, kAXValueAttribute, n) }; last = text() }
      tell()
    }
    tell()
    mac.onAct = { part, name in
      steps += 1
      let end = ends[parts.firstIndex(of: part)!], new = mac.number(part) + (name == kAXIncrementAction ? 1 : -1)
      show(part, new > end ? 1 : new < 1 ? end : new)
    }
    mac.onKey = { digit, _ in digits += digit; if types, let part = mac.focused { show(part, Double(digits)!) } }
    if leaves < .max {
      let other = mac.add(kAXTextFieldRole)
      mac.onKey = { digit, _ in
        guard let part = mac.focused, part != other else { strays += digit; return }
        digits += digit
        let now = digits
        TrialClock.after(0.05) { show(part, Double(now)!); if now.count == leaves { mac.focused = other } }
      }
    }
    let got = mac.run(set(want), on: el, web: true) { _ in if steps >= stopAt { atStop = max(atStop, steps); throw Refused(.paused, "The owner has the mouse.") } }
    return (got.verdict, got.r, now(), heard, steps, atStop)
  }
  let blank = kept([0, 0, 0], to: "2026-12-31"), birthday = kept([0, 0, 0], to: "1987-02-28"), typed = kept([0, 0, 0], to: "2026-12-31", types: true)
  out["17 an empty date: the page hears of it only once it is there: \(blank)"] = blank.verdict == reached && blank.now == [31, 12, 2026] && blank.heard.last == "2026-12-31" && blank.heard.count <= 31
  out["17 a birthday: \(birthday)"] = birthday.verdict == reached && birthday.now == [28, 2, 1987] && birthday.heard.last == "1987-02-28" && birthday.heard.count <= 31
  out["17 a page that takes digits needs no step for the year: \(typed)"] = typed.verdict == reached && typed.now == [31, 12, 2026] && typed.steps == 31 + 12 && typed.heard.last == "2026-12-31"
  let left = kept([4, 5, 1000], to: "2026-12-31", types: true, leaves: 2)
  out["25 the keyboard leaves the year after its second digit: no digit lands elsewhere, and it is not told as done: \(left.now), \(strays)"] = strays.isEmpty && left.now[2] == 20 && left.r == nil && [.sent, .other].contains(left.verdict)
  let month = kept([0, 5, 0], to: "2026-12-31"), noYear = kept([4, 5, 0], to: "2026-12-31"), long = kept([4, 5, 1000], to: "2026-12-31")
  for (name, half) in [("only the month", month), ("all but the year", noYear), ("a year long ago", long)] {
    // One that is there is a date all the way, so the page hears of each year.
    out["18 \(name) is there: \(half.now), heard \(half.heard.count) times"] = half.verdict == reached && half.now == [31, 12, 2026] && half.heard.last == "2026-12-31" && (half.heard.count <= 60 || name == "a year long ago")
  }
  let filled = kept([2, 1, 2026], to: "1950-06-15")
  out["19 76 years back go as before: \(filled)"] = filled.verdict == reached && filled.now == [15, 6, 1950] && filled.steps == 76 + 5 + 13
  let tooFar = kept([0, 0, 0], to: "3001-01-01")
  out["20 too far: refused before anything changes: \(tooFar)"] = tooFar.r?.message.contains("Click it and type it.") == true && tooFar.steps == 0 && tooFar.now == [0, 0, 0]
  let taken = kept([4, 5, 1000], to: "2026-12-31", back: { $0 == 250 })
  out["21 the page puts its date back on the way: the years after it are left out: \(taken.heard.count)"] = [.sent, .other].contains(taken.verdict) && taken.heard.count <= 350
  for at in [1, 700, 2_040] {
    let stopped = kept([0, 0, 0], to: "2026-12-31", stopAt: at)
    out["22 the brake after \(at) steps: \(stopped)"] = stopped.r?.code == .paused && stopped.steps == at && stopped.atStop == at
  }
  // A date that is there gives way to the new one by days that are: wherever it is stopped, the page has a date.
  for (from, to) in [([31, 1, 1900], "2026-12-31"), ([31, 1, 1900], "2024-02-29"), ([29, 2, 2024], "1900-03-31"), ([31, 3, 2026], "2026-02-05")] as [([Double], String)] {
    let whole = kept(from, to: to)
    out["24 from \(from) to \(to): it never goes empty: \(whole.now), \(whole.steps) steps"] = whole.verdict == reached && !whole.heard.contains("") && whole.heard.last == to
    out["24 from \(from) to \(to): nor where it is stopped"] = stride(from: 1, to: whole.steps, by: max(1, whole.steps / 12)).allSatisfy { at in let end = kept(from, to: to, stopAt: at); return end.r?.code == .paused && end.steps == at && !end.heard.contains("") }
  }

  /// A time with seconds as WebKit keeps it: an empty part (nil) says 0, an empty half -1, the first step fills it with its least, and while one is empty
  /// the whole field is 12:30 and the page hears of none. With `half` the hours go to 12.
  func timed(_ start: [Int?], half: Bool = false, to want: String) -> (verdict: Verdict?, r: Refused?, now: [Int?], heard: [String]) {
    let mac = Program(), ranges = [half ? 1...12 : 0...23, 0...59, 0...59, 0...1]
    var now = start, heard: [String] = []
    let parts = start.map { _ in mac.add(kAXIncrementorRole, [kAXMinValueAttribute: -3.4e38, kAXMaxValueAttribute: 3.4e38], offers: [kAXIncrementAction, kAXDecrementAction]) }
    let el = mac.add("AXDateTimeArea", kids: parts)
    _ = mac.add(kAXWindowRole, kids: [mac.add("AXWebArea", kids: [el])])
    func tell() {
      let all = now.compactMap { $0 }, isWhole = all.count == now.count, at = isWhole ? [half ? all[0] % 12 + all[3] * 12 : all[0], all[1], all[2]] : [12, 30, 0]
      for (i, part) in parts.enumerated() {
        mac.show(part, kAXValueAttribute, Double(now[i] ?? (i == 3 ? -1 : 0)))
        mac.show(part, kAXValueDescriptionAttribute, i == 3 ? now[i].map { ["AM", "PM"][$0] } ?? "" : now[i].map(String.init) ?? "")
      }
      mac.show(el, kAXValueAttribute, Calendar(identifier: .gregorian).date(from: DateComponents(year: 1970, month: 1, day: 1, hour: at[0], minute: at[1], second: at[2]))!)
      let text = isWhole ? at.map { String(format: "%02d", $0) }.joined(separator: ":") : ""
      if text != heard.last ?? "" { heard.append(text) }
    }
    tell(); heard = []
    mac.onAct = { part, name in
      let i = parts.firstIndex(of: part)!, range = ranges[i], new = now[i].map { $0 + (name == kAXIncrementAction ? 1 : -1) } ?? range.lowerBound
      now[i] = new > range.upperBound ? range.lowerBound : new < range.lowerBound ? range.upperBound : new
      tell()
    }
    let got = mac.run(set(want), on: el, web: true)
    return (got.verdict, got.r, now, heard)
  }
  for (what, start, half, want, end) in [
    ("an empty time", [nil, nil, nil], false, "09:05", [9, 5, 0]), ("an empty time that is to be the one WebKit gives an empty field", [nil, nil, nil], false, "12:30", [12, 30, 0]), ("midnight", [nil, nil, nil], false, "00:00", [0, 0, 0]),
    ("only the seconds are empty", [9, 5, nil], false, "09:05", [9, 5, 0]), ("one of twelve hours", [nil, nil, nil, nil], true, "14:05", [2, 5, 0, 1]), ("one of twelve hours, only the seconds are empty", [2, 5, nil, 1], true, "14:05", [2, 5, 0, 1]),
    ("only the seconds are empty, at the time WebKit gives an empty field", [12, 30, nil], false, "12:30", [12, 30, 0]), ("half past twelve is there already", [12, 30, 0], false, "12:30", [12, 30, 0]),
    ("half past twelve with other seconds", [12, 30, 17], false, "12:30", [12, 30, 17]), ("only the hour is another one", [9, 30, nil], false, "12:30", [12, 30, 0]), ("nor are the seconds empty", [9, 30, 0], false, "12:30", [12, 30, 0]),
    ("half past twelve of twelve hours", [12, 30, nil, 1], true, "12:30", [12, 30, 0, 1]), ("seconds that are there stay", [9, 5, 17], false, "14:30", [14, 30, 17]), ("no seconds past the minute stay so", [9, 5, 0], false, "14:30", [14, 30, 0])] as [(String, [Int?], Bool, String, [Int?])] {
    let got = timed(start, half: half, to: want), isSame = end.map { $0 ?? -1 } == got.now.map { $0 ?? -1 }
    out["23 seconds, \(what): \(got)"] = got.verdict == reached && isSame && (got.heard.last?.isEmpty == false || got.heard.isEmpty && start.allSatisfy { $0 != nil })
  }
  let there = timed([9, 5, 17], to: "09:05")
  out["23 right already: the seconds are left alone: \(there)"] = there.verdict == reached && there.now == [9, 5, 17] && there.heard.isEmpty

  /// A list in a page; `more`: rows that come each time its last one is in view, `sticks`: scrolling does nothing, `late`: seconds until it shows,
  /// `skip`: a link far beside it, above all, that `scrolls` or not.
  func list(_ rows: Int, more: Int = 0, sticks: Bool = false, frame: Bool = false, late: Double = 0, skip: Bool = false, scrolls: Bool = true) -> (mac: Program, el: AXUIElement, top: () -> Double) {
    let mac = Program(), el = mac.add(kAXListRole), group = mac.add(kAXGroupRole, kids: [el]), page = mac.add("AXWebArea", kids: [group]), window = mac.add(kAXWindowRole, kids: [page])
    let view = CGRect(x: 0, y: 40, width: 300, height: 100)
    var all: [AXUIElement] = [], top = 0.0
    let link = mac.add("AXLink", [kAXParentAttribute: el])
    func lay() {
      for (i, r) in all.enumerated() { mac.frames[r] = CGRect(x: 0, y: view.minY - top + Double(i) * 20, width: 300, height: 20) }
      mac.frames[link] = CGRect(x: -9999, y: view.minY - top - 20, width: 100, height: 20)
    }
    func grow(_ n: Int) { for _ in 0..<n { let r = mac.add(kAXGroupRole, [kAXParentAttribute: el]); all.append(r) }; mac.show(el, kAXChildrenAttribute, (skip ? [link] : []) + all); lay() }
    mac.frames[el] = view; mac.frames[group] = view
    mac.frames[page] = CGRect(x: 0, y: 0, width: 800, height: 600); mac.frames[window] = mac.frames[page]
    grow(rows)
    mac.onAct = { row, name in
      guard name == "AXScrollToVisible", !sticks, row != link || scrolls else { return }
      let i = all.firstIndex(of: row) ?? 0
      func go() { top = min(max(top, Double(i + 1) * 20 - view.height), Double(i) * 20); lay() }
      if late > 0 { TrialClock.after(late, go) } else { go() }
      if more > 0, i == all.count - 1 { TrialClock.after(0.03) { grow(more) } }
    }
    return (mac, frame ? group : el, { top })
  }
  let l = list(50), down = l.mac.run(to("bottom"), on: l.el, web: true), low = l.top(), again = l.mac.run(to("bottom"), on: l.el, web: true), once = l.mac.sent.count, high = l.mac.run(to("top"), on: l.el, web: true)
  out["6 the end comes into view, and the start: \(down) \(high)"] = down.verdict == reached && low == 900 && high.verdict == reached && l.top() == 0
  out["7 at its end already: as in AppKit: \(again)"] = again.r?.message == "This is already scrolled all the way down." && once == 1
  let near = list(6), around = list(50, frame: true), inFrame = around.mac.run(to("bottom"), on: around.el, web: true)
  _ = near.mac.run(to("bottom"), on: near.el, web: true)
  out["6 the last row right under the list is not in view yet"] = near.top() == 20
  out["6 a frame around the list: \(inFrame)"] = inFrame.verdict == reached && around.top() == 900
  let endless = list(50, more: 10), on = endless.mac.run(to("bottom"), on: endless.el, web: true, seconds: 8)
  out["8 a list without an end: ten times, not done: \(on)"] = on.verdict == .sent && endless.mac.sent.count == 10
  let still = list(50, sticks: true), empty = list(0), amount = list(50)
  out["what takes nothing is refused as before"] = [still.mac.run(to("bottom"), on: still.el, web: true), empty.mac.run(to("bottom"), on: empty.el, web: true), amount.mac.run(["verb": "scroll", "dx": 0, "dy": 100], on: amount.el, web: true)].allSatisfy { $0.r?.message == cannotScrollPage.message }

  func timed(_ l: (mac: Program, el: AXUIElement, top: () -> Double), _ edge: String) -> (end: (verdict: Verdict?, r: Refused?), ms: UInt64) {
    let from = nowNs(), end = l.mac.run(to(edge), on: l.el, web: true)
    return (end, (nowNs() - from) / 1_000_000)
  }
  for late in [0.6, 1.5] {
    let slow = list(50, late: late), end = timed(slow, "bottom")
    out["12 a page that answers after \(late) s is judged by what it shows: \(end)"] = end.end.verdict == reached && slow.top() == 900
  }
  let stands = timed(list(50, sticks: true), "bottom")
  out["12 one that stands still is refused after \(stands.ms) ms"] = stands.end.r?.message == cannotScrollPage.message && stands.ms < 2_500
  for scrolls in [true, false] {
    let l = list(50, skip: true, scrolls: scrolls), down = timed(l, "bottom"), low = l.top(), up = timed(l, "top")
    out["13 a link beside the page, which \(scrolls ? "scrolls it" : "does nothing"), is no end of it: \(down) \(up)"] = down.end.verdict == reached && low == 900 && up.end.verdict == reached && l.top() == 0
  }

  /// A window with one or two of a name before 3000 other things, so that never all of it is read.
  func cut(_ same: Int) -> (mac: Program, window: AXUIElement, list: AXUIElement) {
    let mac = Program(), hits = (0..<same).map { _ in mac.add(kAXStaticTextRole, [kAXTitleAttribute: "Item 120"]) }, list = mac.add(kAXListRole, [kAXTitleAttribute: "List"], kids: hits)
    let window = mac.add(kAXWindowRole, kids: [list, mac.add(kAXGroupRole, kids: (0..<3_000).map { _ in mac.add(kAXStaticTextRole) })])
    mac.frames[window] = CGRect(x: 0, y: 0, width: 800, height: 600)
    return (mac, window, list)
  }
  func scroll(_ same: Int) -> (verdict: Verdict?, r: Refused?) { let c = cut(same); return c.mac.run(["verb": "scroll", "until": ["name": "Item 120"]], on: c.list) }
  func find(_ same: Int, _ use: String) -> (el: AXUIElement?, r: Refused?) {
    let c = cut(same)
    do { return (try search(Wish(["named": ["name": "Item 120"], "for": use, "wait": 0, "scroll": true]), CutSight(mac: c.mac, window: c.window)) {}?.hits.first?.el, nil) } catch { return (nil, error as? Refused) }
  }
  let one = scroll(1), two = scroll(2), looked = find(1, "scroll"), twice = find(2, "scroll"), press = find(1, "text")
  out["9 not all read, one match: a scroll goes there: \(one)"] = one.verdict == reached && looked.el != nil
  out["9 two stay ambiguous: \(two)"] = two.r?.code == .ambiguous && twice.r?.code == .ambiguous
  out["9 any other step stays ambiguous: \(String(describing: press.r))"] = press.r?.partly == true
  TrialClock.stop()

  for asSheet in [false, true] {
    let desk = PanelDesk("save-panel", asSheet: asSheet, title: "Save")
    func enter(_ el: AXUIElement) -> String? { pressedByEnter(in: el, world.places).flatMap { world.places.value($0, kAXTitleAttribute) } as? String }
    out["10 Enter in a Save window presses Save, sheet \(asSheet)"] = enter(desk.panel.el) == "Save"
    desk.add("OKButton", in: desk.page)
    out["10 a window of a program without a default button, sheet \(asSheet)"] = enter(desk.page.el) == nil
  }
  seenCases(&out)
  tell(out)
}

/// Pages on a made-up screen that the real eyes find and watch, so that they and not the trial say what the judge is told of them.
private func seenCases(_ out: inout [String: Bool]) {
  typealias M = MadeUpZones
  TrialClock.start()
  defer { TrialClock.stop() }
  world.whole = WholeTree(calls: WholeTreeCalls(started: { _ in nil }, chromeLike: { _ in false }, isOn: { _, _ in false }, set: { _, _, _ in .success }))
  world.secureInput = { false }
  /// A list of 50 rows in a page, scrolled down from behind. `bar`: where the bar of the page stands before and after, nil when there is none.
  /// `endless`: ten more rows come with each last one. `front`: in the window in front, where the wheel does it. `at`: where it stands before.
  /// `holds`: the page keeps it there. `link`: one far beside it, above all. `wheels`: how often the wheel turned.
  func down(bar: (from: Double, to: Double)?, endless: Bool = false, front: Bool = false, edge: String = "bottom", at: Double = 0, rows: Int = 50, holds: Bool = false, link: Bool = false) -> (verdict: Verdict?, r: Refused?, atEnd: Bool, wheels: Int) {
    let mac = M(), eyes = Eyes(Camera()), whole = CGRect(x: 100, y: 100, width: 700, height: 500), view = CGRect(x: 120, y: 200, width: 300, height: 100)
    madeUp = mac.screen; world.places = mac.calls
    let window = mac.add(kAXWindowRole, "Letter", whole, in: mac.app(M.letter)), area = mac.add(kAXScrollAreaRole, "", whole, in: window)
    mac.app(M.letter).more = [kAXFocusedWindowAttribute: window.el, kAXWindowsAttribute: [window.el] as CFArray]
    mac.windows = [mac.window(10, M.letter, "Letter", whole)]
    let el = mac.add(kAXListRole, "Rows", view, in: mac.add("AXWebArea", "", whole, in: area))
    var scroller: M.Node?
    if let bar {
      scroller = mac.add(kAXScrollBarRole, "", CGRect(x: 790, y: 100, width: 10, height: 500), in: area, [kAXValueAttribute: bar.from as CFNumber])
      area.more[kAXVerticalScrollBarAttribute] = scroller!.el
    }
    let sideways = edge == "left" || edge == "right", beside = link ? mac.add("AXLink", "Skip", in: el) : nil, first = el.kids.count, long = sideways ? 90.0 : 20.0, seen = sideways ? view.width : view.height
    var top = at, wheels = 0
    func lay() {
      for (i, row) in el.kids.dropFirst(first).enumerated() {
        let from = Double(i) * long - top
        row.frame = sideways ? CGRect(x: view.minX + from, y: view.minY, width: long, height: 100) : CGRect(x: 120, y: view.minY + from, width: 300, height: 20)
      }
      beside?.frame = CGRect(x: -9999, y: view.minY - top - 20, width: 100, height: 20)
    }
    func grow(_ n: Int) { for _ in 0..<n { _ = mac.add(kAXGroupRole, "", in: el) }; lay() }
    grow(rows)
    var calls = BehindCalls.macOS
    calls.actions = { _ in [] }; calls.settable = { _, _ in false }; calls.set = { _, _, _ in .failure }
    calls.act = { at, name in
      guard name == "AXScrollToVisible", let i = el.kids.firstIndex(where: { CFEqual($0.el, at) }) else { return .actionUnsupported }
      top = min(max(top, Double(i + 1) * 20 - view.height), Double(i) * 20); lay()
      scroller?.more[kAXValueAttribute] = bar!.to as CFNumber
      if endless, i == el.kids.count - 1 { TrialClock.after(0.03) { grow(10) } }
      return .success
    }
    func atEnd() -> Bool {
      let last = el.kids.last!.frame!, start = el.kids[first].frame!
      return ["bottom": last.maxY <= view.maxY, "top": start.minY >= view.minY, "right": last.maxX <= view.maxX, "left": start.minX >= view.minX][edge]!
    }
    /// The wheel as a page takes it.
    func turn(_ move: Hand) {
      guard case let .wheel(dx, dy) = move else { return }
      wheels += 1
      let to = min(max(0, top + (sideways ? dx : dy)), max(0, Double(el.kids.count - first) * long - seen))
      guard !holds, to != top else { return }
      top = to; lay()
      if let bar { scroller?.more[kAXValueAttribute] = bar.to as CFNumber }
      if endless, edge == "bottom" { TrialClock.after(0.03) { grow(10) } }
    }
    do {
      eyes.pin = front ? nil : Pin(pid: M.letter, windowId: 10)
      let v = try eyes.find(Wish(["named": ["name": "Rows"] as Json, "for": "scroll", "wait": 0, "scroll": false])) {}
      let act = try Act(["snap": (v["snap"] as? Json ?? v)["id"] as? String ?? "", "at": ["ref": 0]].merging(to(edge)) { $1 })
      _ = try eyes.look(act)
      var aim = try eyes.aim(nil)
      if front { aim.hand = turn }
      let watch = try eyes.watch(act) {}, engine = BehindEngine(calls: calls)
      let left = try engine.send(Deed(act, front: front), to: aim, still: {}, may: {}, deadlineNs: nowNs() + 8_000_000_000)
      return (try watch.verdict(of: engine, left: left), nil, atEnd(), wheels)
    } catch { return (nil, error as? Refused, atEnd(), wheels) }
  }
  let short = down(bar: (0, 0.97)), inner = down(bar: (1, 1), endless: true), none = down(bar: nil), never = down(bar: nil, endless: true)
  out["14 the bar of the page stays short of its end, the last thing is in view: \(short)"] = short.verdict == reached && short.atEnd
  out["15 the page is at its end all along, the list in it is not: \(inner)"] = inner.verdict == .sent && !inner.atEnd
  let along = down(bar: (0.9, 1), endless: true)
  out["15 the page goes to its end with it, the list in it does not: \(along)"] = along.verdict == .sent && !along.atEnd
  out["16 no bar to read, the last thing is in view: \(none)"] = none.verdict == reached && none.atEnd
  out["16 no bar to read and no end: \(never)"] = never.verdict == .sent && !never.atEnd

  // In front the wheel does it, and the same last thing tells it. Of the 50 rows five are in view, and of twelve columns three and a third.
  for (edge, at, rows, end) in [("bottom", 0, 50, 900), ("top", 900, 50, 0), ("right", 0, 12, 780), ("left", 780, 12, 0)] as [(String, Double, Int, Double)] {
    let there = down(bar: nil, front: true, edge: edge, at: at, rows: rows), again = down(bar: nil, front: true, edge: edge, at: end, rows: rows)
    out["26 in front to the \(edge): \(there)"] = there.verdict == reached && there.atEnd
    let way = ["bottom": "down", "top": "up"][edge] ?? edge
    out["26 in front, at the \(edge) already: as in AppKit: \(again)"] = again.r?.message == "This is already scrolled all the way \(way)." && again.r?.began == false && again.wheels == 0
    let held = down(bar: nil, front: true, edge: edge, at: at, rows: rows, holds: true)
    out["27 a page that holds it, to the \(edge): never done: \(held)"] = held.verdict == .sent && !held.atEnd
  }
  let few = down(bar: nil, front: true, rows: 3), beside = down(bar: nil, front: true, edge: "top", at: 900, link: true)
  out["27 one with nothing to scroll: \(few)"] = few.r?.message == "This is already scrolled all the way down."
  out["26 a link beside the page is no end of it: \(beside)"] = beside.verdict == reached && beside.atEnd
  // The bar is the page's. It proves nothing of the list in it, and nothing against it.
  let whole = down(bar: (1, 1), front: true), shorter = down(bar: (0, 0.97), front: true), more = down(bar: (0.9, 1), endless: true, front: true), on = down(bar: nil, endless: true, front: true)
  out["28 in front, the page is at its end all along, the list goes to its own: \(whole)"] = whole.verdict == reached && whole.atEnd
  out["28 in front, the bar of the page stays short of its end: \(shorter)"] = shorter.verdict == reached && shorter.atEnd
  out["28 in front, the page goes to its end, the list in it does not: \(more)"] = more.verdict == .sent && !more.atEnd
  out["28 in front, a list without an end: \(on)"] = on.verdict == .sent && !on.atEnd
}

// MARK: a page of WebKit

private let html = """
<body style="margin:0"><input id=other aria-label=Other value=x>
<input id=date type=date value="2026-01-02"><input id=empty type=date><input id=time type=time value="09:05"><input id=strict type=date value="2026-01-02"><input id=late type=date value="2026-01-02">
<input id=bounded type=date min="2020-01-01" max="2030-12-31"><input id=birthday type=date><input id=old type=date value="2026-01-02"><input id=ancient type=date value="0800-05-04"><span lang=ja><input id=japan type=date></span>
<input id=half type=date><input id=noyear type=date><input id=clock type=time><input id=moment type=datetime-local><input id=month type=month><input id=week type=week><input id=stepped type=date><input id=longstepped type=date value="0800-05-04"><input id=midnight type=time><input id=stopped type=date><input id=stopping type=date value="2026-01-02">
<input id=seconds type=time step=1><input id=begun type=time step=1><input id=filled type=time step=1 value="09:05:17"><input id=whole type=datetime-local step=1>
<input id=noon type=time step=1><input id=halfnoon type=time step=1><input id=isnoon type=time step=1 value="12:30:00"><input id=fromnine type=time step=1 value="09:05:00">
<style>.box{height:120px;width:300px;overflow:auto;border:1px solid}</style>
<div id=list class=box role=list aria-label=List tabindex=0></div><div id=table class=box role=group aria-label=Table></div>
<div id=more class=box role=list aria-label=More></div><div id=endless class=box role=list aria-label=Endless></div>
<script>
let log = [];
for (const t of ["input", "change"]) document.addEventListener(t, (e) => log.push(t + " " + e.target.id + " " + e.target.value));
strict.addEventListener("input", () => { strict.value = "2026-01-02"; });
late.addEventListener("change", () => { late.value = "2026-01-02"; });
const fill = (box, n) => { for (let i = 0; i < n; i++) { const d = document.createElement("div"); d.setAttribute("role", "listitem"); d.textContent = "Item " + (box.children.length + 1); box.append(d); } };
const atEnd = (box) => box.scrollTop + box.clientHeight >= box.scrollHeight - 1;
fill(list, 200); fill(more, 50); fill(endless, 50);
const row = (tag, n) => "<tr>" + Array.from({ length: 12 }, (_, i) => `<${tag} style="min-width:90px">${tag} ${n} ${i + 1}</${tag}>`).join("") + "</tr>";
table.innerHTML = "<table>" + row("th", 0) + [1, 2, 3, 4, 5].map((n) => row("td", n)).join("") + "</table>";
more.addEventListener("scroll", () => { if (atEnd(more) && more.children.length < 200) fill(more, 50); });
endless.addEventListener("scroll", () => { if (atEnd(endless)) fill(endless, 50); });
</script></body>
"""

/// Nothing comes to the front and no window of another program is asked. Without the permission nothing can be asked, and while the screen is locked
/// macOS gives a program in place of its windows: then it only says so.
func realPageTest() -> Never {
  guard AXIsProcessTrusted(), !screenLocked() else { tell([AXIsProcessTrusted() ? "locked" : "untrusted": true]) }
  let app = NSApplication.shared
  app.setActivationPolicy(.accessory)
  let view = WKWebView(frame: NSRect(x: 0, y: 0, width: 700, height: 640)), window = NSWindow(contentRect: view.frame, styleMask: [.titled], backing: .buffered, defer: false)
  window.contentView = view; window.alphaValue = 0; window.ignoresMouseEvents = true
  window.orderBack(nil)
  view.loadHTMLString(html, baseURL: nil)
  DispatchQueue.global().async { tell(askPage(view)) }
  withExtendedLifetime(window) { app.run() }
  exit(1)
}

private func askPage(_ view: WKWebView) -> [String: Bool] {
  var out: [String: Bool] = [:]
  func js(_ code: String) -> String {
    let done = DispatchSemaphore(value: 0)
    var said = ""
    DispatchQueue.main.async { view.evaluateJavaScript(code) { v, e in said = v.map { "\($0)" } ?? "\(String(describing: e))"; done.signal() } }
    done.wait()
    return said
  }
  let me = AXUIElementCreateApplication(getpid())
  /// By the id or the label it has in the page.
  func find(_ id: String) -> AXUIElement? {
    var left = axElements(axValue(me, kAXWindowsAttribute)), seen: Set<AXUIElement> = [me]
    while let el = left.popLast() {
      guard seen.insert(el).inserted else { continue }
      if axValue(el, "AXDOMIdentifier") as? String == id { return el }
      left += axElements(axValue(el, kAXChildrenAttribute))
    }
    return nil
  }
  let until = nowNs() + 10_000_000_000
  while js("document.readyState + document.querySelectorAll('.box').length") != "complete4" || find("endless") == nil { guard nowNs() < until else { return ["the page is read": false] }; usleep(50_000) }

  let drawn = [Win([kCGWindowNumber as String: 7, kCGWindowOwnerPID as String: getpid(), kCGWindowBounds as String: CGRect(x: 0, y: 0, width: 1000, height: 800).dictionaryRepresentation] as Json)].compactMap { $0 }
  let witness = WitnessCalls(windows: { drawn }, keys: { .page }, newest: { _ in }, tiles: { _, _ in throw Refused(.permission, "") }, pointer: { nil }, active: { nil })
  /// One step as the helper does it from behind, with the macOS calls themselves. `may`: the brake. `keys`: false when nobody
  /// can tell where the keys go.
  func run(_ v: Json, on id: String, keys: Bool = true, may: @escaping () throws -> Void = {}) -> (verdict: Verdict?, r: Refused?) {
    guard let el = find(id) else { return (nil, nil) }
    var calls = BehindCalls.macOS
    if !keys { calls.keys = { _, _ in .unknown } }
    do {
      let act = try Act(v.merging(["snap": "s", "at": ["ref": 0]]) { $1 }), engine = BehindEngine(calls: calls), aim = Aim(pid: getpid(), window: 7, role: axValue(el, kAXRoleAttribute) as? String ?? "", web: true, el: el)
      let watch = try Watched(Want(act), of: Subject(pid: getpid(), window: 7, el: el, web: true, behind: true), calls: witness, ledgers: Ledgers()) {}
      let left = try engine.send(Deed(act, front: false), to: aim, still: {}, may: may, deadlineNs: nowNs() + 9_000_000_000)
      return (try watch.verdict(of: engine, left: left), nil)
    } catch { return (nil, error as? Refused) }
  }
  /// What each part says and what it is taken for, with the date of the whole field: enough to judge a case from the log alone.
  func parts(_ id: String) -> String {
    guard let el = find(id) else { return "not found" }
    let read = BehindCalls.macOS.read, parts = Control(el: el, read: read).parts() ?? []
    return (parts.map { "\($0.kind) \(read($0.el, kAXValueAttribute).map { "\($0)" } ?? "-") \"\(read($0.el, kAXValueDescriptionAttribute).map { "\($0)" } ?? "-")\"\($0.now == nil ? " empty" : "")" } + ["whole \(read(el, kAXValueAttribute).map { "\($0)" } ?? "-")"]).joined(separator: ", ")
  }
  /// A field is set while `focus` has the focus: the events, who has the focus then, and its parts before and after.
  func sets(_ id: String, _ value: String, focus: String = "", keys: Bool = true, may: @escaping () throws -> Void = {}) -> (verdict: Verdict?, r: Refused?, log: [String], focus: String, value: String, ms: UInt64, was: String, now: String) {
    let was = parts(id)
    _ = js("document.activeElement.blur(); \(focus.isEmpty ? "" : "\(focus).focus();") log = []; 0")
    let from = nowNs(), got = run(set(value), on: id, keys: keys, may: may), ms = (nowNs() - from) / 1_000_000
    usleep(50_000)
    let log = js("log.join('|')")
    return (got.verdict, got.r, log.isEmpty ? [] : log.components(separatedBy: "|"), js("document.activeElement.id"), js("\(id).value"), ms, was, parts(id))
  }
  /// `input` came, the last one with this value, and one `change` after it.
  func heard(_ log: [String], _ id: String, _ value: String) -> Bool { log.suffix(2) == ["input \(id) \(value)", "change \(id) \(value)"] && log.filter { $0.hasPrefix("change") }.count == 1 }

  let date = sets("date", "2026-12-31"), time = sets("time", "14:30"), empty = sets("empty", "2026-12-31"), other = sets("date", "2025-02-28", focus: "other"), same = sets("date", "2025-02-28"), own = sets("date", "2025-02-20", focus: "date")
  out["1 a date: \(date)"] = date.verdict == reached && heard(date.log, "date", "2026-12-31") && date.focus.isEmpty
  out["1 an empty date: \(empty)"] = empty.verdict == reached && heard(empty.log, "empty", "2026-12-31")
  out["1 a date that had the focus keeps it: \(own)"] = own.verdict == reached && own.log.last == "input date 2025-02-20" && own.focus == "date"
  out["2 a time: \(time)"] = time.verdict == reached && heard(time.log, "time", "14:30")
  out["3 another field had the focus and has it again: \(other)"] = other.verdict == reached && heard(other.log, "date", "2025-02-28") && other.focus == "other"
  out["4 right already: \(same)"] = same.verdict == reached && same.log.isEmpty && same.focus.isEmpty
  for id in ["strict", "late"] {
    let refused = sets(id, "2026-12-31")
    out["5 a page that puts the old date back, \(id): \(refused)"] = refused.r == nil && [.sent, .other].contains(refused.verdict) && refused.value == "2026-01-02"
  }

  /// Steps these parts of an empty date once up, as a person who began to fill it.
  func begin(_ id: String, _ kinds: Set<DatePart>) {
    guard let parts = find(id).flatMap({ Control(el: $0, read: BehindCalls.macOS.read).parts() }) else { return }
    for part in parts where kinds.contains(part.kind) { _ = BehindCalls.macOS.act(part.el, kAXIncrementAction) }
  }
  begin("half", [.month]); begin("noyear", [.month, .day])
  for (id, want) in [("bounded", "2026-12-31"), ("birthday", "1987-02-28"), ("half", "2026-12-31"), ("noyear", "2026-12-31"), ("ancient", "2026-12-31"), ("japan", "2026-12-31"), ("old", "1950-06-15"), ("clock", "14:30"), ("midnight", "00:00"), ("moment", "2026-12-31 14:30"), ("stepped", "2026-12-31"), ("longstepped", "2026-12-31")] {
    let got = sets(id, want, focus: "other", keys: !id.hasSuffix("stepped")), inputs = got.log.filter { $0.hasPrefix("input") }.count
    out["9 \(id), \(got.ms) ms, \(inputs) times input: \(got)"] = got.verdict == reached && heard(got.log, id, want.replacingOccurrences(of: " ", with: "T")) && got.focus == "other" && got.ms < 1_500 && (inputs <= 100 || ["ancient", "longstepped"].contains(id)) // a filled date tells the page each year
  }
  begin("begun", [.hour, .hourOf12, .minute, .half])
  for (id, want, seconds) in [("seconds", "14:30", "00"), ("begun", "14:30", "00"), ("filled", "14:30", "17"), ("whole", "2026-12-31 14:30", "00")] {
    let got = sets(id, want, focus: "other"), value = want.replacingOccurrences(of: " ", with: "T")
    // A page may leave out seconds that are 0.
    out["11 \(id), a time with seconds: \(got)"] = got.verdict == reached && (got.value == value + ":" + seconds || seconds == "00" && got.value == value) && heard(got.log, id, got.value) && got.focus == "other"
  }
  begin("halfnoon", [.hour, .hourOf12, .minute, .half])
  for id in ["noon", "halfnoon", "isnoon", "fromnine"] {
    let got = sets(id, "12:30", focus: "other")
    out["12 \(id), the time WebKit also gives for an empty one: \(got)"] = got.verdict == reached && ["12:30", "12:30:00"].contains(got.value) && got.focus == "other"
  }
  for id in ["month", "week"] {
    let kind = js("\(id).type"), got = sets(id, "2026-12-31")
    out["9 \(id), here a field of \(kind): refused as it was: \(got)"] = got.r != nil && got.log.isEmpty && got.value.isEmpty
  }
  for (id, after) in [("stopped", 700), ("stopping", 12)] {
    var asked = 0
    let got = sets(id, "2026-12-31", keys: false) { asked += 1; if asked > after { throw Refused(.paused, "The owner has the mouse.") } }
    usleep(300_000)
    let later = js("log.length")
    out["10 \(id): the brake in the middle, nothing after it: \(got), \(later)"] = got.r?.code == .paused && later == "\(got.log.count)" && (id == "stopping") == !got.log.isEmpty && got.value != "2026-12-31"
  }

  func place(_ id: String) -> String { js("[\(id).scrollTop, \(id).scrollLeft].map(Math.round).join(' ')") }
  let down = run(to("bottom"), on: "list"), low = js("atEnd(list)"), again = run(to("bottom"), on: "list"), up = run(to("top"), on: "list"), high = place("list"), top = run(to("top"), on: "list")
  out["6 a list to its end: \(down)"] = down.verdict == reached && low == "1"
  out["6 and to its start: \(up), \(high)"] = up.verdict == reached && high == "0 0"
  out["7 at an end already: \(again) \(top)"] = again.r?.message == "This is already scrolled all the way down." && top.r?.message == "This is already scrolled all the way up."
  let right = run(to("right"), on: "table"), wide = js("(() => { const r = table.querySelector('th:last-child').getBoundingClientRect(), b = table.getBoundingClientRect(); return r.right <= b.right && r.left >= b.left; })()"), left = run(to("left"), on: "table"), back = js("table.scrollLeft < 5")
  out["6 a table to the right: \(right)"] = right.verdict == reached && wide == "1"
  out["6 and to the left: \(left)"] = left.verdict == reached && back == "1"
  let more = run(to("bottom"), on: "more"), all = js("more.children.length + ' ' + atEnd(more)")
  out["8 a list that loads more: \(more), \(all)"] = more.verdict == reached && all == "200 true"
  let from = nowNs(), endless = run(to("bottom"), on: "endless"), took = Double(nowNs() - from) / 1e9
  out["8 one that never ends: \(endless) after \(took) s"] = endless.verdict == .sent && took < 9
  out["the program never came to the front"] = DispatchQueue.main.sync { !NSApp.isActive }
  return out
}
