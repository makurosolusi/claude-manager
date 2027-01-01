// What counts as reached, which list a scroll means, what lies over a button, and far rows: the real engine, search, reader and judge on made-up
// programs that behave as those of native/desktop/sweep do. One line per check.
import AppKit

private var failed = false
private func check(_ name: String, _ parts: [(String, Bool)]) {
  let wrong = parts.filter { !$0.1 }.map(\.0)
  print(wrong.isEmpty ? "ok   \(name)" : "FAIL \(name): \(wrong.joined(separator: "; "))")
  if !wrong.isEmpty { failed = true }
}
private let reached = Verdict.done(.goal), click: Json = ["verb": "click"]
private func set(_ value: String) -> Json { ["verb": "set", "value": value] }
private func pick(_ row: String) -> Json { ["verb": "pick", "rows": [row]] }
private func seconds(_ f: () -> Void) -> Double { let from = nowNs(); f(); return Double(nowNs() - from) / 1e9 }

extension Program {
  /// How the search and a scroll to a name read it.
  var listing: ListingCalls {
    ListingCalls(read: { el -> Element? in
      guard let role = self.has[el]?[kAXRoleAttribute] as? String else { return nil }
      return Element(fake: el, role: role, subrole: "", name: self.has[el]?[kAXTitleAttribute] as? String ?? "", frame: self.frames[el] ?? .zero, kids: axElements(self.has[el]?[kAXChildrenAttribute] as AnyObject?), enabled: true)
    }, value: { self.calls.read($0, $1) }, frame: { self.frames[$0] }, ask: { _, _ in nil })
  }
}

// MARK: a state for a moment, and a late one

/// A pop-up of AppKit: its item is chosen, and the menu goes away after `closes`.
private func popUp(closes: Double) -> (mac: Program, el: AXUIElement) {
  let mac = Program(), items = ["Red", "Green"].map { mac.add(kAXMenuItemRole, [kAXTitleAttribute: $0]) }, menu = mac.add(kAXMenuRole, kids: items)
  let el = mac.add(kAXPopUpButtonRole, [kAXValueAttribute: "Green"], offers: [kAXPressAction])
  mac.onAct = { of, _ in
    if of == el { return mac.show(el, kAXChildrenAttribute, [menu]) }
    mac.show(el, kAXValueAttribute, mac.has[of]![kAXTitleAttribute]!)
    func gone() { mac.show(el, kAXChildrenAttribute, [AXUIElement]()) }
    if closes == 0 { gone() } else { TrialClock.after(closes, gone) }
  }
  return (mac, el)
}

private func momentCases() {
  let taken = popUp(closes: 0), slow = popUp(closes: 0.3)
  check("2 a pop-up that takes the value", [("done", taken.mac.run(pick("Red"), on: taken.el).verdict == reached), ("its menu goes away slowly", slow.mac.run(pick("Red"), on: slow.el).verdict == reached)])

  /// A box that is off, and what it shows each so long after the press; nil: it is gone.
  func box(_ shows: [(Double, Int?)]) -> Verdict? {
    let mac = Program(), el = mac.add(kAXCheckBoxRole, [kAXValueAttribute: 0])
    madeUp = MadeUpScreen(value: mac.calls.read, pid: { _ in Program.pid }, hit: { _ in nil }, windows: { [] }, displays: []); defer { madeUp = nil }
    let back = ReadBack(.on(true), of: el)
    for (after, now) in shows { TrialClock.after(after) { if let now { mac.show(el, kAXValueAttribute, now) } else { mac.has[el] = nil } } }
    return try? back.verdict {}
  }
  let boxes: [(String, [(Double, Int?)], Verdict)] = [("at once", [(0, 1)], reached), ("late", [(0.9, 1)], reached), ("never", [], .other), ("for a moment", [(0.01, 1), (0.15, 0)], .other), ("neither on nor off", [(0, 2)], .sent)]
  check("9 a box is done only when it stays on", boxes.map { name, shows, want in let got = box(shows); return ("\(name): \(String(describing: got))", got == want) })

  /// A slider at 0 that shows these numbers, each so long after it was written to.
  func slider(_ shows: [(Double, Double)]) -> (verdict: Verdict?, r: Refused?) {
    let mac = Program(), el = mac.add(kAXSliderRole, [kAXValueAttribute: 0.0, kAXMinValueAttribute: 0.0, kAXMaxValueAttribute: 100.0], can: [kAXValueAttribute])
    mac.onSet = { _, _, _ in for (after, n) in shows { TrialClock.after(after) { mac.show(el, kAXValueAttribute, n) } } }
    return mac.run(set("40"), on: el)
  }
  let sliders: [(String, [(Double, Double)], Verdict)] = [("late", [(0.9, 40)], reached), ("not at all", [], .other), ("elsewhere for good", [(0.1, 70)], .other), ("by way of another number", [(0.1, 20), (0.2, 30), (0.3, 40)], reached), ("for a moment", [(0.01, 40), (0.15, 0)], .other)]
  check("9 a number that comes late, never, or for a moment", sliders.map { name, shows, want in let got = slider(shows); return ("\(name): \(got)", got.verdict == want) })
}

