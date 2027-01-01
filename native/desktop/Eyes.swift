// `see` and `probe`: what is in front, what an action would touch, and whether that is still the same.
import AppKit
import CryptoKit

/// What an action would touch now. `json` is `Probe` in src/desktop/desktop.types.ts.
struct Look {
  let hash: String, around: String, json: Json, secure: Bool, at: CGPoint?, to: CGPoint?
  /// Of a `draw`, in global points.
  var lines: [[CGPoint]] = []
}

private let nodesMax = 160 // NODES_MAX
let changed = Refused(.changed, "The screen changed.")
private let passwordField = Refused(.secure, "This is a password field.")

/// Whether one of these is a password field. One that did not say in time may be one, so that is refused.
func isSecret(_ fields: [AXUIElement?], subrole: (AXUIElement) -> AnyObject? = { axValue($0, kAXSubroleAttribute) }) throws -> Bool {
  try answered { fields.contains { $0.flatMap(subrole) as? String == kAXSecureTextFieldSubrole } }
}
/// Who gets the keys. In a window behind others a Chrome-like program names the newest one only once it was made to look.
func newestKeys(behind: Bool, chromeLike: () -> Bool, refresh: () -> Void, ask: () -> Keys) -> Keys {
  if behind, chromeLike() { refresh() }
  return ask()
}

/// `Probe.spot`: the same element at the same place of the same window has the same one in every look, wherever the window is.
func spotOf(window: CGWindowID, _ inside: CGRect, role: String, subrole: String, frame: CGRect?) -> String {
  let f = frame.map { [$0.minX - inside.minX, $0.minY - inside.minY, $0.width, $0.height].map { "\(($0 * 2).rounded() + 0)" } } ?? [] // halves, since a sum can be a hair off; + 0 turns -0 into 0
  let all = ([String(window), role, subrole] + f).joined(separator: "\n")
  return SHA256.hash(data: Data(all.utf8)).prefix(8).map { String(format: "%02x", $0) }.joined()
}

/// What is seen of a frame of `e`: a long text, list or page is as tall as all it holds, and grows by itself inside of what it scrolls in, as a terminal's text
/// and the processes do. So its place is the part that shows.
private func shown(_ e: Element) -> (CGRect) -> CGRect {
  guard let over = axElement(axValue(e.el, kAXParentAttribute)).flatMap(Element.init), over.role == kAXScrollAreaRole, let area = over.frame else { return { $0 } }
  return { let part = $0.intersection(area); return part.isEmpty ? $0 : part }
}
private func shownFrame(_ e: Element) -> CGRect? { e.frame.map(shown(e)) }

/// `Probe.hash`: the target itself with the words of its row and, in `place`, where it was judged. `Probe.around`: the window's title and
/// `context`, which often change by themselves. The crop and the view are only pictures, and a browser goes on completing an address by itself: all are in neither.
func hashesOf(_ probe: Json, _ place: Json) throws -> (hash: String, around: String) {
  let title = probe["title"] as? String ?? ""
  var seen = probe, around: Json = ["title": title]
  seen["crop"] = nil; seen["view"] = nil; seen["title"] = nil
  seen["ours"] = title.lowercased().contains("claude-manager") // the rules ask about every action in such a window
  if let field = probe["enterIn"] as? Json { seen["enterIn"] = ["web": field["web"]] }
  for end in ["target", "to"] {
    guard var t = probe[end] as? Json else { continue }
    around[end] = t.removeValue(forKey: "context"); seen[end] = t
  }
  func sha(_ v: Json) throws -> String {
    guard JSONSerialization.isValidJSONObject(v), let d = try? JSONSerialization.data(withJSONObject: v, options: .sortedKeys) else { throw Refused(.helper, "The target could not be described.") }
    return SHA256.hash(data: d).map { String(format: "%02x", $0) }.joined()
  }
  return (try sha(place.merging(["seen": seen]) { $1 }), try sha(around))
}

/// How many texts of its own row a target's context starts with; the rest of the 13 is what is around that.
let rowWords = 6
/// The texts of the nearest row, cell or list entry around an element, `roles` innermost first. One with nothing but the element's own
/// name tells no row from the next, as a cell that holds only its button.
func ownRow(_ roles: [String], own: String, texts: (Int) -> [String]) -> [String] {
  for (i, role) in roles.enumerated() where [kAXRowRole, "AXCell"].contains(role) || roles.dropFirst(i + 1).first == kAXListRole {
    let words = texts(i)
    if words.contains(where: { $0 != own }) { return words }
  }
  return []
}

/// What a menu item says of its shortcut. `modifiers` as macOS counts them: 1 is Shift, 2 Option, 4 Control, 8 "without Command". Nil: they could not be read.
struct MenuKeys {
  let char: String, code: Int?, modifiers: Int?, enabled: Bool

  /// From one reading of several attributes, where an error stands in the place of a value. An item that has none is without any.
  static func modifiers(_ v: AnyObject) -> Int? {
    var why = AXError.success
    let missing = CFGetTypeID(v) == AXValueGetTypeID() && AXValueGetValue(v as! AXValue, .axError, &why) && [.noValue, .attributeUnsupported].contains(why)
    return missing ? 0 : integer(v)
  }
  private func fits(_ c: Chord) -> Bool {
    guard let modifiers else { return false }
    let want = [(CGEventFlags.maskShift, 1), (.maskAlternate, 2), (.maskControl, 4)].reduce(c.flags.contains(.maskCommand) ? 0 : 8) { c.flags.contains($1.0) ? $0 | $1.1 : $0 }
    let same = char.lowercased() == c.key
    if modifiers == want { return same || code == Int(c.code) }
    // Where a sign itself needs Shift, as "+" does, some menus name the Shift and some do not.
    return same && modifiers ^ want == 1 && parseChord(c.key)?.flags.contains(.maskShift) == true
  }
  /// Whether this is the item for these keys, rather than the one found before. One that is switched off only counts while there is no other.
  func counts(for c: Chord, after found: MenuKeys?) -> Bool { fits(c) && (found == nil || enabled && found?.enabled == false) }
}
private extension MenuKeys {
  /// Nil: the program did not answer.
  init?(_ item: Element) {
    let names = [kAXMenuItemCmdCharAttribute, kAXMenuItemCmdVirtualKeyAttribute, kAXMenuItemCmdModifiersAttribute]
    var out: CFArray?
    let e = AXUIElementCopyMultipleAttributeValues(item.el, names as CFArray, [], &out)
    Late.note(e)
    guard e == .success, let v = out as? [AnyObject], v.count == names.count else { return nil }
    v.forEach(Late.note)
    self.init(char: v[0] as? String ?? "", code: integer(v[1]), modifiers: Self.modifiers(v[2]), enabled: item.enabled)
  }
}
extension MenuKeys {
  /// Which of `clipboardKeys` presses it with Command alone.
  var clipboardKey: String? { clipboardKeys.first { parseChord("cmd+\($0)").map { counts(for: $0, after: nil) } == true } }
}
/// What the program calls copy, cut and paste in the language it runs in: the titles in its menu bar. None without a menu bar.
func clipboardWords(of pid: pid_t) throws -> Set<String> {
  try answered {
    guard let bar = axElement(axValue(AXUIElementCreateApplication(pid), kAXMenuBarAttribute)) else { return [] }
    var words: [String: String] = [:]
    let whole = walk([bar], limit: 3000, ms: 900) { e in
      if e.role == kAXMenuItemRole, !e.title.isEmpty, let key = MenuKeys(e)?.clipboardKey { words[key] = e.title }
      return words.count < clipboardKeys.count
    }
    guard whole || words.count == clipboardKeys.count else { throw noAnswer }
    return Set(words.values)
  }
}
/// Whether one of the words stands in the title, whatever the case. No Latin letter may touch it: "Execute" does not say "Cut".
func says(_ title: String, oneOf words: Set<String>) -> Bool {
  words.contains { title.range(of: "(?<!\\p{Latin})\(NSRegularExpression.escapedPattern(for: $0))(?!\\p{Latin})", options: [.regularExpression, .caseInsensitive]) != nil }
}

/// `Node` in src/desktop/desktop.types.ts.
private func node(_ ref: Int, role: String, name: String, frame: CGRect, secure: Bool, on: Any?, enabled: Bool) -> Json {
  var out: Json = ["ref": ref, "role": role, "name": name, "frame": rect(frame), "secure": secure]
  if let on { out["on"] = on }
  if !enabled { out["enabled"] = false }
  return out
}

