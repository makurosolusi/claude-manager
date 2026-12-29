// What a step reaches in a window, on a made-up screen: open menus, the menu bar, parts of a control and what lies over it. The real eyes look
// at it, and nothing here reads or touches a real one.
import AppKit

private typealias M = MadeUpZones
private typealias Node = MadeUpZones.Node

func reachTest() -> Never {
  var out: [String: Bool] = [:]
  world.whole = WholeTree(calls: WholeTreeCalls(started: { _ in nil }, chromeLike: { _ in false }, isOn: { _, _ in false }, set: { _, _, _ in .success }))
  world.secureInput = { false }
  let mac = MadeUpZones(), eyes = Eyes(Camera()), app = mac.app(M.letter)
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

  print(String(decoding: try! JSONSerialization.data(withJSONObject: out, options: .sortedKeys), as: UTF8.self))
  exit(0)
}
