// What a step reaches in a window, on a made-up screen: open menus, the menu bar, parts of a control and what lies over it. The real eyes look
// at it, and nothing here reads or touches a real one.
import AppKit

private typealias M = MadeUpZones
private typealias Node = MadeUpZones.Node

func reachTest() -> Never {
  var out: [String: Bool] = [:]
  world.whole = WholeTree(calls: WholeTreeCalls(started: { _ in nil }, chromeLike: { _ in false }, isOn: { _, _ in false }, set: { _, _, _ in .success }))
  world.secureInput = { false }
  let mac = MadeUpZones(), eyes = Eyes(DeskCamera()), app = mac.app(M.letter)
  var hits: [CGPoint] = [], lists = 0
  let screen = mac.screen
  madeUp = screen; world.places = mac.calls
  madeUp!.hit = { hits.append($0); return screen.hit($0) }
  madeUp!.windows = { lists += 1; return screen.windows() }
  let page = mac.add(kAXWindowRole, "Letter", CGRect(x: 100, y: 100, width: 700, height: 500), in: app)
  app.more = [kAXFocusedWindowAttribute: page.el, kAXWindowsAttribute: [page.el] as CFArray]
  mac.windows = [mac.window(10, M.letter, "Letter", page.frame!)]

  func find(_ name: String, _ more: Json = [:], use: String? = nil, wait: Int = 0, gone: Bool = false, any: Bool = false) throws -> Json {
    var v: Json = ["named": (["name": name] as Json).merging(more) { $1 }, "wait": wait, "scroll": false, "gone": gone, "any": any]
    if let use { v["for"] = use }
    return try eyes.find(Wish(v)) {}
  }
  func nodes(_ v: Json?) -> [Json] { ((v?["snap"] as? Json)?["nodes"] ?? v?["nodes"]) as? [Json] ?? [] }
  func act(_ verb: String, _ found: Json, _ more: Json = [:]) throws -> Act {
    try Act((["verb": verb, "snap": (found["snap"] as? Json)?["id"] as? String ?? "", "at": ["ref": 0]] as Json).merging(more) { $1 })
  }
  /// As a list does it: find, look, and the quick look right before the press. Where it would press.
  func aim(_ verb: String, _ name: String, _ more: Json = [:], use: String? = nil) throws -> (at: CGPoint, el: AXUIElement) {
    let one = try act(verb, find(name, use: use), more), look = try eyes.look(one)
    try eyes.still(one, dragging: false)
    guard let at = look.at, let el = eyes.target else { throw Refused(.helper, "No place.") }
    return (at, el)
  }
  /// A menu with a window of its own, in front of all others. It says what it hangs in, but nothing says that it is there.
  func menu(_ id: Int, _ pid: pid_t, _ frame: CGRect, _ items: [String]) -> Node {
    let of = mac.app(pid), menu = mac.add(kAXMenuRole, "", frame, in: of), high = frame.height / CGFloat(items.count)
    of.kids.removeAll { $0 === menu }
    for (i, name) in items.enumerated() { _ = mac.add(kAXMenuItemRole, name, CGRect(x: frame.minX, y: frame.minY + high * CGFloat(i), width: frame.width, height: high), in: menu) }
    mac.windows.insert(mac.window(id, pid, "", frame, layer: Int(CGWindowLevelForKey(.popUpMenuWindow))), at: 0)
    return menu
  }
  func close(_ menus: Node...) { for m in menus { m.frame = nil; m.kids.forEach { $0.frame = nil } }; mac.windows.removeAll { $0.layer != 0 } }

  // Open menus.
  let copy = mac.add(kAXButtonRole, "Copy", CGRect(x: 120, y: 120, width: 80, height: 30), in: page)
  hits = []; lists = 0
  _ = try? find("Copy")
  let quiet = (hits.count, lists)
  let context = menu(20, M.letter, CGRect(x: 300, y: 300, width: 160, height: 90), ["Cut", "Copy", "Share"])
  out["4 an item of a menu that hangs nowhere is found by name, before a button of the same name"] = (try? aim("click", "Copy"))?.el == context.kids[1].el && (try? aim("click", "Cut"))?.el == context.kids[0].el
  out["4 a look lists the menu too"] = nodes(try? eyes.see(image: false)).compactMap { $0["name"] as? String }.filter { ["Cut", "Copy", "Share"].contains($0) } == ["Cut", "Copy", "Share", "Copy"]
  // A submenu over the middle of the first one.
  let more = menu(21, M.letter, CGRect(x: 340, y: 335, width: 120, height: 40), ["Mail", "Copy"])
  context.kids[2].kids = [more]; context.kids[2].more[kAXSelectedAttribute] = true as CFBoolean
  mac.above = more.kids[0]
  out["4 of two open menus the front one goes first, and the one behind it is still read"] = nodes(try? find("Copy")).count == 1 && (try? aim("click", "Copy"))?.el == more.kids[1].el && nodes(try? find("Cut")).count == 1
  mac.above = nil
  close(more, context)
  out["4 without a menu the button is meant again"] = (try? aim("click", "Copy"))?.el == copy.el
  let foreign = menu(22, M.other, CGRect(x: 900, y: 300, width: 100, height: 60), ["Delete all"])
  hits = []
  let strange = refusal { _ = try find("Delete all") }, listed = try? eyes.see(image: false)
  out["5 a menu of another program is never looked into"] = strange?.code == .notFound && !hits.contains(where: foreign.frame!.contains) && !nodes(listed).contains { $0["name"] as? String == "Delete all" }
  close(foreign)
  hits = []; lists = 0
  _ = try? find("Copy")
  out["4 without an open menu a round asks no more than before"] = hits.count == quiet.0 && lists == quiet.1 && hits.allSatisfy(copy.frame!.contains)

  // `settle` waits for a menu that was just chosen from, and only once.
  /// How long the `settle` after this step takes, and what is listed at its end. `gone`: after so many seconds the menu is no longer there.
  func rest(after step: () throws -> Void, _ menus: [Node], gone: Double? = nil, ms: Int = 600) -> (s: Double, sees: [String])? {
    guard (try? step()) != nil else { return nil }
    let from = nowNs(), look = eyes.calm()
    func s() -> Double { Double(nowNs() - from) / 1e9 }
    try? settled(ms: ms, look, check: { if let gone, s() >= gone, mac.windows.count > 1 { menus.forEach { m in close(m) } } })
    let took = s()
    return (took, nodes(try? eyes.see(image: false)).compactMap { $0["name"] as? String })
  }
  func opened() -> Node { menu(24, M.letter, CGRect(x: 300, y: 300, width: 160, height: 90), ["Red", "Green", "More"]) }
  func press(_ keys: String) throws { let act = try Act(["verb": "key", "keys": keys, "snap": eyes.see(image: false)["id"] as? String ?? ""] as Json); _ = try eyes.look(act); try eyes.still(act, dragging: false) }
  var colours = opened()
  let quick = { (s: Double?) in s.map { $0 < 0.25 } == true }, chosen = rest(after: { _ = try aim("click", "Green") }, [colours], gone: 0.3)
  out["13 a chosen item: calm only once its menu is gone, and the look lists none of it, not \(chosen as Any)"] = chosen.map { $0.s >= 0.3 && $0.s < 0.6 && !$0.sees.contains("Green") && $0.sees.contains("Copy") } == true
  colours = opened()
  let stays = rest(after: { _ = try aim("click", "Green") }, []), next = rest(after: {}, [])
  out["13 a menu that stays is waited for until the end of the wait, and only once, not \(stays as Any) \(next as Any)"] = stays.map { $0.s >= 0.6 } == true && quick(next?.s)
  colours.kids[2].kids = [mac.add(kAXMenuRole, "", CGRect(x: 460, y: 360, width: 100, height: 40), in: colours.kids[2])]
  out["13 an item with a submenu keeps its menu open: no wait"] = quick(rest(after: { _ = try aim("click", "More") }, [])?.s)
  for keys in ["enter", "esc", "space"] { out["13 \(keys) closes a menu too"] = rest(after: { try press(keys) }, []).map { $0.s >= 0.6 } == true }
  out["13 another key does not"] = quick(rest(after: { try press("down") }, [])?.s)
  _ = try? aim("click", "Green"); eyes.forget()
  out["13 after a stop nothing is waited for"] = quick(rest(after: {}, [])?.s)
  _ = try? aim("click", "Green")
  out["13 the next step drops what the last one left"] = quick(rest(after: { _ = try aim("click", "More") }, [])?.s)
  eyes.pin = Pin(pid: M.letter, windowId: 10)
  let back = rest(after: { _ = try aim("click", "Green") }, [colours], gone: 0.3)
  out["13 from behind it is the same, not \(back as Any)"] = back.map { $0.s >= 0.3 && $0.s < 0.6 } == true
  eyes.pin = nil; close(colours)
  out["13 without an open menu it is as fast as ever"] = quick(rest(after: { _ = try aim("click", "Copy") }, [])?.s)

  // Whether a look shows what the last one showed.
  /// A picture of the window, `marks` drawn into it in a grey that is off by so much.
  func drawn(_ marks: [(CGRect, by: CGFloat)] = []) -> Shot {
    let c = CGContext(data: nil, width: 700, height: 500, bitsPerComponent: 8, bytesPerRow: 0, space: CGColorSpace(name: CGColorSpace.sRGB)!, bitmapInfo: CGImageAlphaInfo.premultipliedFirst.rawValue)!
    for (frame, by) in [(CGRect(x: 0, y: 0, width: 700, height: 500), 0)] + marks { let g = (128 + by) / 255; c.setFillColor(CGColor(srgbRed: g, green: g, blue: g, alpha: 1)); c.fill([frame]) }
    return (c.makeImage()!, Scene(10, frame: page.frame!, display: mac.whole, all: mac.windows))
  }
  /// Two looks, the second with `then`. `since`: what it is asked to be compared with, else the first.
  func same(_ then: () -> Shot?, since: String?? = nil, between: () -> Void = {}) -> Bool? {
    picturedAs = drawn()
    let first = (try? eyes.see(image: false))?["id"] as? String
    between(); picturedAs = then()
    return (try? eyes.see(image: false, since: since ?? first)).map { $0["same"] as? Bool == true }
  }
  out["12 nothing changed: the same"] = same { drawn() } == true
  out["12 a letter more, a caret: not the same"] = same { drawn([(CGRect(x: 40, y: 40, width: 7, height: 10), 90)]) } == false && same { drawn([(CGRect(x: 40, y: 40, width: 1, height: 16), 90)]) } == false
  out["12 a weak tint over less than 2 % is the same, over more it is not"] = same { drawn([(CGRect(x: 0, y: 0, width: 80, height: 80), 12)]) } == true && same { drawn([(CGRect(x: 0, y: 0, width: 200, height: 100), 12)]) } == false
  out["12 no look named, an unknown one, or another look in between: not said"] = same({ drawn() }, since: .some(nil)) == false && same({ drawn() }, since: "s-unknown") == false && same({ drawn() }, between: { _ = try? eyes.see(image: false) }) == false
  out["12 a look without a picture, or after a stop: not said"] = same { nil } == false && same({ drawn() }, between: { eyes.forget() }) == false
  let stood = page.frame!
  out["12 the window moved: not the same"] = same({ drawn() }, between: { page.frame = stood.offsetBy(dx: 20, dy: 0); mac.windows = [mac.window(10, M.letter, "Letter", page.frame!)] }) == false
  page.frame = stood; mac.windows = [mac.window(10, M.letter, "Letter", stood)]
  out["12 a menu opened over it: not the same"] = same({ drawn() }, between: { colours = opened() }) == false
  out["12 and closed again: not the same"] = same({ drawn() }, between: { close(colours) }) == false
  // The keyboard alone moved: behind other windows no picture shows that.
  let fields = ["First", "Second"].enumerated().map { i, name in mac.add(kAXTextFieldRole, name, CGRect(x: 450, y: 120 + i * 40, width: 200, height: 24), in: page) }
  var keyed: AXUIElement?
  madeUp!.value = { el, name in name == kAXFocusedUIElementAttribute && (CFEqual(el, AXUIElementCreateSystemWide()) || CFEqual(el, app.el)) ? keyed : screen.value(el, name) }
  for (how, pin) in [("in front", nil), ("from behind", Pin(pid: M.letter, windowId: 10))] {
    eyes.pin = pin
    func moved(_ a: Node?, _ b: Node?) -> Bool? { keyed = a?.el; return same({ drawn() }, between: { keyed = b?.el }) }
    out["12 the keyboard where it was, or nowhere: the same, \(how)"] = moved(fields[0], fields[0]) == true && moved(nil, nil) == true
    out["12 the keyboard in another field, in one at last, or in none any more: not the same, \(how)"] = [moved(fields[0], fields[1]), moved(nil, fields[0]), moved(fields[0], nil)].allSatisfy { $0 == false }
  }
  eyes.pin = nil; madeUp!.value = screen.value; fields.forEach { $0.frame = nil }
  picturedAs = nil

  // The menu bar of the program: its entries count when the window has nothing of that name.
  let bar = mac.add(kAXMenuBarRole, "", CGRect(x: 0, y: 0, width: 600, height: 24), in: app)
  app.kids.removeAll { $0 === bar }
  app.more[kAXMenuBarAttribute] = bar.el
  let tools = mac.add(kAXMenuBarItemRole, "Tools", CGRect(x: 200, y: 0, width: 60, height: 24), in: bar)
  _ = mac.add(kAXMenuItemRole, "Compare", CGRect(x: 200, y: 0, width: 0, height: 0), in: mac.add(kAXMenuRole, "", .zero, in: tools))
  let entry = try? aim("click", "Tools", use: "press")
  out["6 nothing else has the name: the entry of the menu bar"] = entry?.el == tools.el && entry?.at == CGPoint(x: 230, y: 12)
  out["6 an item of a closed menu is not found"] = refusal { _ = try find("Compare", use: "press") }?.code == .notFound
  out["6 neither a field nor a wait means the menu bar"] = [refusal { _ = try find("Tools", use: "fill") }, refusal { _ = try find("Tools", any: true) }].allSatisfy { $0?.code == .notFound }
  out["6 waited for until it is gone, the menu bar does not count"] = (try? find("Tools", wait: 300, gone: true))?.isEmpty == true
  eyes.pin = Pin(pid: M.letter, windowId: 10)
  out["6 from behind it is refused in the words for the window in front"] = refusal { _ = try find("Tools", use: "press") }?.message == frontOnly.message && refusal { _ = try find("Compare", use: "press") }?.code == .notFound
  eyes.pin = nil
  let button = mac.add(kAXButtonRole, "Tools", CGRect(x: 220, y: 120, width: 80, height: 30), in: page)
  out["6 a button of that name in the window is the one meant"] = (try? aim("click", "Tools", use: "press"))?.el == button.el
  mac.above = mac.add(kAXGroupRole, "", button.frame!, in: page)
  out["6 a covered button is not the menu bar"] = refusal { _ = try find("Tools", use: "press") }?.code == .covered
  mac.above!.frame = nil; mac.above = nil

  // What lies over a target.
  let box = mac.add(kAXGroupRole, "", CGRect(x: 120, y: 200, width: 300, height: 100), in: page), save = mac.add(kAXButtonRole, "Save", CGRect(x: 140, y: 220, width: 100, height: 40), in: box)
  let panel = mac.add(kAXGroupRole, "", CGRect(x: 130, y: 210, width: 120, height: 60), in: page)
  mac.above = panel
  for (how, pin) in [("in front", nil), ("from behind", Pin(pid: M.letter, windowId: 10))] {
    eyes.pin = pin
    let seen = try? eyes.see(image: false), press = try? Act(["verb": "click", "snap": seen?["id"] as? String ?? "", "at": ["ref": nodes(seen).firstIndex { $0["name"] as? String == "Save" } ?? 0]] as Json)
    out["7 a button wholly under a panel is covered, \(how)"] = refusal { _ = try find("Save", use: "press") }?.code == .covered && press.flatMap { act in refusal { _ = try eyes.look(act) }?.code } == .covered
    panel.frame = CGRect(x: 130, y: 210, width: 70, height: 60)
    let free = try? aim("click", "Save", use: "press")
    out["7 half under it, it is pressed at the free part, \(how)"] = free?.el == save.el && free.map { !panel.frame!.contains($0.at) && save.frame!.contains($0.at) } == true
    panel.frame = CGRect(x: 130, y: 210, width: 120, height: 60)
  }
  eyes.pin = nil; mac.above = nil; panel.frame = nil
  // A window over it, of the program itself or of another one, over what is meant by name, by number and by pixel.
  let sheet = mac.add(kAXSheetRole, "", CGRect(x: 130, y: 210, width: 120, height: 60), in: page), alien = mac.add(kAXWindowRole, "Secret question", CGRect(x: 130, y: 210, width: 120, height: 60), in: mac.app(M.other))
  let c = CGContext(data: nil, width: 700, height: 500, bitsPerComponent: 8, bytesPerRow: 0, space: CGColorSpace(name: CGColorSpace.sRGB)!, bitmapInfo: CGImageAlphaInfo.premultipliedFirst.rawValue)!
  picturedAs = (c.makeImage()!, Scene(10, frame: page.frame!, display: mac.whole, all: mac.windows))
  /// By name, by number, by pixel. Nil: it would be pressed.
  func refused() -> [Refused?] {
    // The look came before the window that lies there now.
    let top = mac.above, drawn = mac.windows
    mac.above = nil; mac.windows.removeAll { $0.id != 10 }
    let seen = try? eyes.see(image: false), snap = seen?["id"] as? String ?? "", ref = nodes(seen).firstIndex { $0["name"] as? String == "Save" } ?? 0
    mac.above = top; mac.windows = drawn
    func look(_ at: Json) -> Refused? { refusal { _ = try eyes.look(Act(["verb": "click", "snap": snap, "at": at] as Json)) } }
    return [refusal { _ = try find("Save", use: "press") }, look(["ref": ref]), look(["px": [90, 140]])]
  }
  let own = refused()
  mac.above = sheet
  let bySheet = refused()
  mac.above = alien; mac.windows.insert(mac.window(23, M.other, "Secret question", alien.frame!, layer: 3), at: 0)
  let byOther = refused()
  mac.above = nil // it lets clicks through
  let clear = refused()
  out["11 with nothing over it, it is pressed by name, by number and by pixel, not \(own.map { $0?.message })"] = own.allSatisfy { $0 == nil }
  out["11 under a window of another program that is said, with what to do, by every road, not \(byOther.map { $0?.message })"] = byOther.allSatisfy { $0?.code == .covered && $0?.message == underOther.message }
  out["11 whose window it is, is not said"] = byOther.allSatisfy { e in !["Other", "Secret"].contains { "\(e?.message ?? $0) \(e?.near ?? [])".contains($0) } }
  out["11 a sheet of its own keeps its words, not \(bySheet.map { $0?.message })"] = bySheet.prefix(2).allSatisfy { $0?.message == covered.message } && bySheet[2] == nil
  out["11 a window that lets clicks through covers nothing"] = clear.allSatisfy { $0 == nil }
  mac.above = alien
  eyes.pin = Pin(pid: M.letter, windowId: 10)
  let behind = refusal { _ = try find("Save", use: "press") }
  out["11 from behind nothing is said of another program"] = behind?.message != underOther.message
  eyes.pin = nil; mac.above = nil; mac.windows.removeAll { $0.id == 23 }; picturedAs = nil; sheet.frame = nil; alien.frame = nil
  // The program names only the group for all in it.
  mac.above = box
  let grouped = try? act("click", find("Save", use: "press")), look = grouped.flatMap { try? eyes.look($0) }
  out["8 a button for which only its group answers is pressed in its middle"] = look?.at == CGPoint(x: 190, y: 240) && eyes.target == save.el && grouped.map { act in (try? eyes.still(act, dragging: false)) != nil } == true
  mac.above = nil
  // Something else at the middle and the corners, the group between them.
  let holes = pressPoint(CGRect(x: 0, y: 0, width: 100, height: 40), role: kAXButtonRole) { p in p.y == 20 && p.x != 50 ? .around : .other }
  let words = pressPoint(CGRect(x: 0, y: 0, width: 100, height: 40), role: "AXLink") { p in p == CGPoint(x: 92, y: 10) ? .itself : .other }
  out["7 a group that shows through does not uncover it, the element itself does"] = holes == nil && words == CGPoint(x: 92, y: 10)

  // A plain view over a button has no name of its own, so the program names the window there; beside it, it can tell a text.
  let card = mac.add(kAXGroupRole, "", CGRect(x: 450, y: 400, width: 300, height: 150), in: page), under = mac.add(kAXButtonRole, "Send", CGRect(x: 470, y: 420, width: 100, height: 40), in: card)
  let words2 = mac.add(kAXStaticTextRole, "Panel on top", CGRect(x: 470, y: 500, width: 100, height: 20), in: card)
  func plate(_ frame: CGRect) { mac.above = Node(kAXWindowRole, "", frame, pid: M.letter, el: page.el) }
  /// Nil: refused. As a list does it, and as a click on what an earlier look showed.
  func send() -> [CGPoint?] {
    let seen = try? eyes.see(image: false), press = try? Act(["verb": "click", "snap": seen?["id"] as? String ?? "", "at": ["ref": nodes(seen).firstIndex { $0["name"] as? String == "Send" } ?? 0]] as Json)
    return [(try? aim("click", "Send", use: "press"))?.at, press.flatMap { try? eyes.look($0) }?.at]
  }
  let its = CGPoint(x: 520, y: 440)
  plate(CGRect(x: 460, y: 410, width: 120, height: 60))
  let hiddenBy = refusal { _ = try find("Send", use: "press") }?.code
  out["7 a button wholly under a plain view, which answers as the window, is covered, not \(send())"] = hiddenBy == .covered && send() == [nil, nil]
  plate(CGRect(x: 460, y: 410, width: 40, height: 60))
  out["7 half under it with its middle free, it is pressed there, not \(send())"] = send() == [its, its]
  plate(CGRect(x: 510, y: 410, width: 20, height: 60))
  out["7 with only its middle under it, it is pressed beside that"] = send().allSatisfy { p in p.map { under.frame!.contains($0) && !mac.above!.frame!.contains($0) } == true }
  plate(page.frame!)
  out["7 a program that names the window for everything says nothing, not \(send())"] = send() == [its, its]
  mac.above = nil // what lets clicks through is not named at all
  out["7 under what lets clicks through it is pressed as ever, not \(send())"] = send() == [its, its]
  let icon = mac.add(kAXImageRole, "", CGRect(x: 500, y: 425, width: 40, height: 30), in: under)
  out["7 its own picture does not cover it, not \(send())"] = send() == [its, its]
  for n in [icon, under, words2, card] { n.frame = nil }

  // Only the triangle of a disclosure takes a press.
  let details = mac.add(kAXDisclosureTriangleRole, "Details", CGRect(x: 120, y: 320, width: 300, height: 20), in: page), wide = try? aim("click", "Details", use: "press")
  out["9 a wide triangle is pressed at its left end, half its height in"] = wide?.el == details.el && wide?.at == CGPoint(x: 130, y: 330)
  let small = pressPoint(CGRect(x: 0, y: 0, width: 8, height: 20), role: kAXDisclosureTriangleRole) { _ in .itself }
  out["9 a narrow one in its middle"] = small == CGPoint(x: 4, y: 10)
  // Where in a wide one the triangle is drawn, nobody says: so its press goes through Accessibility, if it takes one.
  let square = mac.add(kAXDisclosureTriangleRole, "Square", CGRect(x: 120, y: 400, width: 15, height: 15), in: page), web = mac.add("AXWebArea", "", CGRect(x: 120, y: 430, width: 300, height: 100), in: page)
  let summary = mac.add(kAXDisclosureTriangleRole, "Summary", CGRect(x: 120, y: 440, width: 300, height: 20), in: web)
  func hides(_ name: String, _ more: Json = [:], takes: Bool = true) -> Bool? {
    madeUp!.actions = { el in takes && [details, square, summary, copy].contains { CFEqual($0.el, el) } ? [kAXPressAction] : [] }
    return (try? act("click", find(name, use: "press"), more)).map(eyes.hidesTriangle)
  }
  out["9 a wide triangle that takes a press gets it without the pointer"] = hides("Details") == true
  out["9 one that takes none is left to the pointer"] = hides("Details", takes: false) == false
  out["9 so are a square one, a line of a page, a button and any other click"] = [hides("Square"), hides("Summary"), hides("Copy"), hides("Details", ["button": "right"]), hides("Details", ["count": 2])].allSatisfy { $0 == false }
  for n in [square, web, summary] { n.frame = nil }

  // A stepper under its own two arrows.
  let count = mac.add(kAXIncrementorRole, "Count", CGRect(x: 120, y: 360, width: 20, height: 24), in: page)
  for y in [360, 372] { _ = mac.add(kAXButtonRole, "", CGRect(x: 120, y: y, width: 20, height: 12), in: count) }
  let stepper = try? aim("set", "Count", ["value": "7"], use: "set")
  out["1 a stepper under its own two arrows can be set"] = stepper?.el == count.el
  out["1 a click there is refused as before"] = refusal { _ = try find("Count", use: "press") }?.code == .covered

  // A Tab three times in front: the real eyes look before each press, and each press puts the keyboard into the next field.
  var places = (0..<4).map { mac.add(kAXTextFieldRole, "Field \($0)", CGRect(x: 450, y: 120 + $0 * 40, width: 200, height: 24), in: page) }
  var at = 0
  madeUp!.value = { el, name in CFEqual(el, AXUIElementCreateSystemWide()) && name == kAXFocusedUIElementAttribute ? places[at].el : screen.value(el, name) }
  /// `into`: which field had the keyboard at each press.
  func tabs() -> (code: Reason?, into: [Int], typed: Int) {
    let folder = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString), brake = Brake()
    try! FileManager.default.createDirectory(at: folder, withIntermediateDirectories: true); defer { try? FileManager.default.removeItem(at: folder) }
    var into: [Int] = []
    at = 0
    let hands = Hands(brake: brake, held: Held(folder: folder), renew: { false }) { e in
      brake.handle(e.type, e)
      if e.type == .keyDown { into.append(at); at += 1 }
    }
    let r = refusal {
      let act = try Act(["verb": "key", "keys": "tab", "times": 3, "snap": eyes.see(image: false)["id"] as? String ?? ""] as Json)
      _ = try eyes.look(act)
      try hands.perform(act, at: nil, to: nil, run: brake.run(ms: 5_000), again: {}, still: { try eyes.still(act, dragging: $0) })
    }
    return (r?.code, into, hands.typed)
  }
  let through = tabs()
  out["10 a Tab three times goes on over three fields, not \(through)"] = through == (nil, [0, 1, 2], 3)
  places[2].more[kAXSubroleAttribute] = kAXSecureTextFieldSubrole as CFString
  let stops = tabs()
  out["10 no Tab goes to a password field, and the two before it are counted, not \(stops)"] = stops == (.secure, [0, 1], 2)
  places[2] = mac.add(kAXTextFieldRole, "Search", CGRect(x: 850, y: 120, width: 80, height: 24), in: mac.add(kAXWindowRole, "Other", CGRect(x: 840, y: 100, width: 100, height: 80), in: app))
  let leaves = tabs()
  out["10 no Tab goes to a field of another window, not \(leaves)"] = leaves == (.changed, [0, 1], 2)

  print(String(decoding: try! JSONSerialization.data(withJSONObject: out, options: .sortedKeys), as: UTF8.self))
  exit(0)
}