private func windowCases() {
  let start = CGRect(x: 100, y: 100, width: 400, height: 300), wanted = CGPoint(x: 0, y: 40)
  /// As the window of the sweep that puts its frame back at once and takes the wanted one later. `to`: where it goes in the end; nil: nowhere.
  func move(after: Double, to: CGPoint?, _ op: WindowOp? = nil) -> WindowResult? {
    let mac = MadeUpMac([.init(id: 10, pid: MadeUpMac.letter, title: "Letter", frame: start)])
    var calls = mac.calls, moved = start
    calls.frame = { _ in moved }
    calls.set = { _, _, _ in if let to { TrialClock.after(after) { moved.origin = to } }; return .success }
    return try? WindowStep(MadeUpMac.el(10), id: 10, pid: MadeUpMac.letter, calls, check: {}).run(op ?? .move(wanted))
  }
  let late = move(after: 0.7, to: wanted), never = move(after: 0, to: nil), astray = move(after: 0.1, to: CGPoint(x: 500, y: 500)), sized = move(after: 0.1, to: wanted, .size(CGSize(width: 800, height: 600)))
  check("3 a window that moves late, never or elsewhere", [("after 700 ms: \(String(describing: late))", late?.verdict == reached && late?.holds?.origin == wanted), ("never: \(String(describing: never))", never?.verdict == .other && never?.holds == start),
    ("elsewhere: \(String(describing: astray))", astray?.verdict == .other && astray?.holds?.origin == CGPoint(x: 500, y: 500)), ("a size it ignores, though it moves", sized?.verdict == .other)])
}

// MARK: which list

/// Sees one made-up window, all of it in view.
private struct OneWindow: Sight {
  let mac: Program, window: AXUIElement
  func round(_ named: [Named], whole: Bool, check: () throws -> Void) throws -> Round {
    let got = try gathered([Root(el: window, clip: .infinite, first: false)], named, whole: whole, mac.listing, check: check)
    return Round(place: Whereabouts(pid: Program.pid, windowId: 7, frame: .zero, bundleId: ""), seen: got.seen, complete: got.complete, page: got.page)
  }
  func reaches(_ s: Seen, _ place: Whereabouts, for use: Use?) -> Bool { true }
  func same(_ s: Seen, _ place: Whereabouts) -> Bool { true }
  func bring(_ s: Seen) {}
}

