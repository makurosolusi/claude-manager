// `see` and `probe`: what is in front, what an action would touch, and whether that is still the same.
import AppKit
import CryptoKit

/// What an action would touch now. `json` is `Probe` in src/desktop/desktop.types.ts.
struct Look { let hash: String, json: Json, secure: Bool, at: CGPoint?, to: CGPoint? }

private let nodesMax = 64 // NODES_MAX
private let changed = Refused(.changed, "The screen changed.")

class Eyes {
  private struct Kept {
    let id: String, pid: pid_t, windowId: CGWindowID, frame: CGRect, displays: [Display], nodes: [(el: AXUIElement, role: String, name: String, frame: CGRect)]
    var image: CGImage?
  }
  private let camera: Camera, fields = SecureFields(), lock = NSLock()
  private var kept: Kept?
  init(_ camera: Camera) { self.camera = camera }

  /// The owner moved or stopped us: the agent must look again.
  func forget() { lock.lock(); kept = nil; lock.unlock() }

  // MARK: see

  func see(image: Bool) throws -> Json {
    let front = try Front(), displays = Display.all()
    guard let display = Display.of(front.frame, in: displays) else { throw Refused(.locked, "No display is on.") }
    var controls: [(e: Element, name: String)] = [], labels: [(e: Element, name: String)] = []
    // A context menu is not part of the window; it has the focus while it is open.
    let menu = focused().map { ancestors($0, max: 8) }?.last { axValue($0, kAXRoleAttribute) as? String == kAXMenuRole }
    walk((menu.map { [$0] } ?? []) + [front.window], limit: 2500, ms: 1200, within: front.frame) { e in
      guard let f = e.frame, f.width > 1, f.height > 1 else { return true }
      if pressable.contains(e.role) || e.secure || [kAXTextFieldRole, kAXTextAreaRole].contains(e.role) {
        if controls.count < nodesMax { controls.append((e, e.name())) }
      } else if e.isText || e.role == kAXRowRole, labels.count < nodesMax { let n = e.name(); if !n.isEmpty { labels.append((e, n)) } }
      return controls.count < nodesMax
    }
    let picked = Array((controls + labels).prefix(nodesMax))
    var snap = Kept(id: UUID().uuidString.lowercased(), pid: front.pid, windowId: front.id, frame: front.frame, displays: displays,
                    nodes: picked.map { ($0.e.el, $0.e.role, $0.name, $0.e.frame ?? .zero) })
    var out: Json = ["id": snap.id, "app": front.app, "bundleId": front.bundleId, "windowId": Int(front.id), "title": front.title, "display": display.json,
                     "nodes": picked.enumerated().map { i, n in ["ref": i, "role": n.e.role, "name": n.name, "frame": rect(n.e.frame ?? .zero), "secure": n.e.secure] as Json }]
    if image {
      let secret = { [fields] () -> [CGRect]? in fields.search([front.pid], within: front.frame); return fields.frames(secureInput: secureInputOn()) }
      let picture = try camera.window(front.id, frame: front.frame, black: secret)
      let after = try Front()
      guard after.id == front.id, near(after.frame, front.frame) else { throw changed } // else pixels would point elsewhere
      snap.image = picture
      out["image"] = try jpeg(picture, quality: 0.8).base64EncodedString()
    }
    lock.lock(); kept = snap; lock.unlock()
    return out
  }

  // MARK: probe

  func look(_ act: Act) throws -> Look {
    lock.lock(); let known = kept; lock.unlock()
    guard let snap = known, snap.id == act.snap else { throw Refused(.seeFirst, "This picture is not the newest one.") }
    let front = try Front()
    guard front.pid == snap.pid, front.id == snap.windowId, near(front.frame, snap.frame), Display.all() == snap.displays else { throw changed }

    var json: Json = ["pid": Int(front.pid), "app": front.app, "bundleId": front.bundleId, "title": front.title]
    var places: [Json] = [], secure = secureInputOn(), at: CGPoint?, to: CGPoint?
    let focus = focused().flatMap(Element.init)
    if focus?.secure == true { secure = true }

    if let p = act.at {
      let hit = try find(p, snap, front)
      at = hit.point; secure = secure || hit.secure
      json["target"] = target(hit.e, front, secure: secure); places.append(rect(hit.e.frame ?? .zero))
      if let q = act.to {
        let drop = try find(q, snap, front)
        to = drop.point; secure = secure || drop.secure
        json["to"] = target(drop.e, front, secure: drop.secure); places.append(rect(drop.e.frame ?? .zero))
      }
      if let crop = snap.image.flatMap({ cropped($0, around: (hit.e.frame ?? .zero).intersection(front.frame), point: hit.point, window: front.frame) }) { json["crop"] = crop }
    } else {
      // Keys go to the focused element, which must belong to the window in front (Spotlight, for one, takes them away from it).
      if let f = focus { guard owner(of: f.el) == front.pid else { throw changed } }
      json["target"] = focus.map { target($0, front, secure: secure) }
        ?? ["role": "", "subrole": "", "name": "", "help": "", "context": [front.title], "secure": secure, "trash": false]
      places.append(rect(focus?.frame ?? .zero))
      json["effect"] = effect(act, front, focus?.el) ?? NSNull()
    }

    // Everything the rules judge and the place it was judged at. The crop is only a picture of it.
    var judged = json; judged["crop"] = nil
    let all: Json = ["snap": snap.id, "act": act.raw, "seen": judged, "places": places, "window": Int(front.id)]
    guard JSONSerialization.isValidJSONObject(all), let d = try? JSONSerialization.data(withJSONObject: all, options: .sortedKeys) else { throw Refused(.helper, "The target could not be described.") }
    let hash = SHA256.hash(data: d).map { String(format: "%02x", $0) }.joined()
    json["hash"] = hash
    return Look(hash: hash, json: json, secure: secure, at: at, to: to)
  }