class Eyes {
  private struct Kept {
    let id: String, pid: pid_t, windowId: CGWindowID, frame: CGRect, displays: [Display]
    var nodes: [(el: AXUIElement, role: String, called: Called, frame: CGRect)]
    /// `picture` is what the agent got; `whole` shows all of the window, also when the agent got a part.
    var picture: Shot?, whole: Shot?
    /// What had the keyboard when `whole` was taken: behind other windows neither caret nor focus ring is drawn.
    var keyed: AXUIElement?
    /// Made of a pinned window: good only for steps behind.
    let behind: Bool
    /// The last node is the end of a drag, in a place of its own.
    var drop: DropEnd?
  }
  /// That end as the last full look judged it. `over`: the windows above it that let the pointer through. No `point`: it lies in a
  /// place that hides, and has none until that comes out.
  private struct Far { let front: Front; var point: CGPoint?, over: Set<CGWindowID>; let across: Bool }
  /// What the last full look judged. `hit` is what macOS named at the point, `e` what gets pressed, `drop` the end of a drag; for keys only
  /// `keyed` and `command` count, and `e` is the window when a shortcut goes to it because nothing in it has the keyboard.
  private struct Judged { var hit: AXUIElement?, e: Element?, point: CGPoint?, keyed: Keyed?, command: Command?, called = Called(), drop: Element?, far: Far?, url: URL? }
  private let camera: Camera, fields = SecureFields(), lock = NSLock()
  /// The agent's own look and the last one of `find`, each with its own id. What forgets one forgets both.
  private var kept: Kept?, found: Kept?, judged = Judged(), judgedIn: Front? // the last two belong to the work queue
  /// Whose menu in Finder we opened last, and how often the owner made us forget it.
  private var thing: MenuThing?, forgotten = 0
  /// The same for the menu of an icon in the Dock.
  private var dockMenu: DockMenu?
  /// The menu windows the last step is to close. The next `settle` waits for them.
  private var closing: Set<CGWindowID> = []
  private lazy var glance = camera.glance()
  /// The window to look at when it is not the one in front. Belongs to the work queue, where each job sets it.
  var pin: Pin?
  /// The place that was asked for. Set as `pin` is.
  var on: On?
  /// The field the engine went into last. Belongs to the work queue too.
  private var entered: Aim?
  /// The brake of that job.
  var may: () throws -> Void = {}
  init(_ camera: Camera) { self.camera = camera }

  /// Before anything in the window is read: a Chrome-like program is asked for all of its tree, and behind others for the newest one.
  private func prepare(_ front: Front, behind: Bool = false) throws {
    try world.whole.ask(front.host, may: may)
    if pin != nil || behind, world.whole.isChromeLike(front.pid) { refresh(front.pid, window: front.frame) }
  }

  /// Something stopped us: the agent must look again.
  func forget() { lock.lock(); kept = nil; found = nil; thing = nil; dockMenu = nil; closing = []; forgotten += 1; lock.unlock() }
  /// The owner moved: what was seen in front may be another window now, and an open menu his. A window behind stays where it is.
  func forgetFront() {
    lock.lock(); defer { lock.unlock() }
    thing = nil; dockMenu = nil; forgotten += 1
    if kept?.behind == false { kept = nil }
    if found?.behind == false { found = nil }
  }
  private func known(_ id: String) -> Kept? { lock.lock(); defer { lock.unlock() }; return [kept, found].compactMap { $0 }.first { $0.id == id && (pin != nil || !$0.behind) } }
  func knows(_ id: String) -> Bool { known(id) != nil }

  // MARK: see

  /// `zoom`: only a part of an earlier look, larger. Everything must still be where that look saw it.
  /// `since`: the look its agent was shown last. Only while that is still the last one here can the answer say that the window looks the `same`.
  func see(image: Bool, zoom: Zoom? = nil, since: String? = nil) throws -> Json {
    let was = try zoom.map { z in
      guard let old = known(z.snap), old.picture != nil else { throw Refused(.seeFirst, "This picture is not the newest one.") }
      return old
    }
    let front = try Front(pin, on), displays = Display.all()
    if front.zone != nil { return try list(front, displays) }
    guard let display = Display.of(front.frame, in: displays) else { throw Refused(.locked, "No display is on.") }
    try prepare(front)
    let drawn = windows(), scene = { [pin] in try Scene(of: front, on: display.frame, all: windows(), behind: pin != nil) }
    if let was {
      guard front.pid == was.pid, front.id == was.windowId, near(front.frame, was.frame), displays == was.displays else { throw changed }
    }
    let part = try zoom.flatMap { z in
      try was?.picture.map { try z.frame(picture: CGSize(width: $0.image.width, height: $0.image.height), of: $0.scene.area, scale: CGFloat(display.pxW) / display.frame.width) }
    }
    let nodes = try untilWhole(asked: { _ in world.whole.asked(front.host) }, pause: { try pause(100, may); try prepare(front) }, {
      Nodes(openMenus(of: front.host, in: drawn, focus: front.keysOf) + [front.window, front.looseField()].compactMap { $0 }, Listing(.inView), max: nodesMax, within: try part ?? scene().area)
    }, lacks: \.lacks)
    var met: Set<AXUIElement> = [] // a menu that also hangs in the window is read twice
    let picked = Array((nodes.controls + nodes.labels).filter { met.insert($0.e.el).inserted }.prefix(nodesMax))
    var snap = Kept(id: UUID().uuidString.lowercased(), pid: front.pid, windowId: front.id, frame: front.frame, displays: displays,
                    nodes: picked.map { ($0.e.el, $0.e.role, $0.called, $0.e.frame ?? .zero) }, behind: pin != nil)
    var out: Json = ["id": snap.id, "app": front.app, "bundleId": front.bundleId, "windowId": Int(front.id), "title": front.title, "display": display.json,
                     "nodes": picked.enumerated().map { i, n in node(i, role: n.e.role, name: n.name, frame: n.e.frame ?? .zero, secure: n.e.secure, on: n.e.on, enabled: n.e.enabled) }]
    if !nodes.whole { out["partly"] = true }
    if image {
      let shots = try camera.window(front.id, on: display.id, part: part, scene: scene, black: { secrets(front, $0) }), picture = shots.part ?? shots.whole
      let after = try Front(pin, on)
      guard after.id == front.id, near(after.frame, front.frame) else { throw changed } // else pixels would point elsewhere
      // A menu that closed or opened since: the agent chose the part by what is gone.
      if let old = was?.whole { guard old.scene.same(shots.whole.scene) else { throw changed } }
      snap.picture = picture; snap.whole = shots.whole
      out["view"] = ["frame": rect(picture.scene.area), "px": [picture.image.width, picture.image.height]] as Json
      out["image"] = try jpeg(picture.image, quality: 0.8).base64EncodedString()
    }
    #if CM_TRIAL
    if madeUp != nil, !image { snap.picture = picturedAs; snap.whole = picturedAs }
    #endif
    if snap.whole != nil { snap.keyed = element(keys(front)) }
    let old = lock.withLock { () -> Kept? in defer { kept = snap }; return kept }
    if let old, old.id == since, old.windowId == snap.windowId, old.frame == snap.frame, same(old.keyed, snap.keyed), let then = old.whole, let now = snap.whole, then.scene.same(now.scene),
       let a = try? tiled(then.image), let b = try? tiled(now.image), looksCalm(a, b, caret: false) { out["same"] = true }
    return out
  }

  /// What a place of macOS holds. Without a picture: it would show what lies around the place, and no single window is all of it.
  private func list(_ front: Front, _ displays: [Display]) throws -> Json {
    let it = try front.parts(), at = it.all.first.flatMap(axFrame)
    guard let display = displays.first(where: { d in at.map { $0.intersects(d.frame) } == true }) ?? at.flatMap({ nearest($0, displays)?.display }) ?? displays.first else { throw Refused(.locked, "No display is on.") }
    let nodes = Nodes(it.menus + it.all, Listing(.inView, front.reading()), max: nodesMax, within: front.clip(it.all, displays))
    let picked = Array((nodes.controls + nodes.labels).filter { !front.isForbidden($0.e.el, role: $0.e.role) }.prefix(nodesMax))
    let snap = Kept(id: UUID().uuidString.lowercased(), pid: front.pid, windowId: front.id, frame: front.frame, displays: displays,
                    nodes: picked.map { ($0.e.el, $0.e.role, $0.called, $0.e.frame ?? .zero) }, behind: false)
    var out: Json = ["id": snap.id, "app": front.app, "bundleId": front.bundleId, "windowId": Int(front.id), "title": front.title, "display": display.json,
                     "nodes": picked.enumerated().map { i, n in node(i, role: n.e.role, name: n.name, frame: n.e.frame ?? .zero, secure: n.e.secure, on: n.e.on, enabled: n.e.enabled) }]
    if !nodes.whole { out["partly"] = true }
    lock.withLock { kept = snap }
    return out
  }

  /// The password fields of the window at work, black in every picture of it. Nil: they cannot be told.
  private func secrets(_ front: Front, _ area: CGRect) -> [CGRect]? {
    fields.search([front.host], within: area)
    return fields.frames(secureInput: secureInputOn(), of: front.keysOf)
  }