private func listCases() {
  func find(_ mac: Program, _ window: AXUIElement, _ name: String, _ more: Json = [:]) -> (el: AXUIElement?, r: Refused?) {
    do { return (try search(Wish(["named": (["name": name] as Json).merging(more) { $1 }, "for": "scroll", "wait": 0, "scroll": false]), OneWindow(mac: mac, window: window)) {}?.hits.first?.el, nil) }
    catch let e as Refused { return (nil, e) } catch { return (nil, nil) }
  }
  /// A list in a scroll area with two bars, as each kit names it. `bars`: set by the engine alone.
  func tree(_ kit: String) -> (mac: Program, window: AXUIElement, list: AXUIElement, down: AXUIElement, right: AXUIElement, rows: [AXUIElement], texts: [AXUIElement]) {
    let mac = Program(), web = kit == "web"
    let texts = (1...200).map { mac.add(kAXStaticTextRole, [kAXTitleAttribute: "Item \($0)", kAXValueAttribute: "Item \($0)"]) }
    let rows = texts.map { t in mac.add(web ? kAXGroupRole : kAXRowRole, kids: [t]) }
    let list = mac.add(["AppKit": kAXTableRole, "SwiftUI": kAXOutlineRole][kit] ?? kAXListRole, [kAXTitleAttribute: "List", kAXRowsAttribute: rows], kids: rows)
    let bars = (0...1).map { _ in mac.add(kAXScrollBarRole, [kAXValueAttribute: 0.0, kAXEnabledAttribute: true], can: [kAXValueAttribute]) }
    let area = mac.add(kAXScrollAreaRole, [kAXVerticalScrollBarAttribute: bars[0], kAXHorizontalScrollBarAttribute: bars[1], kAXContentsAttribute: [list]], kids: [list] + bars)
    let label = mac.add(kAXStaticTextRole, [kAXTitleAttribute: "List", kAXValueAttribute: "List"]), around = web ? mac.add("AXWebArea", kids: [label, area]) : area
    let window = mac.add(kAXWindowRole, kids: web ? [around] : [label, around])
    let view = CGRect(x: 0, y: 40, width: 300, height: 400)
    func lay() {
      let y = view.minY - mac.number(bars[0]) * (4_000 - 400), x = -mac.number(bars[1]) * 300
      mac.frames[list] = CGRect(x: x, y: y, width: 600, height: 4_000)
      for (i, r) in rows.enumerated() { mac.frames[r] = CGRect(x: x, y: y + Double(i) * 20, width: 600, height: 20); mac.frames[texts[i]] = CGRect(x: x, y: y + Double(i) * 20, width: 100, height: 20) }
    }
    mac.frames[area] = view; mac.frames[around] = view; mac.frames[window] = CGRect(x: 0, y: 0, width: 800, height: 600); mac.frames[label] = CGRect(x: 0, y: 10, width: 60, height: 20)
    lay()
    mac.onSet = { el, name, to in mac.show(el, name, to); lay() }
    return (mac, window, list, bars[0], bars[1], rows, texts)
  }
  for kit in ["AppKit", "SwiftUI", "web"] {
    let t = tree(kit), found = find(t.mac, t.window, "List"), line = find(t.mac, t.window, "Item 3")
    var parts = [("the list, not its label: \(String(describing: found.r))", found.el == t.list), ("a line in it, as before", line.el == t.texts[2] || line.el == t.rows[2])]
    func go(_ more: Json) -> (verdict: Verdict?, r: Refused?) { t.mac.run((["verb": "scroll"] as Json).merging(more) { $1 }, on: found.el ?? t.window) }
    if kit != "web", found.el != nil { // a page has no scroll bars to set; PageTrial.swift scrolls one
      let down = go(["edge": "bottom"]), low = t.mac.number(t.down), up = go(["edge": "top"]), high = t.mac.number(t.down), to = go(["until": ["name": "Item 120"]]), y = t.mac.frames[t.texts[119]]!.minY, right = go(["edge": "right"]), wide = t.mac.number(t.right)
      parts += [("to bottom: \(down)", down.verdict == reached && low == 1), ("to top: \(up)", up.verdict == reached && high == 0), ("to right: \(right)", right.verdict == reached && wide == 1), ("to Item 120: \(to), at \(y)", to.verdict == reached && y >= 40 && y <= 420)]
    }
    check("4 \"List\" of a scroll in \(kit)", parts)
  }

  let mac = Program(), one = mac.add(kAXListRole, [kAXTitleAttribute: "Files"]), two = mac.add(kAXTableRole, [kAXTitleAttribute: "Files"]), button = mac.add(kAXButtonRole, [kAXTitleAttribute: "Mail"]), mail = mac.add(kAXOutlineRole, [kAXTitleAttribute: "Mail"])
  let table = mac.add(kAXTableRole), wide = mac.add(kAXGroupRole, [kAXTitleAttribute: "Table"], kids: [table]), area = mac.add(kAXScrollAreaRole, [kAXTitleAttribute: "Notes"]), press = mac.add(kAXButtonRole, [kAXTitleAttribute: "Zoom"]), zoom = mac.add(kAXGroupRole, [kAXTitleAttribute: "Zoom"])
  let window = mac.add(kAXWindowRole, kids: [one, two, button, mail, wide, area, press, zoom])
  let both = find(mac, window, "Files")
  let other = try? search(Wish(["named": ["name": "Table"], "for": "press", "wait": 0, "scroll": false]), OneWindow(mac: mac, window: window)) {}
  check("4 which one of a name", [("two lists: ambiguous", both.r?.code == .ambiguous), ("the second of them", find(mac, window, "Files", ["nth": 2]).el != nil), ("a button and a list: the list", find(mac, window, "Mail").el == mail), ("a scroll area", find(mac, window, "Notes").el == area),
    ("a named part of a page", find(mac, window, "Table").el == wide), ("a button before a group", find(mac, window, "Zoom").el == press), ("no group for a press", other == nil)])
}

