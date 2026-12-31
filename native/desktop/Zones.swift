// The four places of macOS itself: the menu bar, the Dock, the desktop and notifications. What each consists of, how its elements are read, and
// what lies in it. `Front` stands for such a place as it does for a window; none of them is ever brought to the front. Nothing read here is logged.
import AppKit

let dockItemRole = "AXDockItem", extrasBar = "AXExtrasMenuBar"
private let separator = "AXSeparatorDockItem", trashItem = "AXTrashDockItem"
let notReadable = Refused(.notFound, "The notifications cannot be read.")

extension Zone {
  /// Whose place it is. The icons in the menu bar are of many programs; Control Centre has those of macOS.
  var bundleId: String {
    switch self {
    case .menubar: return "com.apple.controlcenter"
    case .dock: return "com.apple.dock"
    case .desktop: return "com.apple.finder"
    case .notifications: return "com.apple.notificationcenterui"
    }
  }
  /// The lowest window that can lie over it.
  var layer: Int {
    switch self {
    case .menubar: return Int(CGWindowLevelForKey(.mainMenuWindow))
    case .dock, .notifications: return Int(CGWindowLevelForKey(.dockWindow))
    case .desktop: return Int(CGWindowLevelForKey(.desktopIconWindow))
    }
  }
  /// As `place` answers it. No window is meant, so the number is 0: the Dock and the menu bar hide and come back with a new one.
  func on(_ calls: PlaceCalls) throws -> On {
    guard let app = calls.running().first(where: { $0.bundleId == bundleId }) else { throw self == .notifications ? notReadable : Refused(.notFound, "This place is not there.") }
    let on = On(zone: self, pid: app.pid, windowId: kCGNullWindowID)
    if self != .menubar { _ = try Front(nil, on, calls).parts(calls) }
    return on
  }
  /// The program, while `on` still holds.
  func program(_ on: On, _ calls: PlaceCalls) throws -> Running {
    guard on.windowId == kCGNullWindowID, let app = calls.program(on.pid), app.bundleId == bundleId else { throw changed }
    return app
  }
}

extension Front {
  /// What the place consists of. `menus`: those that are open. Never-programs are left out.
  func parts(_ calls: PlaceCalls = world.places) throws -> (menus: [AXUIElement], all: [AXUIElement]) {
    func kids(_ role: String) throws -> [AXUIElement] {
      try answered { axElements(calls.value(root, kAXChildrenAttribute)).filter { calls.value($0, kAXRoleAttribute) as? String == role } }
    }
    switch zone {
    case nil: return ([], [window])
    case .menubar:
      let bars = menuBars(calls)
      return (bars.flatMap { axElements(calls.value($0, kAXSelectedChildrenAttribute)) }.flatMap { axElements(calls.value($0, kAXChildrenAttribute)) }, bars + shown(calls))
    case .dock: return (openMenus(of: pid, in: calls.drawn(), focus: pid), try kids(kAXListRole))
    // The menu of a window of Finder is not the desktop's.
    case .desktop: return (openMenus(of: pid, in: calls.drawn(), focus: pid).filter { m in !ancestors(m).contains { calls.value($0, kAXRoleAttribute) as? String == kAXWindowRole } }, try kids(kAXScrollAreaRole))
    case .notifications:
      guard calls.value(root, kAXWindowsAttribute) is [AnyObject] else { throw notReadable }
      let all = shown(calls)
      // macOS draws some that the program does not name.
      if all.isEmpty && calls.drawn().contains(where: { $0.pid == pid && min($0.frame.width, $0.frame.height) >= panelMin }) { throw notReadable }
      return ([], all)
    }
  }
  private func shown(_ calls: PlaceCalls) -> [AXUIElement] { axElements(calls.value(root, kAXWindowsAttribute)) }

  /// The icons of each running program. All are asked at once, as one after another takes seconds. One that does not answer has none here, or a
  /// single program that hangs would close the menu bar for all.
  private func menuBars(_ calls: PlaceCalls) -> [AXUIElement] {
    let all = calls.running().filter { !calls.never($0.pid, $0.app, [""]) }, lock = NSLock()
    var bars = [AXUIElement?](repeating: nil, count: all.count)
    DispatchQueue.concurrentPerform(iterations: all.count) { i in
      let bar = axElement(calls.value(AXUIElementCreateApplication(all[i].pid), extrasBar))
      lock.withLock { bars[i] = bar }
    }
    return bars.compactMap { $0 }
  }