  /// The program and window in front, without a look into it.
  func front() throws -> Json {
    let f = try Front(pin, on)
    try prepare(f)
    return described(f)
  }
  /// What is in front right now, whatever place the job works in. Null: surely no window to work in. Nil: it cannot be told.
  func nowInFront() -> Any? {
    let late = Late.count
    var out: Any?
    do { out = described(try Front()) } catch let e as Refused where e.code == .changed || e.code == .never { out = NSNull() } catch {}
    return Late.count == late ? out : nil // a program that did not answer looks like one without a window
  }
  private func described(_ f: Front) -> Json {
    var out: Json = ["pid": Int(f.pid), "app": f.app, "bundleId": f.bundleId, "title": f.title, "windowId": Int(f.id)]
    if let owner = f.owner { out["owner"] = owner.json }
    return out
  }

  /// Finds the place that a list goes on in, and brings it to the front when asked to.
  func place(_ ask: PlaceAsk) throws -> Json {
    if case let .zone(zone) = ask.place {
      pin = nil; on = try zone.on(world.places)
      return ["on": on!.json, "front": atWork()]
    }
    guard case let .window(wanted) = ask.place else { throw bad("Unknown message.") }
    let places = Places(calls: world.places, check: may), it = try places.window(wanted, back: ask.back, behind: ask.behind)
    if ask.raise { try places.raise(it) }
    pin = ask.raise ? nil : Pin(pid: it.app.pid, windowId: it.win.id)
    let now = try front()
    guard integer(now["windowId"]) == Int(it.win.id) else { throw notRaised }
    return ["on": ["at": "window", "pid": Int(it.app.pid), "windowId": Int(it.win.id)] as Json, "front": now]
  }

  /// What is in front while a list works in a place of macOS, which goes on without a window there. One agents may not touch is not told.
  private func atWork() -> Json {
    if let f = try? Front() { return described(f) }
    let a = world.places.front().flatMap { world.places.never($0.pid, $0.app, [""]) ? nil : $0 } ?? Running(pid: 0, app: "", bundleId: "")
    return a.json.merging(["title": "", "windowId": Int(kCGNullWindowID)]) { $1 }
  }

  // MARK: find

  /// What `find` looks through; the trial gives a made-up one.
  func sight() -> Sight { ScreenSight(pin: pin, on: on, prepare: { [unowned self] in try prepare($0) }, may: may, underOther: { [unowned self] seen, place in
    guard let front = try? Front(pin, on), front.id == place.windowId else { return false }
    return isUnderOther(pressPoints(seen.frame, role: seen.role), front)
  }) { [unowned self] seen, place, use in
    guard let front = try? Front(pin, on), front.id == place.windowId else { return false }
    let snap = Kept(id: "", pid: front.pid, windowId: front.id, frame: front.frame, displays: Display.all(), nodes: [], behind: pin != nil)
    if front.isHidden(seen.frame, role: seen.role, snap.displays) { return true }
    // A window agents may not touch covers it like any other.
    return ((try? reach(seen.el, seen.frame, snap, front, parts: use == .set || use == .pick)) ?? nil) != nil
  } }

  /// The step's own look of the last `find`; nil when that had none.
  private(set) var looked: (act: Act, look: Look, ns: UInt64)?

  /// The elements with these names, as a look of its own; `{}` when something was to be gone and is. `act`: the step they are for, its places by their
  /// numbers here. It is looked at right away, and that is also the second reading of what was found.
  func find(_ wish: Wish, act: Json? = nil, check: @escaping () throws -> Void) throws -> Json {
    if wish.end != nil, pin != nil { throw frontOnly }
    let began = nowNs(), sight = sight()
    looked = nil
    /// The brake is asked under the lock: what stops us also forgets, and it must not come between the two.
    func keep(_ place: Whereabouts, _ hits: [Seen], drop: DropEnd? = nil) throws -> Kept {
      let snap = Kept(id: UUID().uuidString.lowercased(), pid: place.pid, windowId: place.windowId, frame: place.frame, displays: Display.all(),
                      nodes: hits.map { ($0.el, $0.role, $0.called, $0.frame) }, behind: pin != nil, drop: drop)
      return try lock.withLock { try check(); found = snap; return snap }
    }
    var kept: Kept?
    func stands(_ it: Found, _ act: Json) throws -> Bool {
      looked = nil; kept = try keep(it.place, it.hits)
      do {
        let one = try Act(act.merging(["snap": kept!.id]) { $1 }), look = try look(one)
        // What can no longer be used may have changed since the round, or be a part of what was found.
        guard boolean(look.json["enabled"]) != false || it.hits.allSatisfy({ sight.same($0, it.place) }) else { return false }
        looked = (one, look, nowNs())
      } catch let e as Refused where e.code == .changed { return false } catch let e as Refused {
        try check()
        log("find: no look at the step: \(e.code)") // the dashboard asks for that look itself and gets this refusal
      }
      return true
    }
    let atOnce = wish.end == nil ? act.map { act in { try stands($0, act) } } : nil
    guard var (place, hits) = try searchWhole(wish, sight, asked: world.whole.asked, stands: atOnce, check: check) else { return [:] }
    var drop: DropEnd?
    if let end = wish.end {
      let left = wish.wait - min(wish.wait, Int((nowNs() - began) / 1_000_000)), across = on?.zone != end.on.zone || place.pid != end.on.pid || place.windowId != end.on.windowId
      do {
        let (hit, frame) = try findEnd(end, wait: left, scroll: wish.scroll, start: across ? nil : hits[0], check: check)
        hits.append(hit); drop = DropEnd(on: end.on, frame: frame, middle: end.named == nil, across: across)
      } catch var e as Refused { e.second = true; throw e }
    }
    let snap = try kept ?? keep(place, hits, drop: drop)
    let nodes = hits.enumerated().map { i, h in node(i, role: h.role, name: h.name, frame: h.frame, secure: h.secure, on: h.on, enabled: h.enabled) }
    var out: Json = ["snap": ["id": snap.id, "nodes": nodes] as Json, "bundleId": place.bundleId]
    if let looked { out["probe"] = looked.look.json }
    return out
  }

  // MARK: read

  /// The text of what is meant. It is in the answer only.
  func read(_ ask: ReadAsk, endNs: UInt64, check: @escaping () throws -> Void) throws -> Json {
    may = check
    let front = try Front(pin, on), tree = front.reading()
    try prepare(front)
    let reader = Reader(tree, world.askWith, from: ask.from, endNs: endNs, byName: front.zone != nil, isForbidden: { front.isForbidden($0.el, role: $0.role) }, check: check)
    if let wish = ask.wish {
      guard let hit = try searchWhole(wish, ReadingSight(sight()), asked: world.whole.asked, check: check)?.hits.first else { throw changed }
      return try reader.read(only: hit.el)
    }
    if let id = ask.snap, let ref = ask.ref {
      guard let snap = known(id) else { throw Refused(.seeFirst, "This picture is not the newest one.") }
      guard snap.nodes.indices.contains(ref) else { throw bad("There is no element \(ref) in this picture.") }
      let was = snap.nodes[ref]
      guard front.pid == snap.pid, front.id == snap.windowId, let e = tree.read(was.el), e.role == was.role, was.called.stands(e, tree) else { throw changed }
      return try reader.read(only: e.el)
    }
    if front.zone != nil { let parts = try front.parts(); return try reader.read((parts.menus + parts.all).compactMap(tree.read)) }
    // Only within the window that is read: a list that macOS puts up beside a field belongs to the same program and can have the keys, but is a window of its own.
    let focus = element(keys(front)).flatMap { el in rolesUp(el).first { $0.role == kAXWindowRole || CFEqual($0.el, front.window) }.map { CFEqual($0.el, front.window) } == true ? el : nil }
    // A page may only not have told what lies in it yet.
    let document = try untilWhole(asked: { _ in world.whole.asked(front.host) }, pause: { try pause(100, check); try prepare(front) }, {
      try reader.document(in: front.window, frame: front.frame, focus: focus)
    }, lacks: { $0?.kids.isEmpty != false })
    return try reader.read([document ?? reader.writing(focus) ?? answered { tree.read(front.window) }].compactMap { $0 })
  }

  // MARK: the end of a drag in a place of its own (Across.swift)

  /// `start`: what is dragged, when it lies in the same place. Also answers the frame of the end's window.
  private func findEnd(_ end: Wish.End, wait: Int, scroll: Bool, start: Seen?, check: @escaping () throws -> Void) throws -> (Seen, CGRect) {
    let front = try DropEnd.front(end.on)
    guard let named = end.named else {
      guard front.zone == nil || front.zone == .desktop else { throw bad("Name what the drag ends on.") }
      try prepare(front, behind: true)
      guard let (part, under) = try middle(front, start: start?.frame) else { throw covered }
      return (Seen(el: front.window, role: kAXWindowRole, subrole: "", name: front.title, frame: part, secure: under.secure, enabled: true, on: nil, inside: nil, first: false), front.frame)
    }
    let sight = EndSight(of: ScreenSight(pin: front.zone == nil ? Pin(pid: front.pid, windowId: front.id) : nil, on: front.zone == nil ? nil : end.on, prepare: { [unowned self] in try prepare($0, behind: true) }, may: may) { [unowned self] seen, _, _ in
      front.isHidden(seen.frame, role: seen.role, Display.all()) || ((try? reach(seen.el, seen.frame) { try endTop($0, front) }) ?? nil) != nil
    })
    guard let (place, hits) = try searchWhole(Wish(end: named, wait: wait, scroll: scroll), sight, asked: world.whole.asked, check: check) else { throw changed }
    if let start, CFEqual(start.el, hits[0].el) { throw bad("Both ends are the same element.") }
    return (hits[0], place.frame)
  }