// MARK: what lies over it, and far away

private func coveredCases() {
  /// A button at 100,100 and one beside it. `hit`: what the program says lies in the middle of the first; `beside`: of the second.
  func press(_ hit: (Program, _ button: AXUIElement, _ part: AXUIElement, _ plate: AXUIElement, _ group: AXUIElement, _ window: AXUIElement) -> AXUIElement?, tellsApart: Bool = true, inFront: Bool = false, web: Bool = false) -> (r: Refused?, pressed: Bool) {
    let mac = Program(), part = mac.add(kAXStaticTextRole), button = mac.add(kAXButtonRole, [kAXTitleAttribute: "Under"], kids: [part], offers: [kAXPressAction]), plate = mac.add(kAXStaticTextRole), title = mac.add(kAXStaticTextRole)
    let group = mac.add(kAXGroupRole, kids: [button, plate]), window = mac.add(kAXWindowRole, [kAXTitleUIElementAttribute: title], kids: [group, title])
    mac.frames[window] = CGRect(x: 0, y: 0, width: 800, height: 600); mac.frames[plate] = CGRect(x: 100, y: 200, width: 100, height: 20)
    let at = hit(mac, button, part, plate, group, window)
    mac.hit = { $0.y < 150 ? at : tellsApart ? plate : window }
    if inFront { mac.onHand = { _ in } }
    let got = mac.run(click, on: button, web: web)
    return (got.r, mac.sent == [kAXPressAction])
  }
  func isCovered(_ got: (r: Refused?, pressed: Bool)) -> Bool { got.r?.code == .covered && got.r?.message == covered.message && !got.pressed }
  let strange = Program(), menu = strange.add(kAXMenuRole)
  check("5 a button that something covers, from behind", [
    ("under a panel that says its name", isCovered(press { _, _, _, plate, _, _ in plate })), ("under a plain view, which answers as the window", isCovered(press { _, _, _, _, _, window in window })),
    ("its middle is free", press { _, button, _, _, _, _ in button }.pressed), ("a text in it", press { _, _, part, _, _, _ in part }.pressed), ("the group it lies in", press { _, _, _, _, group, _ in group }.pressed),
    ("no answer", press { _, _, _, _, _, _ in nil }.pressed), ("a program that says window to all", press({ _, _, _, _, _, window in window }, tellsApart: false).pressed), ("another window over it", press { _, _, _, _, _, _ in menu }.pressed),
    ("in front it is looked at before", press({ _, _, _, plate, _, _ in plate }, inFront: true).pressed), ("so is a page", press({ _, _, _, plate, _, _ in plate }, web: true).pressed)])
}

