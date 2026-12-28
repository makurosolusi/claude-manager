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
private let changed = Refused(.changed, "The screen changed.")

/// `Probe.spot`: the same element at the same place of the same window has the same one in every look, wherever the window is.
func spotOf(window: CGWindowID, _ inside: CGRect, role: String, subrole: String, frame: CGRect?) -> String {
  let f = frame.map { [$0.minX - inside.minX, $0.minY - inside.minY, $0.width, $0.height].map { "\(($0 * 2).rounded() + 0)" } } ?? [] // halves, since a sum can be a hair off; + 0 turns -0 into 0
  let all = ([String(window), role, subrole] + f).joined(separator: "\n")
  return SHA256.hash(data: Data(all.utf8)).prefix(8).map { String(format: "%02x", $0) }.joined()
}

/// `Probe.hash`: the target itself with the words of its row and, in `place`, where it was judged. `Probe.around`: the window's title and
/// `context`, which often change by themselves. The crop is only a picture, and a browser goes on completing an address by itself: both are in neither.
func hashesOf(_ probe: Json, _ place: Json) throws -> (hash: String, around: String) {
  let title = probe["title"] as? String ?? ""
  var seen = probe, around: Json = ["title": title]
  seen["crop"] = nil; seen["title"] = nil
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

/// `Node` in src/desktop/desktop.types.ts.
private func node(_ ref: Int, role: String, name: String, frame: CGRect, secure: Bool, on: Any?, enabled: Bool) -> Json {
  var out: Json = ["ref": ref, "role": role, "name": name, "frame": rect(frame), "secure": secure]
  if let on { out["on"] = on }
  if !enabled { out["enabled"] = false }
  return out
}

class Eyes {
  private struct Kept {
    let id: String, pid: pid_t, windowId: CGWindowID, frame: CGRect, displays: [Display], nodes: [(el: AXUIElement, role: String, name: String, frame: CGRect)]
    /// `picture` is what the agent got; `whole` shows all of the window, also when the agent got a part.
    var picture: Shot?, whole: Shot?
  }
  /// What the last full look judged. `hit` is what macOS named at the point, `e` what gets pressed; for keys only `focus` counts.
  private struct Judged { var hit: AXUIElement?, e: Element?, point = CGPoint.zero, focus: AXUIElement? }
  private let camera: Camera, fields = SecureFields(), lock = NSLock()
  /// The agent's own look and the last one of `find`, each with its own id. What forgets one forgets both.
  private var kept: Kept?, found: Kept?, judged = Judged() // the second one belongs to the work queue
  init(_ camera: Camera) { self.camera = camera }

  /// The owner moved or stopped us: the agent must look again.
  func forget() { lock.lock(); kept = nil; found = nil; lock.unlock() }
  private func known(_ id: String) -> Kept? { lock.lock(); defer { lock.unlock() }; return [kept, found].compactMap { $0 }.first { $0.id == id } }
  func knows(_ id: String) -> Bool { known(id) != nil }

  // MARK: see

  /// `zoom`: only a part of an earlier look, larger. Everything must still be where that look saw it.
  func see(image: Bool, zoom: Zoom? = nil) throws -> Json {
    let was = try zoom.map { z in
      guard let old = known(z.snap), old.picture != nil else { throw Refused(.seeFirst, "This picture is not the newest one.") }
      return old
    }
    let front = try Front(), displays = Display.all()
    guard let display = Display.of(front.frame, in: displays) else { throw Refused(.locked, "No display is on.") }
    let scene = { Scene(front.id, frame: front.frame, display: display.frame, all: windows()) }
    if let was {
      guard front.pid == was.pid, front.id == was.windowId, near(front.frame, was.frame), displays == was.displays else { throw changed }
    }
    let part = try zoom.flatMap { z in
      try was?.picture.map { try z.frame(picture: CGSize(width: $0.image.width, height: $0.image.height), of: $0.scene.area, scale: CGFloat(display.pxW) / display.frame.width) }
    }
    var controls: [(e: Element, name: String)] = [], labels: [(e: Element, name: String)] = []
    let menu = openMenu()
    walk((menu.map { [$0] } ?? []) + [front.window], limit: 2500, ms: 1200, within: part ?? scene().area) { e in
      guard let f = e.frame, f.width > 1, f.height > 1 else { return true }
      if pressable.contains(e.role) || e.secure || [kAXTextFieldRole, kAXTextAreaRole].contains(e.role) {
        if controls.count < nodesMax { controls.append((e, e.name())) }
      } else if [kAXStaticTextRole, kAXRowRole, kAXImageRole].contains(e.role), labels.count < nodesMax { let n = e.name(); if !n.isEmpty { labels.append((e, n)) } }
      return controls.count < nodesMax
    }
    let picked = Array((controls + labels).prefix(nodesMax))
    var snap = Kept(id: UUID().uuidString.lowercased(), pid: front.pid, windowId: front.id, frame: front.frame, displays: displays,
                    nodes: picked.map { ($0.e.el, $0.e.role, $0.name, $0.e.frame ?? .zero) })
    var out: Json = ["id": snap.id, "app": front.app, "bundleId": front.bundleId, "windowId": Int(front.id), "title": front.title, "display": display.json,
                     "nodes": picked.enumerated().map { i, n in node(i, role: n.e.role, name: n.name, frame: n.e.frame ?? .zero, secure: n.e.secure, on: n.e.on, enabled: n.e.enabled) }]
    if image {
      let secret = { [fields] (area: CGRect) -> [CGRect]? in fields.search([front.pid], within: area); return fields.frames(secureInput: secureInputOn()) }
      let shots = try camera.window(front.id, on: display.id, part: part, scene: scene, black: secret), picture = shots.part ?? shots.whole
      let after = try Front()
      guard after.id == front.id, near(after.frame, front.frame) else { throw changed } // else pixels would point elsewhere
      // A menu that closed or opened since: the agent chose the part by what is gone.
      if let old = was?.whole { guard old.scene.same(shots.whole.scene) else { throw changed } }
      snap.picture = picture; snap.whole = shots.whole
      out["view"] = ["frame": rect(picture.scene.area), "px": [picture.image.width, picture.image.height]] as Json
      out["image"] = try jpeg(picture.image, quality: 0.8).base64EncodedString()
    }
    lock.lock(); kept = snap; lock.unlock()
    return out
  }

  /// The program and window in front, without a look into it.
  func front() throws -> Json {
    let f = try Front()
    return ["pid": Int(f.pid), "app": f.app, "bundleId": f.bundleId, "title": f.title, "windowId": Int(f.id)]
  }

  // MARK: find

  /// What `find` looks through; the trial gives a made-up one.
  func sight() -> Sight { ScreenSight { [unowned self] seen, place in
    guard let front = try? Front(), front.id == place.windowId else { return false }
    let snap = Kept(id: "", pid: front.pid, windowId: front.id, frame: front.frame, displays: Display.all(), nodes: [])
    // A window agents may not touch covers it like any other.
    return ((try? reach(seen.el, seen.frame, snap, front)) ?? nil) != nil
  } }

  /// The elements with these names, as a look of its own; `{}` when something was to be gone and is.
  func find(_ wish: Wish, check: @escaping () throws -> Void) throws -> Json {
    guard let (place, hits) = try search(wish, sight(), check: check) else { return [:] }
    let snap = Kept(id: UUID().uuidString.lowercased(), pid: place.pid, windowId: place.windowId, frame: place.frame, displays: Display.all(),
                    nodes: hits.map { ($0.el, $0.role, $0.name, $0.frame) })
    // The brake is asked under the lock: what stops us also forgets, and it must not come between the two.
    lock.lock(); defer { lock.unlock() }
    try check()
    found = snap
    let nodes = hits.enumerated().map { i, h in node(i, role: h.role, name: h.name, frame: h.frame, secure: h.secure, on: h.on, enabled: h.enabled) }
    return ["snap": ["id": snap.id, "nodes": nodes] as Json, "bundleId": place.bundleId]
  }

  // MARK: probe

  /// `crop`: with a picture of the target, for a question to the owner. The hash is the same without it.
  func look(_ act: Act, crop: Bool = false) throws -> Look {
    guard let snap = known(act.snap) else { throw Refused(.seeFirst, "This picture is not the newest one.") }
    let front = try Front()
    guard front.pid == snap.pid, front.id == snap.windowId, near(front.frame, snap.frame), Display.all() == snap.displays else { throw changed }

    var json: Json = ["pid": Int(front.pid), "app": front.app, "bundleId": front.bundleId, "title": front.title]
    var places: [Json] = [], secure = secureInputOn(), at: CGPoint?, to: CGPoint?
    let focus = focused().flatMap(Element.init)
    if focus?.secure == true { secure = true }

    judged = Judged(focus: focus?.el)
    var main = focus, lines: [[CGPoint]] = []
    if act.verb == .draw {
      let given = try act.at.map { try find($0, snap, front) }
      lines = try onScreen(act.lines, given?.e.frame, picture: snap.picture.map { (CGSize(width: $0.image.width, height: $0.image.height), $0.scene.area) })
      guard let e = Element(try ground(lines, window: front.frame, bundleId: front.bundleId, given: given?.e.el, under(snap, front))) else { throw changed }
      judged = Judged(hit: e.el, e: e, point: lines[0][0]); main = e
      at = lines[0][0]; secure = secure || e.secure
      json["target"] = target(e, front, secure: secure)
      places = [rect(e.frame ?? .zero), rect(CGRect(origin: lines[0][0], size: .zero))]
      if crop, let crop = snap.whole.flatMap({ cropped($0.image, around: (e.frame ?? .zero).intersection($0.scene.area), point: lines[0][0], area: $0.scene.area) }) { json["crop"] = crop }
    } else if let p = act.at {
      var hit = try find(p, snap, front)
      if act.verb == .fill {
        let up = ancestors(hit.e.el, max: 6)
        if let i = try fieldAt(up.map(roleOf)), i > 0 {
          guard let field = Element(up[i]) else { throw changed }
          hit.e = field; hit.secure = hit.secure || field.secure
        }
      }
      judged = Judged(hit: hit.under, e: hit.e, point: hit.point); main = hit.e
      at = hit.point; secure = secure || hit.secure
      json["target"] = target(hit.e, front, secure: secure); places.append(rect(hit.e.frame ?? .zero))
      if let q = act.to {
        let drop = try find(q, snap, front)
        to = drop.point; secure = secure || drop.secure
        json["to"] = target(drop.e, front, secure: drop.secure); places.append(rect(drop.e.frame ?? .zero))
      }
      if crop, let crop = snap.whole.flatMap({ cropped($0.image, around: (hit.e.frame ?? .zero).intersection($0.scene.area), point: hit.point, area: $0.scene.area) }) { json["crop"] = crop }
      // The full look right before the press must have found the same place, not only the same element.
      places += [at, to].compactMap { $0 }.map { rect(CGRect(origin: $0, size: .zero)) }
    } else {
      // Keys go to the focused element, which must belong to the window in front (Spotlight, for one, takes them away from it).
      if let f = focus { guard owner(of: f.el) == front.pid else { throw changed } }
      json["target"] = focus.map { target($0, front, secure: secure) }
        ?? ["role": "", "subrole": "", "name": "", "help": "", "row": [], "context": [front.title], "secure": secure, "trash": false]
      places.append(rect(focus?.frame ?? .zero))
    }
    // The keys of a `fill` go to its field, which has no focus yet.
    if (act.at == nil && act.verb != .draw) || act.verb == .fill {
      json["effect"] = effect(act, front, main?.el) ?? NSNull()
      if act.pressesEnter, let f = main {
        let up = ancestors(f.el, max: 200).dropFirst().map { axValue($0, kAXRoleAttribute) as? String ?? "" }
        let field = enterField(role: f.role, up: up, secure: secure) { axValue(f.el, kAXValueAttribute) as? String ?? "" }
        if let field { json["enterIn"] = ["web": field.web, "text": field.text] as Json }
      }
    }

    if let on = main?.on { json["on"] = on }
    if main?.enabled == false { json["enabled"] = false }

    let (hash, around) = try hashesOf(json, ["snap": snap.id, "act": act.raw, "places": places, "window": Int(front.id)])
    json["hash"] = hash; json["around"] = around
    json["spot"] = spotOf(window: front.id, front.frame, role: main?.role ?? "", subrole: main?.subrole ?? "", frame: main?.frame)
    return Look(hash: hash, around: around, json: json, secure: secure, at: at, to: to, lines: lines)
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
  /// `at`: where the next line of a drawing starts.
  func still(_ act: Act, dragging: Bool, at start: CGPoint? = nil) throws {
    guard let snap = known(act.snap) else { throw changed }
    let front = try Front()
    guard front.pid == snap.pid, front.id == snap.windowId, near(front.frame, snap.frame) else { throw changed }
    let focus = focused()
    if secureInputOn() || focus.flatMap({ axValue($0, kAXSubroleAttribute) as? String }) == kAXSecureTextFieldSubrole { throw Refused(.secure, "This is a password field.") }
    if dragging { return }
    guard act.at != nil || start != nil else { guard same(focus, judged.focus) else { throw changed }; return }
    // The same element can get another name or place, as a button that turns from "Cancel" into "Delete".
    guard let was = judged.e, let e = Element(was.el), near(e.frame ?? .zero, was.frame ?? .zero),
          [e.role, e.subrole, e.title, e.about] == [was.role, was.subrole, was.title, was.about] else { throw changed }
    if let start {
      // Not only a part of the canvas, as for a click: a toolbar may have come up on it with the last line.
      let below = self.under(snap, front)
      guard below.blocker(try below.hit(start), on: was.el) == nil else { throw changed }
      return
    }
    try noneOver(judged.point, snap)
    let under = try hit(judged.point)
    guard same(under, judged.hit) || reached(was.el, by: under, around: []) == .itself else { throw changed }
  }

  /// Reads anew each time what `settle` compares, in so many seconds; nil while there is no window in front. The trial gives a made-up one.
  func calm() -> (Double) -> Calm? {
    let glance = camera.glance()
    return { seconds in
      guard let front = try? Front() else { return nil }
      do { return Calm(windowId: front.id, title: front.title, focus: focused(), picture: try glance(front.id, seconds)) }
      catch let e as Refused where e.code == .permission { return Calm(windowId: front.id, title: front.title, focus: focused(), picture: nil) }
      catch { return nil } // busy or too slow says nothing about the window
    }
  }

  // MARK: fill

  /// Whether the field that was judged, or something in it, has the keyboard. Throws for a password field, also when it became one by the click.
  func inField(_ act: Act) throws -> Bool {
    guard let snap = known(act.snap), let field = judged.e else { throw changed }
    let front = try Front()
    guard front.pid == snap.pid, front.id == snap.windowId, near(front.frame, snap.frame) else { throw changed }
    let focus = focused()
    if secureInputOn() || [focus, field.el].compactMap({ $0 }).contains(where: { axValue($0, kAXSubroleAttribute) as? String == kAXSecureTextFieldSubrole }) {
      throw Refused(.secure, "This is a password field.")
    }
    return focus.map { ancestors($0).contains { CFEqual($0, field.el) } } ?? false
  }
  /// What the field shows. Only `sameText` may see it: it goes into no answer, message or log.
  func shown() -> String? { judged.e.flatMap { axValue($0.el, kAXValueAttribute) as? String } }

  // MARK: finding and describing

  private func same(_ a: AXUIElement?, _ b: AXUIElement?) -> Bool { if let a, let b { return CFEqual(a, b) }; return a == nil && b == nil }
  private func hit(_ p: CGPoint) throws -> AXUIElement {
    var ref: AXUIElement?
    guard AXUIElementCopyElementAtPosition(AXUIElementCreateSystemWide(), Float(p.x), Float(p.y), &ref) == .success, let hit = ref else { throw changed }
    return hit
  }
  /// No window that agents may not touch lies over this point of the target's window.
  private func noneOver(_ p: CGPoint, _ snap: Kept, _ all: [Win] = windows()) throws {
    for w in all { // front to back
      if w.frame.contains(p) && isNever(pid: w.pid, owner: w.owner, title: w.title) { throw Refused(.never, "Agents may not touch this window.") }
      if w.id == snap.windowId { break }
    }
  }

  /// The program whose window an element is in. Web pages live in a helper process of the browser, so the element's own pid will not do.
  private func owner(of el: AXUIElement) -> pid_t {
    if let w = axElement(axValue(el, kAXWindowAttribute)) ?? axElement(axValue(el, kAXTopLevelUIElementAttribute)) { return axPid(w) }
    return axPid(ancestors(el).last ?? el)
  }

  /// What a press here would reach; nil when that is nothing of the program in front.
  private func top(_ p: CGPoint, _ snap: Kept, _ front: Front, _ all: [Win] = windows()) throws -> AXUIElement? {
    guard snap.displays.contains(where: { $0.frame.contains(p) }) else { return nil }
    try noneOver(p, snap, all)
    guard let hit = try? hit(p), owner(of: hit) == front.pid else { return nil }
    return hit
  }

  /// Where on the element a press reaches it; nil when something else covers it everywhere we try.
  private func reach(_ el: AXUIElement, _ frame: CGRect, _ snap: Kept, _ front: Front) throws -> CGPoint? {
    // macOS may name a part of the element we want, or the group it is in. Anything else covers it there.
    let around = ancestors(el)
    return try firstPoint(pressPoints(frame)) { p in
      guard let hit = try top(p, snap, front) else { return .other }
      return reached(el, by: hit, around: around)
    }
  }
  private func roleOf(_ el: AXUIElement) -> String { axValue(el, kAXRoleAttribute) as? String ?? "" }
  private func reached(_ el: AXUIElement, by hit: AXUIElement, around: [AXUIElement]) -> Under {
    lies(ancestors(hit), on: el, around: around, role: roleOf) { inner in
      guard pressable.contains(roleOf(el)), let a = Element(inner)?.name(), let b = Element(el)?.name() else { return false }
      return !a.isEmpty && plainName(a) == plainName(b)
    }
  }

  private func find(_ place: Place, _ snap: Kept, _ front: Front) throws -> (e: Element, under: AXUIElement, point: CGPoint, secure: Bool) {
    let point: CGPoint
    switch place {
    case let .ref(i):
      guard i < snap.nodes.count else { throw bad("There is no element \(i) in this picture.") }
      let n = snap.nodes[i]
      guard let e = Element(n.el), let f = e.frame, e.role == n.role, near(f, n.frame), e.name() == n.name else { throw changed }
      guard let place = try reach(n.el, f, snap, front), let hit = try top(place, snap, front), let under = Element(hit), let e = Element(n.el) else { throw changed }
      return (e, hit, place, e.secure || under.secure)
    case let .px(x, y):
      guard let (image, scene) = snap.picture else { throw bad("This look at the screen has no picture; use an element number.") }
      point = try pixelPoint(x, y, picture: CGSize(width: image.width, height: image.height), of: scene.area)
      // Only what the picture shows there: not what lies beside a menu, nor under one that has closed since.
      guard let drawn = scene.window(at: point), windows().contains(where: { $0.id == drawn.id && near($0.frame, drawn.frame) }) else { throw changed }
    }
    guard let hit = try top(point, snap, front), let under = Element(hit) else { throw changed }
    let up = ancestors(hit)
    // The picture or label of a button is under the pointer; the button is what gets pressed.
    let button = pressable.contains(under.role) ? nil : up.dropFirst().prefix(5).lazy.compactMap(Element.init).first { pressable.contains($0.role) }
    return (button ?? under, hit, point, under.secure)
  }

  /// `Target` in desktop.types.ts.
  private func target(_ e: Element, _ front: Front, secure: Bool) -> Json {
    let finder = front.bundleId == "com.apple.finder" && ["trash", "bin", "tong sampah", "sampah"].contains(front.title.lowercased())
    let name = e.name(), (row, context) = self.context(e.el, name, front)
    return ["role": e.role, "subrole": e.subrole, "name": name, "help": e.help, "row": row, "context": context, "secure": secure, "trash": e.trash || finder]
  }

  /// The words around it: of its own row first, then of its dialog when it is in one, else of the group it sits in. "OK" means nothing without them.
  private func context(_ el: AXUIElement, _ name: String, _ front: Front) -> (row: [String], all: [String]) {
    let up = ancestors(el), roles = up.map { axValue($0, kAXRoleAttribute) as? String ?? "" }
    let dialogs: Set<String> = [kAXDialogSubrole, kAXSystemDialogSubrole, "AXApplicationDialog", "AXApplicationAlertDialog", "AXApplicationAlert"]
    let dialog = up.indices.first { roles[$0] == kAXSheetRole || dialogs.contains(axValue(up[$0], kAXSubroleAttribute) as? String ?? "") }
    let root = dialog.map { up[$0] } ?? (up.count > 3 ? up[3] : up.last ?? el)
    func texts(_ of: AXUIElement, limit: Int, ms: UInt64, _ more: (String) -> Bool) {
      walk([of], limit: limit, ms: ms) { let s = $0.label; return s.isEmpty || more(s) }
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

  /// What a key would do: the default button for Enter, the menu command for a shortcut. Nil: we do not know, so the owner is asked.
  private func effect(_ act: Act, _ front: Front, _ focus: AXUIElement?) -> String? {
    if act.pressesEnter {
      let sheet = focus.map { ancestors($0) }?.first { axValue($0, kAXRoleAttribute) as? String == kAXSheetRole }
      let button = (sheet.map { [$0] } ?? [front.window]).compactMap { axElement(axValue($0, kAXDefaultButtonAttribute)) }.first
      let name = button.flatMap(Element.init)?.name() ?? ""
      return name.isEmpty ? nil : name
    }
    guard let c = act.chord, !c.flags.isDisjoint(with: [.maskCommand, .maskControl, .maskAlternate]), let bar = axElement(axValue(front.root, kAXMenuBarAttribute)) else { return nil }
    // The Accessibility API counts Cmd as given: a set bit 3 means "without Cmd".
    let want = (c.flags.contains(.maskShift) ? 1 : 0) | (c.flags.contains(.maskAlternate) ? 2 : 0) | (c.flags.contains(.maskControl) ? 4 : 0) | (c.flags.contains(.maskCommand) ? 0 : 8)
    var found: String?
    walk([bar], limit: 3000, ms: 900) { e in
      guard e.role == kAXMenuItemRole, integer(axValue(e.el, kAXMenuItemCmdModifiersAttribute)) == want else { return true }
      let char = (axValue(e.el, kAXMenuItemCmdCharAttribute) as? String ?? "").lowercased()
      guard char == c.key || integer(axValue(e.el, kAXMenuItemCmdVirtualKeyAttribute)) == Int(c.code) else { return true }
      found = e.title
      return false
    }
    return found?.isEmpty == false ? found : nil
  }
}