  /// The free part of a window, and what lies in the middle of it. Nil: it is covered.
  private func middle(_ end: Front, start: CGRect?) throws -> (part: CGRect, under: Element)? {
    guard let part = freePart(of: end, start: start), let hit = try endTop(CGPoint(x: part.midX, y: part.midY), end), !takesDrops(hit, in: end) else { return nil }
    return Element(hit).map { (part, $0) }
  }

  /// What a thing let go here would fall on; nil when that is nothing of the end's window or place.
  private func endTop(_ p: CGPoint, _ end: Front) throws -> AXUIElement? {
    guard Display.all().contains(where: { $0.frame.contains(p) }) else { return nil }
    let over = windowsOver(end).filter { $0.frame.contains(p) }
    if over.contains(where: { isNever(pid: $0.pid, owner: $0.owner, title: $0.title) }) { throw end.zone == nil ? neverTouch : changed }
    guard let hit = try? hit(p) else { return nil }
    if end.zone != nil { return end.holds(hit) ? hit : nil }
    // What floats may let the pointer through, as the clear window of the Dock: macOS names what lies under it then. A window beside this one does not.
    guard let own = windows().first(where: { $0.id == end.id }), !over.contains(where: { $0.layer <= own.layer && $0.pid != end.pid }) else { return nil }
    return axElement(axValue(hit, kAXWindowAttribute)).map { CFEqual($0, end.window) } == true || ancestors(hit).contains { CFEqual($0, end.window) } ? hit : nil
  }

  /// The end anew, right before the step.
  private func find(_ place: Place, _ end: DropEnd, _ snap: Kept) throws -> (front: Front, e: Element, point: CGPoint?, secure: Bool, called: Called) {
    guard case .ref(1) = place else { throw bad("This drag ends at element 1.") }
    let front = try end.front(), n = snap.nodes[1]
    try prepare(front, behind: true)
    if end.middle {
      guard let (part, under) = try middle(front, start: end.across ? nil : snap.nodes[0].frame), near(part, n.frame), let e = Element(front.window) else { throw changed }
      return (front, e, CGPoint(x: part.midX, y: part.midY), under.secure, Called())
    }
    guard let e = front.reading().read(n.el), case let part = shown(e), let f = e.frame.map(part), e.role == n.role, front.isAt(f, part(n.frame), role: e.role, snap.displays), n.called.stands(e) else { throw changed }
    if front.isHidden(f, role: e.role, snap.displays) { return (front, e, nil, e.secure, n.called) }
    guard let point = try reach(n.el, f, top: { try endTop($0, front) }), let under = try endTop(point, front).flatMap(Element.init) else { throw changed }
    return (front, e, point, e.secure || under.secure, n.called)
  }

  /// The quick look at the end: the same window at the same place, and nothing over it that was not there. The picture of what is dragged is.
  private func stillEnd(_ end: DropEnd, dragging: Bool) throws {
    guard let far = judged.far else { throw changed }
    let front = try end.front()
    guard let point = far.point else { return }
    guard !windowsOver(front).contains(where: { $0.frame.contains(point) && !far.over.contains($0.id) && !(dragging && isDragged($0)) }) else { throw changed }
    if !dragging { guard try endTop(point, front) != nil else { throw changed } }
  }
  /// The picture under the pointer.
  private func isDragged(_ w: Win) -> Bool { w.layer == Int(CGWindowLevelForKey(.draggingWindow)) }

  // MARK: a place that hides (Zones.swift)

  /// Whether the element of a step lies in a place that hides and is hidden now.
  func isHidden(_ act: Act) -> Bool {
    guard case let .ref(i)? = act.at, let snap = known(act.snap), snap.nodes.indices.contains(i), let front = try? Front(pin, on), let f = axFrame(snap.nodes[i].el) else { return false }
    return front.isHidden(f, role: snap.nodes[i].role, snap.displays)
  }
  /// For what the last full look judged: how the real pointer gets to it, or with `end` to where a drag ends. Nil: it does not hide now.
  func comes(_ act: Act, end: Bool = false) -> Comes? {
    guard case let .ref(i)? = end ? act.to : act.at, let snap = known(act.snap), let front = end ? judged.far?.front ?? judgedIn : judgedIn, let e = end ? judged.drop : judged.e,
          let was = e.frame, front.isHidden(was, role: e.role, snap.displays), let edge = nearest(was, snap.displays)?.point else { return nil }
    var last: (frame: CGRect, ns: UInt64)?
    return Comes(edge: edge, now: { [self] in
      guard let now = front.reading().read(e.el), let f = now.frame, now.role == e.role, snap.nodes[i].called.stands(now) else { throw changed }
      guard !front.isHidden(f, role: now.role, snap.displays) else { last = nil; return nil }
      guard let it = last, it.frame == f else { last = (f, nowNs()); return nil }
      guard nowNs() - it.ns >= UInt64(standsMs) * 1_000_000, let p = try end ? dropPoint(now, f, front) : reach(e.el, f, snap, front) else { return nil }
      // From here on it is the one that lies there.
      lock.withLock { if kept?.id == snap.id { kept?.nodes[i].frame = f }; if found?.id == snap.id { found?.nodes[i].frame = f } }
      if end {
        judged.drop = now; judged.far?.point = p
        judged.far?.over = Set(windowsOver(front).filter { $0.frame.contains(p) && !isDragged($0) }.map(\.id))
      } else { judged.e = now; judged.point = p }
      return p
    }, late: front.late)
  }
  /// Where to let go on what just came out. The picture of what is dragged may lie on it already, and macOS names that instead.
  private func dropPoint(_ e: Element, _ f: CGRect, _ front: Front) throws -> CGPoint? {
    if let p = try reach(e.el, f, top: { try endTop($0, front) }) { return p }
    let p = CGPoint(x: f.midX, y: f.midY), over = windowsOver(front).filter { $0.frame.contains(p) }
    return over.isEmpty || !over.allSatisfy(isDragged) ? nil : p
  }

  // MARK: probe