private func farCases() {
  /// Rows of a list, each read anew in about 3 ms as AppKit does it, and 11 of them in view.
  func list(_ titles: [String]) -> (mac: Program, el: AXUIElement, rows: [AXUIElement]) {
    let mac = Program(), rows = titles.map { t in mac.add(kAXRowRole, kids: [mac.add("AXCell", kids: [mac.add(kAXStaticTextRole, [kAXValueAttribute: t])])]) }
    let el = mac.add(kAXTableRole, [kAXRowsAttribute: rows, kAXVisibleRowsAttribute: Array(rows[0..<11]), kAXSelectedRowsAttribute: [AXUIElement]()], kids: rows, can: [kAXSelectedRowsAttribute])
    mac.onRead = { usleep(700) }
    return (mac, el, rows)
  }
  func picks(_ titles: [String], _ name: String) -> (r: Refused?, right: Bool, long: Double) {
    let l = list(titles)
    var got: (verdict: Verdict?, r: Refused?)?
    let long = seconds { got = l.mac.run(pick(name), on: l.el, seconds: 8) }
    return (got?.r, got?.verdict == reached && axElements(l.mac.has[l.el]?[kAXSelectedRowsAttribute] as AnyObject?) == [l.rows[titles.firstIndex(of: name)!]], long)
  }
  let names = (1...3_000).map { "Row \($0)" }, far = picks(names, "Row 2900"), back = picks(names.reversed(), "Row 100"), mixed = (0..<1_200).map { "Row \(($0 * 7) % 1_200)" }, loose = picks(mixed, mixed[1_100])
  var double = names; double[2_899] = "Row 2899"
  let two = picks(double, "Row 2899"), endless = picks((0..<4_000).map { "Row \(($0 * 7) % 4_000)" }, "Row 500") // the 3501st
  check("6 a row far down a long list", [("2900 of 3000 after \(far.long) s", far.right && far.long < 2), ("the other way round after \(back.long) s", back.right && back.long < 2), ("in no order, 1100 of 1200 after \(loose.long) s", loose.right && loose.long > 1.9), ("two of the name", two.r?.code == .ambiguous),
    ("in no order and too long: \(endless)", endless.r?.message == "The list is too long to be read in time." && endless.long > 6 && endless.long < 7)])

  /// SwiftUI answers success to "scroll to visible" and does nothing; its bar can be moved. `follows`: as WebKit, a moment later.
  func buttons(follows: Bool) -> (there: Bool, bar: Double) {
    let mac = Program(), all = (1...40).map { mac.add(kAXButtonRole, [kAXTitleAttribute: "Item \($0)"]) }, bar = mac.add(kAXScrollBarRole, [kAXValueAttribute: 0.0], can: [kAXValueAttribute])
    let area = mac.add(kAXScrollAreaRole, [kAXVerticalScrollBarAttribute: bar], kids: all + [bar]), window = mac.add(kAXWindowRole, kids: [area])
    func lay(_ y: Double) { for (i, el) in all.enumerated() { mac.frames[el] = CGRect(x: 0, y: y + Double(i) * 28, width: 80, height: 20) } }
    mac.frames[area] = CGRect(x: 0, y: 0, width: 300, height: 380); mac.frames[window] = CGRect(x: 0, y: 0, width: 400, height: 420)
    lay(0)
    let c = mac.calls
    try? bringIntoView(all[39], FarCalls(value: c.read, frame: c.frame, act: { _, _ in if follows { TrialClock.after(0.05) { lay(-740) } }; return .success }, set: { _, _, to in mac.show(bar, kAXValueAttribute, to); lay(-(to as! Double) * (39 * 28 + 20 - 380)); return .success })) {}
    return (liesInView(all[39], value: c.read, frame: c.frame) == true, mac.number(bar))
  }
  let swiftUI = buttons(follows: false), page = buttons(follows: true)
  check("7 the last of 40 in a list that only says it scrolled", [("comes into view by the bar", swiftUI.there && swiftUI.bar == 1), ("a page that does scroll: no bar is moved", page.there && page.bar == 0)])
}

// MARK: pages of WebKit