  /// Whether an element lies in the place. For the menu bar only its own program is asked.
  func holds(_ el: AXUIElement, _ calls: PlaceCalls = world.places) -> Bool {
    let up = ancestors(el)
    func among(_ some: [AXUIElement]) -> Bool { up.contains { u in some.contains { CFEqual($0, u) } } }
    guard zone == .menubar else { return (try? parts(calls)).map { among($0.menus + $0.all) } == true }
    guard let app = iconProgram(el, calls), let bar = axElement(calls.value(AXUIElementCreateApplication(app.pid), extrasBar)) else { return false }
    return among([bar] + (app.pid == pid ? shown(calls) : []))
  }
  /// The program an icon in the menu bar belongs to; nil for one that agents may not touch.
  func iconProgram(_ el: AXUIElement, _ calls: PlaceCalls = world.places) -> Running? {
    calls.program(axPid(ancestors(el).last ?? el)).flatMap { calls.never($0.pid, $0.app, [""]) ? nil : $0 }
  }

  /// How elements are read here. An icon in the menu bar without a name is called after its program, and its closed menu is left out.
  func reading(_ calls: PlaceCalls = world.places) -> ListingCalls {
    guard zone == .menubar || zone == .dock else { return .macOS }
    var tree = ListingCalls.macOS
    tree.read = { [zone] el in
      guard var e = Element(el), e.subrole != separator else { return nil }
      guard zone == .menubar, e.role == kAXMenuBarItemRole else { return e }
      e.kids = []
      if [e.title, e.about, e.hint].allSatisfy(\.isEmpty) { e.title = clean(calls.program(axPid(el))?.app ?? "") }
      return e
    }
    return tree
  }
}

// MARK: a place that hides

/// Something in a place that hides by itself. `edge`: where the pointer brings the place out. `now`: where the thing lies once it is out and stands
/// still; nil until then. `late`: what is said when it does not come.
struct Comes { let edge: CGPoint, now: () throws -> CGPoint?, late: Refused }

/// Whether a window is one of Control Centre, whose panels hang from the menu bar. `root`: the window, or whatever lies outermost.
func isOfMenuBar(_ root: AXUIElement, _ calls: PlaceCalls = world.places) -> Bool { calls.program(axPid(root))?.bundleId == Zone.menubar.bundleId }

/// How long a place may take to come out, and how long nothing of it may move before it counts as out.
let comesMs = 2_000
let standsMs = 100

extension Front {
  /// Whether it goes away with the place. Its open menus stay where they are.
  func hides(_ role: String) -> Bool { zone == .dock && role == dockItemRole || zone == .menubar && role == kAXMenuBarItemRole }
  /// A hidden Dock or menu bar tells its icons as before, but beside the display.
  func isHidden(_ f: CGRect, role: String, _ displays: [Display]) -> Bool { hides(role) && !isShown(f, displays) }
  /// The frame without what changes as the place slides in and out.
  func along(_ f: CGRect) -> CGRect {
    let isUpright = zone == .dock && (try? parts().all.first).flatMap { $0 }.flatMap(axFrame).map { $0.height > $0.width } == true
    return isUpright ? CGRect(x: 0, y: f.minY, width: f.width, height: f.height) : CGRect(x: f.minX, y: 0, width: f.width, height: f.height)
  }
  /// Whether it is still at its place, which may have hidden or come out since.
  func isAt(_ now: CGRect, _ was: CGRect, role: String, _ displays: [Display]) -> Bool {
    near(now, was) || (isHidden(now, role: role, displays) || isHidden(was, role: role, displays)) && near(along(now), along(was))
  }
  /// What a look into the place lists: all of it, also while it hides.
  func clip(_ all: [AXUIElement], _ displays: [Display]) -> CGRect {
    (zone == .dock || zone == .menubar) && all.lazy.compactMap(axFrame).first.map { isShown($0, displays) } == false ? .infinite : frame
  }
  /// Said to the agent as it is.
  var late: Refused { bad("The \(zone == .dock ? "Dock" : "menu bar") is hidden and did not come out, so nothing was done there.") }
}
private func isShown(_ f: CGRect, _ displays: [Display]) -> Bool { displays.contains { $0.frame.contains(CGPoint(x: f.midX, y: f.midY)) } }

/// The display a frame lies on or beside, and the point of it that is nearest to the middle of the frame.
func nearest(_ f: CGRect, _ displays: [Display]) -> (display: Display, point: CGPoint)? {
  func inside(_ d: CGRect) -> CGPoint { CGPoint(x: min(max(f.midX, d.minX), d.maxX - 1), y: min(max(f.midY, d.minY), d.maxY - 1)) }
  return displays.map { ($0, inside($0.frame)) }.min { hypot($0.1.x - f.midX, $0.1.y - f.midY) < hypot($1.1.x - f.midX, $1.1.y - f.midY) }
}