  /// `crop`: with a picture of the target, for a question to the owner. The hash is the same without it.
  func look(_ act: Act, crop: Bool = false) throws -> Look {
    guard let snap = known(act.snap) else { throw Refused(.seeFirst, "This picture is not the newest one.") }
    let front = try Front(pin, on)
    guard front.pid == snap.pid, front.id == snap.windowId, near(front.frame, snap.frame), Display.all() == snap.displays else { throw changed }
    guard front.zone == nil || ![.choose, .window, .file].contains(act.verb) else { throw bad("This works only in a window.") }
    try prepare(front)
    judgedIn = front

    var json: Json = ["pid": Int(front.pid), "app": front.app, "bundleId": front.bundleId, "title": front.title]
    if let owner = front.owner { json["owner"] = owner.json }
    var places: [Json] = [], secure = secureInputOn(), at: CGPoint?, to: CGPoint?
    // Only what goes to the keyboard needs the search through the page.
    let keyed = Keyed(keys(front), entered: entered?.window == front.id ? entered?.el : nil, says: saysFocused) { act.goesToKeys ? focusedInPage(front.window) : nil }
    let focus = keyed.flatMap { Element($0.el) }
    if focus?.secure == true { secure = true }

    judged = Judged(keyed: focus == nil ? nil : keyed)
    var main = focus, lines: [[CGPoint]] = []
    if act.verb == .draw {
      let given = try act.at.map { try find($0, snap, front) }
      lines = try onScreen(act.lines, given?.e.frame, picture: snap.picture.map { (CGSize(width: $0.image.width, height: $0.image.height), $0.scene.area) })
      guard let e = Element(try ground(lines, window: front.frame, bundleId: front.bundleId, given: given?.e.el, under(snap, front))) else { throw changed }
      judged = Judged(hit: e.el, e: e, point: lines[0][0]); main = e
      at = lines[0][0]; secure = secure || e.secure
      json["target"] = try target(e, front, secure: secure)
      places = [rect(e.frame ?? .zero), rect(CGRect(origin: lines[0][0], size: .zero))]
      if crop, let crop = snap.whole.flatMap({ cropped($0.image, around: (e.frame ?? .zero).intersection($0.scene.area), point: lines[0][0], area: $0.scene.area) }) { json["crop"] = crop }
    } else if act.verb == .choose {
      guard let bar = axElement(try answered { axValue(front.root, kAXMenuBarAttribute) }) else { throw Refused(.notFound, "The program has no menu bar.") }
      let item = try answered { try menuItem(act.path, in: bar, read: axValue) }, whole = item.depth == act.path.count
      guard let e = Element(item.el) else { throw changed }
      judged = Judged(e: e, command: Command(el: item.el, title: item.title, enabled: item.enabled, ofMacOS: item.ofMacOS)); main = e
      // Of an item in a menu that is filled only once it opens, nobody knows the name yet: the rules take the one that was asked for.
      json["target"] = ["role": kAXMenuItemRole, "subrole": "", "name": whole ? clean(item.title) : "", "help": "", "row": [], "context": [front.title] + act.path.dropLast(), "secure": secure, "trash": false] as Json
      if !item.enabled { json["enabled"] = false }
    } else if act.verb == .window || act.verb == .file {
      guard let e = Element(front.window) else { throw changed }
      judged = Judged(e: e); main = e
      if act.verb == .file, let panel = try answered({ FilePanel(in: front.window, world.places) }) {
        json["panel"] = try answered { panel.json(world.places) }
      }
      json["target"] = windowTarget(e, front.title, secure: secure); places = [rect(front.frame)]
      if crop, let display = Display.of(front.frame, in: snap.displays) {
        // No name is told in the question, so the picture shows the whole window. Without one the owner is still asked.
        let scene = { [pin] in try Scene(of: front, on: display.frame, all: windows(), behind: pin != nil) }
        let image = snap.whole?.image ?? (try? camera.window(front.id, on: display.id, wait: 0.5, scene: scene, black: { secrets(front, $0) }))?.whole.image
        if let crop = image.flatMap(cardPicture) { json["crop"] = crop }
      }
    } else if let p = act.at {
      var hit = try find(p, snap, front, parts: act.countsParts)
      if act.verb == .fill || act.goal != nil {
        let up = ancestors(hit.e.el, max: act.verb == .fill ? 6 : 8), roles = up.map(roleOf) // a row of a table lies up to 5 deep in its cells
        if let i = try act.goal.flatMap({ controlAt(roles, for: $0) }) ?? (act.verb == .fill || act.verb == .select ? fieldAt(roles) : nil), i > 0 {
          guard let field = Element(up[i]) else { throw changed }
          if !(numberRoles.contains(hit.e.role) && dateRoles.contains(field.role)) { hit.called = Called() } // the label of a part is that of its date
          hit.e = field; hit.secure = hit.secure || field.secure
        }
      }
      judged = Judged(hit: hit.under, e: hit.e, point: hit.point, called: hit.called); main = hit.e
      at = hit.point; secure = secure || hit.secure
      json["target"] = try target(hit.e, front, secure: secure, called: hit.called); places += place(of: hit.e, front)
      if let q = act.to, let end = snap.drop {
        guard case .ref(0)? = act.at else { throw bad("This drag begins at element 0.") }
        let drop = try find(q, end, snap), far = drop.front
        judged.drop = drop.e; to = drop.point; secure = secure || drop.secure
        judged.far = Far(front: far, point: drop.point, over: Set(drop.point.map { p in windowsOver(far).filter { $0.frame.contains(p) }.map(\.id) } ?? []), across: end.across)
        json["to"] = end.middle ? windowTarget(drop.e, far.title, secure: drop.secure).merging(["role": kAXWindowRole]) { $1 } : try target(drop.e, far, secure: drop.secure, called: drop.called)
        places += place(of: drop.e, far) + [rect(far.frame)]
        if end.across {
          let whose = far.zone == .menubar ? far.iconProgram(drop.e.el) : Running(pid: far.pid, app: far.app, bundleId: far.bundleId)
          guard let whose else { throw changed }
          json["end"] = whose.json.merging(["title": far.title, "windowId": Int(far.id)]) { $1 }
          if let category = world.places.category(whose.pid) { json["category"] = clean(category) }
        }
      } else if let q = act.to {
        let drop = try find(q, snap, front)
        judged.drop = drop.e; to = drop.point; secure = secure || drop.secure
        json["to"] = try target(drop.e, front, secure: drop.secure, called: drop.called); places += place(of: drop.e, front)
      }
      if crop, let point = hit.point, let crop = snap.whole.flatMap({ cropped($0.image, around: (hit.e.frame ?? .zero).intersection($0.scene.area), point: point, area: $0.scene.area) }) { json["crop"] = crop }
      // The full look right before the press must have found the same place, not only the same element.
      let points = [front.hides(hit.e.role) ? nil : at, judged.drop.map { (judged.far?.front ?? front).hides($0.role) } == true ? nil : to]
      places += points.compactMap { $0 }.map { rect(CGRect(origin: $0, size: .zero)) }
    } else {
      // Keys go to the focused element, which must belong to the window in front (Spotlight, for one, takes them away from it).
      if let f = focus { guard isIn(front, f.el) else { throw changed } }
      if pin != nil && focus == nil {
        guard act.chord?.isForWindow == true, isKeyWindow(front) else { throw Refused(.notFound, "Nothing in this window has the keyboard.") }
        judged.e = Element(front.window)
      }
      json["target"] = try focus.map { try target($0, front, secure: secure) }
        ?? ["role": "", "subrole": "", "name": "", "help": "", "row": [], "context": [front.title], "secure": secure, "trash": false]
      places.append(rect(focus.flatMap(shownFrame) ?? .zero))
    }
    let up = main.map { rolesUp($0.el).map(\.role) } ?? []
    // The keys of a `fill` go to its field, which has no focus yet.
    if act.goesToKeys || act.verb == .fill {
      judged.command = command(act, front)
      json["effect"] = (act.pressesEnter ? defaultButton(front, main?.el) : judged.command?.title) ?? NSNull()
      if act.pressesEnter && front.owner?.bundleId == spotlightId, let opens = try chosenOpens(in: front.window, world.places) { json["opens"] = opens }
      if act.pressesEnter, let f = main {
        let field = enterField(role: f.role, up: Array(up.dropFirst()), secure: secure) { axValue(f.el, kAXValueAttribute) as? String ?? "" }
        if let field { json["enterIn"] = ["web": field.web, "text": field.text] as Json }
      }
    }

    let ending = judged.far?.front ?? front
    for (e, at) in [(main, front), (judged.drop, ending)] { if let e, at.isForbidden(e.el, role: e.role) { throw neverTouch } }
    // Of a drag it counts what the thing is dropped on.
    if let e = act.verb == .drag ? judged.drop : main, ending.zone == .dock {
      // In an open stack each thing has its address; what else lies in the Dock has none.
      if e.role == dockItemRole { json["opens"] = try iconOpens(e) } else if e.role != kAXMenuItemRole, let url = itemURL(e.el) { json["opens"] = try opens(url, world.places) }
      if e.role == kAXMenuItemRole, act.verb == .click, !act.opensMenu, let opens = try answered({ try stackOpens(e, besides: lock.withLock { dockMenu }) }) { json["opens"] = opens }
    }
    if snap.drop?.middle != true, let e = judged.drop, let opens = try programOpens(e.el, in: ending) { json["opens"] = opens }
    if front.zone == .menubar, let e = main {
      guard let app = front.iconProgram(e.el) else { throw changed }
      json.merge(app.json) { $1 }
    }

    // A menu item by the name the rules see; of one that is not there yet, the name that was asked for.
    let called = (json["target"] as? Json)?["name"] as? String ?? ""
    let item = act.verb == .choose ? act.path.last : act.verb == .click && main?.role == kAXMenuItemRole ? called : nil
    if act.opensMenu { judged.url = main.flatMap { itemURL($0.el) } }
    // A panel over it has the keys, so they do not go to the Open or Save window.
    let panel = act.verb == .window || act.verb == .file || front.zone != nil || front.owner != nil ? nil : try answered { FilePanel(around: front.window, world.places) }
    if let panel {
      // A late answer must not look like a window without a button, a chosen file or a folder.
      let (said, aims) = try answered {
        let said = panel.json(on: main, world.places)
        // While nobody knows what its own button is called, any button may be it: the rules see it so too.
        let mayBeOwn = said["own"] != nil || (said["button"] as? String == "" && main?.role == kAXButtonRole)
        return (said, try panel.aims(act, on: main, mayBeOwn: mayBeOwn, focus: focus?.el, world.places))
      }
      json["panel"] = said.merging(aims.folders) { $1 }
      if let opens = aims.opens { json["opens"] = opens }
      if !aims.paths.isEmpty { json["paths"] = aims.paths }
    }
    let thing = lock.withLock { self.thing }
    if panel == nil, ending.bundleId == Zone.desktop.bundleId, ending.owner == nil, json["opens"] == nil {
      let into = foldersInto(act, item: item ?? judged.command?.title, on: main, drop: judged.drop, thing: thing, in: ending)
      if !into.isEmpty { json["paths"] = into }
    }
    if panel == nil, front.bundleId == Zone.desktop.bundleId, front.owner == nil, let found = try finderOpens(act, item: item, on: main, focus: focus?.el, thing: thing, in: front) {
      json["opens"] = found.opens; places.append(["items": found.paths])
    }
    if pastesFiles(act, item: item ?? judged.command?.title) { json["pastes"] = "files" }
    // A drag into another window tells that of the program it ends in, and an icon in the menu bar belongs to another program than its place.
    if json["end"] == nil, front.zone == nil, let category = world.places.category(front.pid) { json["category"] = clean(category) }
    // Of keys to the window itself nobody knows which part of it takes them.
    if let e = main, liesInPage(up) || (act.goesToKeys && CFEqual(e.el, front.window) && hasPage(e.el, orUnread: true)) { json["web"] = true }

    if let on = main?.on { json["on"] = on }
    if main?.enabled == false { json["enabled"] = false }

    let (hash, around) = try hashesOf(json, ["snap": snap.id, "act": act.raw, "places": places, "window": Int(front.id)])
    json["hash"] = hash; json["around"] = around
    func frame(_ e: Element?, _ front: Front) -> CGRect? { e.flatMap { e in shownFrame(e).map { front.hides(e.role) ? front.along($0) : $0 } } }
    var spot = spotOf(window: front.id, front.frame, role: main?.role ?? "", subrole: main?.subrole ?? "", frame: frame(main, front))
    if let far = judged.far, far.across, let e = judged.drop { spot += spotOf(window: far.front.id, far.front.frame, role: e.role, subrole: e.subrole, frame: frame(e, far.front)) }
    json["spot"] = spot
    return Look(hash: hash, around: around, json: json, secure: secure, at: at, to: to, lines: lines)
  }
  /// `Probe.view` of what `look` has just judged, from a picture taken anew. Nil: none could be taken, or it is a place of macOS, which no one window shows.
  func view(_ act: Act, _ look: Look) -> Json? {
    guard let front = judgedIn, front.zone == nil, let display = Display.of(front.frame, in: Display.all()) else { return nil }
    let focus = act.goesToKeys ? judged.keyed.flatMap { Element($0.el) }?.frame : nil
    let scene = { [pin] in try Scene(of: front, on: display.frame, all: windows(), behind: pin != nil) }
    do {
      let area = try scene().area, middle = viewMiddle(keys: act.goesToKeys, focus: focus, press: look.at, in: area)
      let piece = middle.flatMap { area.contains($0) ? pieceArea(of: area, around: .null, point: $0, size: CGSize(width: 300, height: 200)) : nil }
      let shots = try camera.window(front.id, on: display.id, part: piece, wait: 0.5, scene: scene, black: { secrets(front, $0) })
      guard near(try Front(pin, on).frame, front.frame) else { return nil } // else the pixel would point elsewhere
      let whole = shots.whole.image
      var out: Json = ["image": try jpeg(whole, quality: 0.7).base64EncodedString(), "size": [whole.width, whole.height]]
      if let middle, let px = pixelOf(middle, picture: CGSize(width: whole.width, height: whole.height), of: shots.whole.scene.area) {
        out["px"] = px
        if let part = shots.part { out["crop"] = try jpeg(part.image, quality: 0.7).base64EncodedString() }
      }
      return out
    } catch { return nil } // the probe answers without it
  }