private func pageCases() {
  /// The first line of details takes nothing itself: its state is written on what is around it.
  let mac = Program(), line = mac.add(kAXDisclosureTriangleRole, [kAXExpandedAttribute: false, kAXTitleAttribute: "Options"]), around = mac.add(kAXGroupRole, [kAXSubroleAttribute: "AXDetails", kAXExpandedAttribute: false], kids: [line], can: [kAXExpandedAttribute])
  mac.onSet = { of, name, to in for el in [of, line] { mac.show(el, name, to) } }
  let opened = mac.run(click, on: line, web: true), isOpen = mac.has[line]?[kAXExpandedAttribute] as? Bool, closed = mac.run(click, on: line, web: true)
  mac.can[around] = []
  check("8 the first line of details in a page", [("opens: \(opened)", opened.verdict == reached && isOpen == true), ("closes: \(closed)", closed.verdict == reached && mac.has[line]?[kAXExpandedAttribute] as? Bool == false),
    ("one that takes nothing: refused", mac.run(click, on: line, web: true).r?.code == .notFound)])

  /// A date or time field: parts without a range that go up and down by one, and a Date of the whole that says today, or now, while a part is empty.
  func field(_ kinds: [DatePart], _ start: [Double], actions: Bool = true) -> (mac: Program, el: AXUIElement, now: () -> [Double]) {
    let mac = Program(), isTime = !kinds.contains(.year), ranges: [DatePart: (Double, Double)] = [.year: (1, 275_760), .month: (1, 12), .day: (1, 31), .hour: (0, 23), .hourOf12: (1, 12), .minute: (0, 59), .half: (0, 1)]
    let parts = zip(kinds, start).map { _, n in mac.add(kAXIncrementorRole, [kAXValueAttribute: n, kAXMinValueAttribute: -3.4e38, kAXMaxValueAttribute: 3.4e38], offers: actions ? [kAXIncrementAction, kAXDecrementAction] : []) }
    let el = mac.add("AXDateTimeArea", kids: [mac.add(kAXGroupRole, kids: parts)])
    func n(_ kind: DatePart) -> Int? { kinds.firstIndex(of: kind).map { Int(mac.number(parts[$0])) } }
    func tell() {
      var gregorian = Calendar(identifier: .gregorian); gregorian.timeZone = .current
      let empty = zip(kinds, parts).contains { mac.number($1) < ranges[$0]!.0 }
      let hour = n(.hour) ?? n(.hourOf12).map { $0 % 12 + (n(.half) == 1 ? 12 : 0) }
      let want = DateComponents(year: isTime ? 1970 : n(.year), month: isTime ? 1 : n(.month), day: isTime ? 1 : n(.day), hour: hour ?? 0, minute: n(.minute) ?? 0)
      let date = empty ? nil : gregorian.date(from: want).flatMap { gregorian.component(.day, from: $0) == want.day ? $0 : nil }
      mac.show(el, kAXValueAttribute, date ?? Date())
      for (kind, part) in zip(kinds, parts) { mac.show(part, kAXValueDescriptionAttribute, kind == .half ? ["AM", "PM"][Swift.max(0, n(.half)!)] : String(Int(mac.number(part)))) }
    }
    tell()
    mac.onAct = { of, name in
      guard let i = parts.firstIndex(of: of) else { return }
      let (min, max) = ranges[kinds[i]]!, old = mac.number(of), up = name == kAXIncrementAction
      let new = old < min ? kinds[i] == .year ? 2026 : up ? min : max : old + (up ? 1 : -1)
      mac.show(of, kAXValueAttribute, new > max ? min : new < min ? max : new)
      tell()
    }
    return (mac, el, { parts.map(mac.number) })
  }
  func sets(_ kinds: [DatePart], _ start: [Double], _ to: String, _ want: [Double]) -> (String, Bool) {
    let f = field(kinds, start), got = f.mac.run(set(to), on: f.el, web: true)
    return ("\(kinds) from \(start) to \(to): \(f.now()), \(got)", got.verdict == reached && f.now() == want)
  }
  let day: [DatePart] = [.day, .month, .year], us: [DatePart] = [.month, .day, .year]
  let deaf = field(day, [2, 1, 2026]); deaf.mac.onAct = { _, _ in }
  let far = field(day, [2, 1, 2026], actions: false), ignored = deaf.mac.run(set("2026-12-31"), on: deaf.el, web: true), refused = far.mac.run(set("2026-12-31"), on: far.el, web: true), same = field(day, [31, 12, 2026])
  check("8 a date and a time in a page, from behind", [
    sets(day, [2, 1, 2026], "2026-12-31", [31, 12, 2026]), sets(us, [1, 2, 2026], "2026-12-31", [12, 31, 2026]), sets(day, [31, 1, 2026], "2025-02-28", [28, 2, 2025]), sets(us, [5, 5, 2024], "2026-12-31", [12, 31, 2026]), sets(day, [5, 5, 2024], "2026-12-31", [31, 12, 2026]),
    sets([.hour, .minute], [9, 5], "14:30", [14, 30]), sets([.hourOf12, .minute, .half], [9, 5, 0], "14:30", [2, 30, 1]), sets([.hourOf12, .minute, .half], [2, 30, 1], "00:05", [12, 5, 0]),
    sets(day, [0, 0, 0], "2026-12-31", [31, 12, 2026]), sets(us, [0, 0, 0], "2026-12-31", [12, 31, 2026]), sets([.hourOf12, .minute, .half], [0, 0, -1], "14:30", [2, 30, 1]), sets(us + [.hourOf12, .minute, .half], [3, 4, 2026, 5, 6, 1], "2026-12-31 14:30", [12, 31, 2026, 2, 30, 1]),
    ("right already: nothing goes out", same.mac.run(set("2026-12-31"), on: same.el, web: true).verdict == reached && same.mac.quiet), ("one that does nothing: \(ignored)", ignored.verdict == .other),
    ("one that offers no steps: it says how", refused.r?.message.contains("Leave out --behind.") == true && far.mac.quiet)])
}