  /// The quick look while we type or drag: same app and window, no password.
  func still(_ act: Act) throws {
    lock.lock(); let known = kept; lock.unlock()
    guard let snap = known else { throw changed }
    guard let app = NSWorkspace.shared.frontmostApplication, app.processIdentifier == snap.pid, windows().contains(where: { $0.id == snap.windowId && near($0.frame, snap.frame) }) else { throw changed }
    let focus = focused()
    if secureInputOn() || focus.flatMap({ axValue($0, kAXSubroleAttribute) as? String }) == kAXSecureTextFieldSubrole { throw Refused(.secure, "This is a password field.") }
    if act.at == nil, let focus, owner(of: focus) != snap.pid { throw changed }
  }

  // MARK: finding and describing

  /// The program whose window an element is in. Web pages live in a helper process of the browser, so the element's own pid will not do.
  private func owner(of el: AXUIElement) -> pid_t {
    if let w = axElement(axValue(el, kAXWindowAttribute)) ?? axElement(axValue(el, kAXTopLevelUIElementAttribute)) { return axPid(w) }
    return axPid(ancestors(el).last ?? el)
  }

  private func find(_ place: Place, _ snap: Kept, _ front: Front) throws -> (e: Element, point: CGPoint, secure: Bool) {
    var point: CGPoint, wanted: AXUIElement?
    switch place {
    case let .ref(i):
      guard i < snap.nodes.count else { throw bad("There is no element \(i) in this picture.") }
      let n = snap.nodes[i]
      guard let e = Element(n.el), let f = e.frame, e.role == n.role, near(f, n.frame), e.name() == n.name else { throw changed }
      point = CGPoint(x: f.midX, y: f.midY); wanted = n.el
    case let .px(x, y):
      guard let image = snap.image else { throw bad("This look at the screen has no picture; use an element number.") }
      guard Int(x) < image.width, Int(y) < image.height else { throw bad("The pixel lies outside the picture.") }
      point = CGPoint(x: snap.frame.minX + (x + 0.5) * snap.frame.width / CGFloat(image.width), y: snap.frame.minY + (y + 0.5) * snap.frame.height / CGFloat(image.height))
    }
    guard snap.displays.contains(where: { $0.frame.contains(point) }) else { throw changed }
    for w in windows() { // front to back
      if w.frame.contains(point) && isNever(pid: w.pid, owner: w.owner, title: w.title) { throw Refused(.never, "Agents may not touch this window.") }
      if w.id == snap.windowId { break }
    }
    var ref: AXUIElement?
    guard AXUIElementCopyElementAtPosition(AXUIElementCreateSystemWide(), Float(point.x), Float(point.y), &ref) == .success, let hit = ref, let under = Element(hit) else { throw changed }
    guard owner(of: hit) == front.pid else { throw changed } // something of another program lies on top
    let up = ancestors(hit)
    if let wanted {
      // macOS may name a part of the element we want, or the group it is in. Anything else covers it.
      guard up.contains(where: { CFEqual($0, wanted) }) || ancestors(wanted).contains(where: { CFEqual($0, hit) }), let e = Element(wanted) else { throw changed }
      return (e, point, e.secure || under.secure)
    }
    // The picture or label of a button is under the pointer; the button is what gets pressed.
    let button = pressable.contains(under.role) ? nil : up.dropFirst().prefix(5).lazy.compactMap(Element.init).first { pressable.contains($0.role) }
    return (button ?? under, point, under.secure)
  }

  /// `Target` in desktop.types.ts.
  private func target(_ e: Element, _ front: Front, secure: Bool) -> Json {
    let finder = front.bundleId == "com.apple.finder" && ["trash", "bin", "tong sampah", "sampah"].contains(front.title.lowercased())
    return ["role": e.role, "subrole": e.subrole, "name": e.name(), "help": e.help, "context": context(e.el, front), "secure": secure, "trash": e.trash || finder]
  }

  /// The words around it: of its dialog when it is in one, else of the group it sits in. "OK" means nothing without them.
  private func context(_ el: AXUIElement, _ front: Front) -> [String] {
    let up = ancestors(el)
    let dialogs: Set<String> = [kAXDialogSubrole, kAXSystemDialogSubrole, "AXApplicationDialog", "AXApplicationAlertDialog", "AXApplicationAlert"]
    let dialog = up.first { axValue($0, kAXRoleAttribute) as? String == kAXSheetRole || dialogs.contains(axValue($0, kAXSubroleAttribute) as? String ?? "") }
    let root = dialog ?? (up.count > 3 ? up[3] : up.last ?? el)
    var words = [front.title]
    walk([root], limit: 200, ms: 200) { if $0.isText { let s = $0.label; if !s.isEmpty { words.append(s) } }; return words.count < 13 }
    return words.filter { !$0.isEmpty }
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