  /// Where it lies, for the hash. Nothing for an icon of a place that hides, which may come out between two looks: `find` holds it against the snap.
  private func place(of e: Element, _ front: Front) -> [Json] { front.hides(e.role) ? [] : [rect(shownFrame(e) ?? .zero)] }

  /// Changes the window that the last look judged.
  func windowStep(check: @escaping () throws -> Void) throws -> WindowStep {
    guard let front = judgedIn else { throw changed }
    lock.withLock { thing = nil; dockMenu = nil; closing = [] }
    return WindowStep(front.window, id: front.id, pid: front.host, world.places, check: check)
  }
  /// Answers the Open or Save window that the last look judged.
  func panelStep(send: @escaping PanelStep.Send, still: @escaping () throws -> Void, check: @escaping () throws -> Void) throws -> PanelStep {
    guard let front = judgedIn else { throw changed }
    return try PanelStep(front.window, id: front.id, pid: front.host, world.places, send: send, still: still, check: check)
  }

  private func under(_ snap: Kept, _ front: Front) -> Below {
    let all = windows()
    return Below(hit: { [self] p in
      guard let el = try top(p, snap, front, all) else { throw changed }
      return el
    }, up: rolesUp)
  }

  /// The quick look right before a press or a key: still what the last full look judged? It walks through nothing, since a slow
  /// look would leave time for a change after it. During a drag the dragged picture lies under the pointer, so only app and window count.
  /// So it is for a key that is pressed again (`dragging` then too), since a Tab gives the keyboard on; but never to a password field.
  /// `at`: where the next line of a drawing starts.
  func still(_ act: Act, dragging: Bool, at start: CGPoint? = nil) throws {
    guard let snap = known(act.snap) else { throw changed }
    let front = try Front(pin, on)
    // The folder sheet of an Open or Save window has the keyboard and a number of its own while it hangs on it.
    let onPanel = try act.verb == .file && judgedIn.map { was in try was.id == snap.windowId && answered { isSheet(front, on: was, world.places) } } == true
    guard front.pid == snap.pid, onPanel || front.id == snap.windowId && near(front.frame, snap.frame) else { throw changed }
    if !dragging {
      let (was, dock, count) = lock.withLock { (thing, dockMenu, forgotten) }, next = MenuThing.after(was, act, on: judged.e, url: judged.url, in: front)
      let nextDock = DockMenu.after(dock, act, on: judged.e, in: front)
      // An icon in the menu bar belongs to another program than its place, and so does its menu.
      let menus = menusClosed(by: act, on: judged.e, of: [front.host] + (target.map { [axPid($0)] } ?? []))
      lock.withLock { thing = count == forgotten ? next : nil; dockMenu = count == forgotten ? nextDock : nil; closing = count == forgotten ? menus : [] }
    }
    let gets = newestKeys(behind: pin != nil, chromeLike: { world.whole.isChromeLike(front.pid) }, refresh: { refresh(front.pid, window: front.frame) }) { keys(front) }
    let again = dragging && act.verb == .key
    let focus = again ? try keyAgain(gets, was: judged.keyed, isIn: { el in ancestors(el, max: 200).contains { CFEqual($0, front.window) } }, isKeyWindow: { pin == nil || isKeyWindow(front) }, says: saysFocused,
                                     inPage: { focusedInPage(front.window) }) : element(gets)
    do { if try secureInputOn() || isSecret([focus ?? (again ? nil : judged.keyed?.el)]) { throw passwordField } } catch let e as Refused where dragging && !again && e.code == .helper {} // no key goes out
    if let end = snap.drop, act.verb == .drag { try stillEnd(end, dragging: dragging) }
    if dragging, !again {
      if act.verb == .scroll, let start { try noneOver(start, snap) } // what is scrolled moves, the pointer does not
      return
    }
    if act.verb == .choose {
      guard let was = judged.command, let e = Element(was.el), e.title == clean(was.title), e.enabled == was.enabled else { throw changed }
      return
    }
    if act.verb == .file { return } // the keyboard goes from field to field in it, and Panel.swift looks at each
    guard act.at != nil || start != nil else {
      guard again || judged.keyed.map({ $0.stands(gets, says: saysFocused) }) ?? (focus == nil && (pin == nil || isKeyWindow(front))) else { throw changed }
      // The same menu item can turn into another command, as "Undo Typing" into "Undo Delete". In front, the keys themselves go out.
      if pin != nil, let was = judged.command { guard let e = Element(was.el), e.title == was.title, e.enabled == was.enabled else { throw changed } }
      return
    }
    // The same element can get another name or place, as a button that turns from "Cancel" into "Delete".
    guard let was = judged.e, let e = front.reading().read(was.el), case let part = shown(e), front.isAt(part(e.frame ?? .zero), part(was.frame ?? .zero), role: e.role, snap.displays), judged.called.unchanged(e, since: was) else { throw changed }
    if let start, act.goal != nil {
      try noneOver(start, snap)
      let below = try hit(start)
      guard ancestors(below).contains(where: { CFEqual($0, was.el) }) else { throw changed }
      return
    }
    if let start {
      // Not only a part of the canvas, as for a click: a toolbar may have come up on it with the last line.
      let below = self.under(snap, front)
      guard below.blocker(try below.hit(start), on: was.el) == nil else { throw changed }
      return
    }
    guard let point = judged.point else { return } // hidden: only a press through Accessibility comes here, which needs no point
    try noneOver(point, snap)
    let under = try hit(point)
    guard same(under, judged.hit) || reached(was.el, by: under, around: [], parts: act.countsParts) == .itself else { throw changed }
  }

  /// Whether the end of a drag is still where it was judged, while the drag waits over it.
  func waits() throws {
    guard let was = judged.drop, let e = Element(was.el), case let part = shown(e), near(part(e.frame ?? .zero), part(was.frame ?? .zero)) else { throw changed }
  }