// MARK: still, and the search of a step

private func calmCases() {
  /// 1000 squares, 40 in a row; `off`: how far these are from all the others.
  func look(_ off: [Int: UInt8] = [:]) -> Calm {
    var t = Tiles(width: 160, height: 100, parts: Array(repeating: Tiles.Part(repeating: 100), count: 1000))
    for (i, by) in off { t.parts[i][5] = 100 + by }
    return Calm(windowId: 1, title: "a", focus: nil, picture: t)
  }
  func box(_ wide: Int, _ high: Int, by: UInt8 = 150) -> [Int: UInt8] { Dictionary(uniqueKeysWithValues: (0..<high).flatMap { y in (0..<wide).map { (203 + y * 40 + $0, by) } }) }
  func weak(_ n: Int, by: UInt8 = 15) -> [Int: UInt8] { Dictionary(uniqueKeysWithValues: (0..<n).map { ($0 * 37 % 1000, by) }) }
  func rounds(_ all: [Calm]) -> Int { var n = 0; try? settled(ms: 1_000, { _ in n += 1; return all[min(n, all.count) - 1] }, check: {}); return n }
  check("1 flicker, a fade, a line of text and a caret", [
    ("14 weak squares: calm at the second look", rounds([look(), look(weak(14))]) == 2), ("20 weak, 2 %", look() == look(weak(20))), ("21 weak", look() != look(weak(21))), ("one off by 16", look() == look([7: 16])),
    ("47 off by 55", look() != look(weak(47, by: 55))), ("a fade waits for its end", rounds([look(), look(weak(47, by: 55)), look(weak(47, by: 110)), look(weak(47, by: 110))]) == 4),
    ("a line of text", look() != look(box(20, 1))), ("a caret", look() == look(box(1, 5))), ("2 x 8", look() == look(box(2, 8))), ("3 wide", look() != look(box(3, 1))), ("9 high", look() != look(box(1, 9))),
    ("a caret and another letter far off", look() != look(box(1, 5).merging([990: 90]) { $1 })), ("a caret and much flicker", look() != look(box(1, 5).merging(weak(30)) { a, _ in a })),
  ])
  func same(_ off: [Int: UInt8]) -> Bool { looksCalm(look().picture!, look(off).picture!, caret: false) }
  check("12 two looks at a window are the same only without a letter or a caret more", [
    ("nothing", same([:])), ("20 weak, 2 %", same(weak(20))), ("21 weak", !same(weak(21))), ("one off by 16", same([7: 16])), ("one off by 17", !same([7: 17])), ("a caret", !same(box(1, 5))), ("a letter", !same(box(2, 3))),
  ])
}