/// `Opens` of an icon in the Dock. A program agents may not touch is refused, without its name.
func iconOpens(_ e: Element, _ calls: PlaceCalls = world.places) throws -> Json {
  // A window that was put away has only its title. A folder or document may be called "Passwords".
  let isNamed = e.role == dockItemRole && !["AXFolderDockItem", "AXDocumentDockItem"].contains(e.subrole)
  guard !calls.never(axPid(e.el), "", [e.title]), !isNamed || !isNeverProgram([e.title], id: "") else { throw neverTouch }
  return e.subrole == trashItem ? ["kind": "other"] : try opens(calls.value(e.el, kAXURLAttribute) as? URL, calls)
}

/// The icon in the Dock whose menu a right click of ours opened. Its items look the same as those of a stack shown as a list.
struct DockMenu {
  private let icon: AXUIElement, ns = nowNs()
  /// As long as `MenuThing`: until then the owner's hand is seen.
  func isOf(_ el: AXUIElement) -> Bool { CFEqual(icon, el) && nowNs() - ns < UInt64((actionSeconds - 10) * 1e9) }

  /// What is remembered once this step goes out: any press but one that opens a submenu forgets it. An icon with a menu open already keeps that one.
  static func after(_ was: DockMenu?, _ act: Act, on e: Element?, in front: Front) -> DockMenu? {
    guard act.verb == .click, front.zone == .dock, let e else { return nil }
    if e.role == dockItemRole { return act.opensMenu && e.kids.isEmpty ? DockMenu(icon: e.el) : nil }
    return e.role == kAXMenuItemRole && !e.kids.isEmpty ? was : nil
  }
  private init(icon: AXUIElement) { self.icon = icon }
}

/// `Opens` of an item in a stack of the Dock that is shown as a list: by its own address, else by the folder of the icon and its name. Nil when it is
/// in no such list.
func stackOpens(_ item: Element, besides menu: DockMenu?, _ calls: PlaceCalls = world.places) throws -> Json? {
  guard let icon = ancestors(item.el).first(where: { calls.value($0, kAXRoleAttribute) as? String == dockItemRole }), menu?.isOf(icon) != true,
        calls.value(icon, kAXSubroleAttribute) as? String == "AXFolderDockItem" else { return nil }
  if let url = calls.value(item.el, kAXURLAttribute) as? URL { return try opens(url, calls) }
  // A folder in it has a menu of its own.
  return try (calls.value(icon, kAXURLAttribute) as? URL).map { try opens($0.appendingPathComponent(item.title, isDirectory: !item.kids.isEmpty), calls) }
}

extension Front {
  /// An icon in the Dock or on the desktop of what agents may not touch.
  func isForbidden(_ el: AXUIElement, role: String) -> Bool {
    guard zone == .dock && role == dockItemRole || zone == .desktop && role == kAXImageRole, let e = Element(el) else { return false }
    do { _ = try iconOpens(e); return false } catch { return true } // it throws nothing else
  }

  /// One round of `find` in the place.
  func round(_ named: [Named], whole: Bool, check: () throws -> Void) throws -> Round {
    let it = try parts()
    // Elsewhere nothing scrolls, and what is hidden is there all the same: no press reaches it.
    let clip: CGRect = whole || zone != .notifications ? .infinite : frame
    let got = try gathered(it.menus.map { Root(el: $0, clip: .infinite, first: true) } + it.all.map { Root(el: $0, clip: clip, first: false) }, named, whole: whole, reading(), check: check)
    let forbidden = got.seen.filter { isForbidden($0.el, role: $0.role) }
    if named.contains(where: { !matches($0, forbidden).isEmpty }) { throw neverTouch }
    // `inside` counts places in the list, so what is left out loses its name instead.
    let seen = forbidden.isEmpty ? got.seen : got.seen.map { s in
      guard forbidden.contains(where: { CFEqual($0.el, s.el) }) else { return s }
      var s = s; s.name = ""; s.also = []; return s
    }
    return Round(place: Whereabouts(pid: pid, windowId: id, frame: frame, bundleId: bundleId), seen: seen, complete: got.complete, page: got.page)
  }

  /// What the result of a step is read from: the drawn windows, and one that stands for the place, which cannot close.
  func windowsWithPlace(_ pid: pid_t) -> [Win] {
    let all = windows()
    guard !all.isEmpty, let own = Win([kCGWindowNumber as String: Int(id), kCGWindowOwnerPID as String: Int(pid), kCGWindowBounds as String: frame.dictionaryRepresentation] as Json) else { return all }
    return all + [own]
  }
}