  /// Reads anew each time what `settle` compares, in so many seconds; nil while there is no window in front or a menu of `closing`
  /// is still there. Each `settle` begins with this and takes them along, so the next one does not wait for them again. The trial gives a made-up one.
  func calm() -> (Double) -> Calm? {
    var menus = lock.withLock { () -> Set<CGWindowID> in defer { closing = [] }; return closing }
    return { [self] seconds in
      if !menus.isEmpty { menus.formIntersection(windows().map(\.id)) }
      guard menus.isEmpty, let front = try? Front(pin, on) else { return nil }
      if front.zone != nil { return Calm(windowId: front.id, title: front.title, focus: element(keys(front)), picture: nil) }
      let picture: Tiles?
      do { picture = try glance(front.id, seconds) }
      catch let e as Refused where e.code == .permission { picture = nil }
      catch { return nil } // busy or too slow says nothing about the window
      return Calm(windowId: front.id, title: front.title, focus: element(keys(front)), picture: picture)
    }
  }

  // MARK: the result of a step

  /// What was judged last: what gets pressed, or what has the keys.
  var target: AXUIElement? { judged.e?.el ?? judged.keyed?.el }
  /// Reads back what this step is to reach; nil when it has no value, and is done once it went out. Only for what was judged last.
  /// `on`: what a click is to leave a box at.
  func readBack(_ act: Act, on: Bool?) -> ReadBack? {
    let want: ReadBack.Want
    switch act.verb {
    case .fill: want = .text(act.text)
    case .set, .select: guard let goal = act.goal else { return nil }; want = .goal(goal)
    case .click: guard let on else { return nil }; want = .on(on)
    default: return nil
    }
    // A Chrome-like program behind others tells its newest state only when it is asked what lies at a point.
    let front = pin == nil ? nil : judgedIn.flatMap { world.whole.isChromeLike($0.pid) ? $0 : nil }
    return ReadBack(want, of: target) { if let front { refresh(front.pid, window: front.frame) } }
  }

  // MARK: fill

  /// Whether the field that was judged, or something in it, has the keyboard. Throws for a password field, also when it became one by the click.
  func inField(_ act: Act) throws -> Bool {
    guard let snap = known(act.snap), let field = judged.e else { throw changed }
    let front = try Front(pin, on)
    guard front.pid == snap.pid, front.id == snap.windowId, near(front.frame, snap.frame) else { throw changed }
    try prepare(front)
    let gets = keys(front), focus = element(gets)
    if try secureInputOn() || isSecret([focus, field.el]) { throw passwordField }
    if case .page = gets { return saysFocused(field.el) }
    return focus.map { ancestors($0).contains { CFEqual($0, field.el) } } ?? false
  }

  // MARK: behind other windows

  /// The window of a running program that a list is to work in.
  func window(of name: String) throws -> Pin { try windowOf(program: name) }
  /// What was judged last, for the engine. For the same element as `before` nothing is asked but the command, so nothing takes time.
  func aim(_ before: Aim?) throws -> Aim {
    guard let front = judgedIn, let el = target else { throw changed }
    if var before, before.window == front.id, CFEqual(before.el, el) { before.command = judged.command; return before }
    let drawn = roleOf(el), role = drawn == kAXTextFieldRole ? Element(el)?.role ?? drawn : drawn // the name of a file is pressed as the row it is told as
    guard axFrame(el) != nil || role == kAXMenuItemRole else { throw changed } // an item of a closed menu has no place
    return Aim(pid: front.host, window: front.id, role: role, web: CFEqual(el, front.window) ? hasPage(el) : rolesUp(el).contains { $0.role == "AXWebArea" }, el: el, command: judged.command,
               menus: { openMenus(of: front.host, in: windows(), focus: front.keysOf) })
  }
  /// Whether a window shows a web page, which may use a shortcut itself. `orUnread`: also true when not all of it was looked through.
  private func hasPage(_ window: AXUIElement, orUnread: Bool = false) -> Bool {
    var hit = false
    let whole = walk([window], limit: 400, ms: 150) { hit = $0.role == "AXWebArea"; return !hit }
    return hit || (orUnread && !whole)
  }
  /// The engine gave this field the keyboard.
  func went(into field: Aim) { entered = field }

  // MARK: finding and describing

  /// Who gets the keys: in front whatever macOS names. It says nothing of a panel.
  private func keys(_ front: Front) -> Keys { front.keysOf.map { whoGetsKeys(of: $0, in: front.window) } ?? focused().map(Keys.element) ?? .nobody }
  /// Whether the program sends its keys to this window.
  private func isKeyWindow(_ front: Front) -> Bool { axElement(axValue(front.root, kAXFocusedWindowAttribute)).map { CFEqual($0, front.window) } == true }
  private func element(_ keys: Keys) -> AXUIElement? { if case let .element(el) = keys { return el }; return nil }
  private func same(_ a: AXUIElement?, _ b: AXUIElement?) -> Bool { if let a, let b { return CFEqual(a, b) }; return a == nil && b == nil }
  private func hit(_ p: CGPoint) throws -> AXUIElement {
    #if CM_TRIAL
    if let madeUp { guard let hit = madeUp.hit(p) else { throw changed }; return hit }
    #endif
    var ref: AXUIElement?
    guard AXUIElementCopyElementAtPosition(pin.map { AXUIElementCreateApplication($0.pid) } ?? AXUIElementCreateSystemWide(), Float(p.x), Float(p.y), &ref) == .success, let hit = ref else { throw changed }
    return hit
  }
  /// No window that agents may not touch lies over this point of the target's window. Over a pinned one it may: nothing we send goes through it.
  private func noneOver(_ p: CGPoint, _ snap: Kept, _ all: [Win] = windows()) throws {
    if pin != nil { return }
    let lowest = on?.zone?.layer ?? .min
    for w in all { // front to back
      // In a place of macOS nothing tells that it is there.
      if w.layer >= lowest, w.frame.contains(p) && isNever(pid: w.pid, owner: w.owner, title: w.title) { throw on?.zone == nil ? underOther : changed }
      if w.id == snap.windowId { break }
    }
  }
  /// Whether it is part of what a step works in.
  private func isIn(_ front: Front, _ el: AXUIElement) -> Bool { front.zone == nil ? owner(of: el) == front.host : front.holds(el) }

  /// The program whose window an element is in. Web pages live in a helper process of the browser, so the element's own pid will not do.
  private func owner(of el: AXUIElement) -> pid_t {
    if let w = axElement(axValue(el, kAXWindowAttribute)) ?? axElement(axValue(el, kAXTopLevelUIElementAttribute)) { return axPid(w) }
    return axPid(ancestors(el).last ?? el)
  }

  /// What a press here would reach; nil when that is nothing of the program in front.
  private func top(_ p: CGPoint, _ snap: Kept, _ front: Front, _ all: [Win] = windows()) throws -> AXUIElement? {
    guard snap.displays.contains(where: { $0.frame.contains(p) }) else { return nil }
    try noneOver(p, snap, all)
    guard let hit = try? hit(p), isIn(front, hit) else { return nil }
    return hit
  }

  /// Whether a press at one of these points would go to another program, whose window lies over the one in front. A window that lets clicks through,
  /// such as the one the Dock keeps over the whole screen, is not named at the point. From behind nothing lies over it.
  private func isUnderOther(_ points: [CGPoint], _ front: Front) -> Bool {
    guard pin == nil, front.zone == nil else { return false }
    let over = windows().prefix { $0.id != front.id }.filter { $0.pid != front.host }
    return points.contains { p in over.contains { $0.frame.contains(p) } && (try? hit(p)).map { !isIn(front, $0) } == true }
  }