/// Sees what it is told, one round after the other, the last one for good.
private final class Told: Sight {
  let rounds: [Round]
  var n = 0, reread = 0, brought = 0
  init(_ rounds: [Round]) { self.rounds = rounds }
  func round(_ named: [Named], whole: Bool, check: () throws -> Void) throws -> Round {
    if whole { return Self.round(n: [Self.button("Far")]) }
    n += 1; return rounds[min(n, rounds.count) - 1]
  }
  func reaches(_ s: Seen, _ place: Whereabouts, for use: Use?) -> Bool { true }
  func same(_ s: Seen, _ place: Whereabouts) -> Bool { reread += 1; return true }
  func bring(_ s: Seen) { brought += 1 }
  static func button(_ name: String) -> Seen { Seen(el: AXUIElementCreateApplication(9_000_001), role: kAXButtonRole, subrole: "", name: name, frame: .zero, secure: false, enabled: true, on: nil, inside: nil, first: false) }
  static func round(_ title: String = "Example Domain", window: CGWindowID = 7, n seen: [Seen] = []) -> Round {
    Round(place: Whereabouts(pid: 9_000_001, windowId: window, frame: .zero, bundleId: "", title: title), seen: seen, complete: true)
  }
}

private func stepCases() {
  func go(_ wish: Json, _ sight: Told, stands: Stands? = nil) -> (hit: Seen?, r: Refused?) {
    do { return (try search(Wish((["wait": 200, "scroll": false] as Json).merging(wish) { $1 }), sight, stands: stands) {}?.hits.first, nil) }
    catch let e as Refused { return (nil, e) } catch { return (nil, nil) }
  }
  let named: Json = ["named": ["name": "Far"]], there = Told.round(n: [Told.button("Far")])
  var looks = 0
  let once = Told([there]), one = go(named, once) { _ in looks += 1; return true }
  let moved = Told([there]), second = go(named, moved) { _ in looks += 1; return looks == 3 }
  let moving = go(named, Told([there])) { _ in false }, plain = Told([there]), twice = go(named, plain)
  check("5 the look at the step is the second reading", [("one round, no reading anew", one.hit != nil && once.n == 1 && once.reread == 0), ("it moved: searched again", second.hit != nil && moved.n == 2),
    ("it moves to the end: changed", moving.r?.code == .changed), ("without a step: read twice", twice.hit != nil && plain.reread == 1)])

  func scroll(_ title: String, _ id: Int, _ sight: Told) -> Refused? { go(["named": ["name": "Far"], "scroll": true, "wait": 0, "scrollIn": ["windowId": id, "title": title] as Json], sight).r }
  let same = Told([Told.round()]), retitled = Told([Told.round()]), other = Told([Told.round()])
  _ = scroll("Example Domain", 7, same)
  let no = [scroll("Example", 7, retitled), scroll("Example Domain", 8, other)]
  check("4 it scrolls only in the window that was judged", [("that one", same.brought == 1), ("another title, another window", no.allSatisfy { $0?.scrollsElsewhere == true } && retitled.brought + other.brought == 0)])

  func wait(_ name: String, _ more: Json = [:], _ rounds: [Round] = [Told.round()]) -> (hit: Seen?, r: Refused?, n: Int) {
    let sight = Told(rounds), got = go((["named": ["name": name] as Json, "any": true] as Json).merging(more) { $1 }, sight)
    return (got.hit, got.r, sight.n)
  }
  let whole = wait("Example Domain"), start = wait("example"), flash = wait("Example Domain", [:], [Told.round(), Told.round("Loading")]), hop = wait("Example Domain", [:], [Told.round(), Told.round(window: 8), Told.round("x")])
  let both = wait("Example Domain", [:], [Told.round(n: [Told.button("Example Domain")])]), gone = wait("Example Domain", ["any": false, "gone": true])
  check("11 the title ends a wait", [("seen twice", whole.hit?.role == kAXWindowRole && whole.hit?.name == "Example Domain" && whole.n == 2), ("its beginning", start.hit?.role == kAXWindowRole), ("a part of a word", wait("Exam").hit == nil),
    ("only once", flash.r?.code == .notFound), ("in two windows", hop.r?.code == .notFound), ("an element comes first", both.hit?.role == kAXButtonRole), ("a kind", wait("Example Domain", ["named": ["name": "Example Domain", "kind": "button"] as Json]).hit == nil),
    ("never for a press", go(["named": ["name": "Example Domain"]], Told([Told.round()])).r?.code == .notFound), ("gone looks at no title", gone.hit == nil && gone.r == nil)])
}

func standsTest() -> Never {
  TrialClock.start()
  momentCases(); windowCases(); listCases(); coveredCases(); farCases(); pageCases(); calmCases(); stepCases()
  exit(failed ? 1 : 0)
}