  /// Where on the element a press reaches it; nil when something else covers it everywhere we try. `parts` as in `lies`.
  private func reach(_ el: AXUIElement, _ frame: CGRect, _ snap: Kept, _ front: Front, parts: Bool = false) throws -> CGPoint? {
    try reach(el, frame, parts: parts) { try top($0, snap, front) }
  }
  private func reach(_ el: AXUIElement, _ frame: CGRect, parts: Bool = false, top: (CGPoint) throws -> AXUIElement?) throws -> CGPoint? {
    // macOS may name a part of the element we want, or the group it is in. Anything else covers it there.
    let around = ancestors(el), role = roleOf(el)
    func under(_ hit: AXUIElement) -> Under { reached(el, by: hit, around: around, parts: parts) }
    guard let point = try pressPoint(frame, role: role, { try top($0).map(under) ?? .other }) else { return nil }
    guard pressable.contains(role), let window = around.first(where: { roleOf($0) == kAXWindowRole }), let hit = try top(point), CFEqual(hit, window) else { return point }
    // Only the window shows there. In a page that says nothing, and one point where the control itself lies is enough.
    guard around.count > 1, !around.contains(where: { roleOf($0) == "AXWebArea" }), try !(pressPoints(frame) + corners(frame)).contains(where: { try top($0).map(under) == .itself }) else { return point }
    let late = Late.count, isUnder = isCovered(el, in: around[1], of: window, read: axValue) { other in
      guard let f = axFrame(other), !f.isEmpty, let hit = (try? top(CGPoint(x: f.midX, y: f.midY))) ?? nil else { return false }
      return ancestors(hit).contains { CFEqual($0, other) }
    }
    return isUnder && Late.count == late ? nil : point
  }
  /// Whether a plain click in front has to go through Accessibility, as the place of the triangle is not known: some programs call the whole line of a part
  /// that opens the triangle, with room before it, and only the triangle itself takes a click. In a page all of the line takes it.
  func hidesTriangle(_ act: Act) -> Bool {
    guard act.isPlainClick, case let .ref(i)? = act.at, let snap = known(act.snap), snap.nodes.indices.contains(i), snap.nodes[i].role == kAXDisclosureTriangleRole else { return false }
    let el = snap.nodes[i].el
    guard let f = axFrame(el), f.width >= 2 * f.height, BehindCalls.macOS.actions(el)?.contains(kAXPressAction) == true else { return false }
    return !rolesUp(el).contains { $0.role == "AXWebArea" }
  }
  private func roleOf(_ el: AXUIElement) -> String { axValue(el, kAXRoleAttribute) as? String ?? "" }
  private func reached(_ el: AXUIElement, by hit: AXUIElement, around: [AXUIElement], parts: Bool) -> Under {
    lies(ancestors(hit), on: el, around: around, parts: parts, role: roleOf) { inner in
      guard pressable.contains(roleOf(el)), let a = Element(inner)?.name(), let b = Element(el)?.name() else { return false }
      return !a.isEmpty && plainName(a) == plainName(b)
    }
  }

  private func find(_ place: Place, _ snap: Kept, _ front: Front, parts: Bool = false) throws -> (e: Element, under: AXUIElement?, point: CGPoint?, secure: Bool, called: Called) {
    let point: CGPoint
    switch place {
    case let .ref(i):
      guard i < snap.nodes.count else { throw bad("There is no element \(i) in this picture.") }
      let n = snap.nodes[i]
      let read = front.reading().read
      guard let e = read(n.el), case let part = shown(e), let f = e.frame.map(part), e.role == n.role, front.isAt(f, part(n.frame), role: e.role, snap.displays), n.called.stands(e) else { throw changed }
      if front.isHidden(f, role: e.role, snap.displays) { return (e, nil, nil, e.secure, n.called) }
      guard let place = try reach(n.el, f, snap, front, parts: parts) else {
        // `find` reached it a moment ago: what lies over it now came since, and the step is looked for anew.
        throw lock.withLock { found?.id == snap.id } ? changed : isUnderOther(pressPoints(f, role: e.role), front) ? underOther : covered
      }
      guard let hit = try top(place, snap, front), let under = Element(hit), let e = read(n.el) else { throw changed }
      return (e, hit, place, e.secure || under.secure, n.called)
    case let .px(x, y):
      guard let (image, scene) = snap.picture else { throw bad("This look at the screen has no picture; use an element number.") }
      point = try pixelPoint(x, y, picture: CGSize(width: image.width, height: image.height), of: scene.area)
      // Only what the picture shows there: not what lies beside a menu, nor under one that has closed since.
      let all = windows()
      guard let drawn = scene.window(at: point), all.contains(where: { $0.id == drawn.id && near($0.frame, drawn.frame) }) else { throw changed }
      guard !scene.isCovered(point, in: all) else { throw covered }
    }
    guard let hit = try top(point, snap, front), let under = Element(hit) else { throw isUnderOther([point], front) ? underOther : changed }
    let up = ancestors(hit)
    // The picture or label of a button is under the pointer; the button is what gets pressed.
    let button = pressable.contains(under.role) ? nil : up.dropFirst().prefix(5).lazy.compactMap(Element.init).first { pressable.contains($0.role) }
    return (button ?? under, hit, point, under.secure, Called())
  }

  /// `Target` in desktop.types.ts.
  private func target(_ e: Element, _ front: Front, secure: Bool, called: Called = Called()) throws -> Json {
    let finder = front.bundleId == "com.apple.finder" && ["trash", "bin", "tong sampah", "sampah"].contains(front.title.lowercased())
    let name = try called.judged(e), (row, context) = self.context(e.el, name, front)
    var out: Json = ["role": e.role, "subrole": e.subrole, "name": name, "help": called.help(e), "row": row, "context": context, "secure": secure, "trash": e.trash || finder]
    if front.zone != nil || front.owner?.bundleId == spotlightId || saysLittle(name), let id = axValue(e.el, kAXIdentifierAttribute) as? String, !id.isEmpty { out["id"] = clean(id) }
    return out
  }

  /// No word at all, or only that something stops (`isBareStop` in desktop.words.ts): then the id may tell what it does.
  private func saysLittle(_ name: String) -> Bool {
    ["", "stop", "berhenti", "hentikan"].contains(name.precomposedStringWithCompatibilityMapping.filter(\.isLetter).lowercased())
  }

  /// The words around it: of its own row first, then of its dialog when it is in one, else of the group it sits in. "OK" means nothing without them.
  private func context(_ el: AXUIElement, _ name: String, _ front: Front) -> (row: [String], all: [String]) {
    // All of a program is not around an icon: its windows lie there too.
    let up = ancestors(el).filter { front.zone == nil || !CFEqual($0, front.root) && roleOf($0) != kAXApplicationRole }, roles = up.map(roleOf)
    let dialogs: Set<String> = [kAXDialogSubrole, kAXSystemDialogSubrole, "AXApplicationDialog", "AXApplicationAlertDialog", "AXApplicationAlert"]
    let dialog = up.indices.first { roles[$0] == kAXSheetRole || dialogs.contains(axValue(up[$0], kAXSubroleAttribute) as? String ?? "") }
    let root = dialog.map { up[$0] } ?? (up.count > 3 ? up[3] : up.last ?? el)
    // The other rows of a long list say nothing about it and change by themselves, as processes do. In a dialog they may be what it asks about, and a page may lie in rows.
    let aside = dialog == nil && !roles.contains("AXWebArea")
    var list: (el: AXUIElement, long: Bool)?
    func another(_ e: Element) -> Bool {
      guard aside, e.role == kAXRowRole, !up.contains(where: { CFEqual($0, e.el) }), let of = axElement(axValue(e.el, kAXParentAttribute)) else { return false }
      if list.map({ CFEqual($0.el, of) }) != true { list = (of, axElements(axValue(of, kAXRowsAttribute)).count > 12) }
      return list!.long
    }
    func texts(_ of: AXUIElement, limit: Int, ms: UInt64, _ more: (String) -> Bool) {
      walk([of], limit: limit, ms: ms, past: another) { let s = $0.label; return s.isEmpty || more(s) }
    }
    // A dialog inside of a row is what counts, not the row around it.
    let row = ownRow(Array(roles.prefix(dialog ?? roles.count)), own: name) { i in
      var words: [String] = []
      texts(up[i], limit: 60, ms: 60) { words.append($0); return words.count < rowWords }
      return words
    }
    var words = row + [front.title]
    texts(root, limit: 200, ms: 200) { if !row.contains($0) { words.append($0) }; return words.count < 13 }
    return (row, words.filter { !$0.isEmpty })
  }

  /// What Enter would press. Nil: we do not know, so the owner is asked.
  private func defaultButton(_ front: Front, _ focus: AXUIElement?) -> String? {
    let sheet = focus.map { ancestors($0) }?.first { axValue($0, kAXRoleAttribute) as? String == kAXSheetRole }
    let name = pressedByEnter(in: sheet ?? front.window, world.places).flatMap(Element.init)?.name() ?? ""
    return name.isEmpty ? nil : name
  }

  /// The menu item of a shortcut. Nil: none, or one without a title, so the owner is asked.
  private func command(_ act: Act, _ front: Front) -> Command? {
    // A panel has the keys, and the menus are those of the program under it.
    guard front.owner == nil, let c = act.chord, !c.flags.isDisjoint(with: [.maskCommand, .maskControl, .maskAlternate]), let bar = axElement(axValue(front.root, kAXMenuBarAttribute)) else { return nil }
    var found: (e: Element, keys: MenuKeys)?, apple: Set<AXUIElement> = [] // what lies in the first menu
    let whole = walk([bar], limit: 3000, ms: 900) { e in
      if e.el == bar { apple = Set(e.kids.prefix(1)) } else if apple.contains(e.el) { apple.formUnion(e.kids) }
      if e.role == kAXMenuItemRole, let keys = MenuKeys(e), keys.counts(for: c, after: found?.keys) { found = (e, keys) }
      return found?.keys.enabled != true
    }
    // Halfway through the menus, one that is switched off says nothing: a switched-on one may follow.
    guard let (e, keys) = found, !e.title.isEmpty, whole || keys.enabled else { return nil }
    return Command(el: e.el, title: e.title, enabled: e.enabled, ofMacOS: apple.contains(e.el))
  }
}
