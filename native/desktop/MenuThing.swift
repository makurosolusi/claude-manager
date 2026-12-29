// What an open menu of Finder is for. Such a menu hangs on the whole list, has no address and does not name the thing, so the helper remembers what it
// opened the menu on itself. It is told to nobody: only what is opened, as `opens` says it, leaves the helper.
import AppKit

struct MenuThing {
  let el: AXUIElement
  /// Nil: a menu may be open, and nobody knows of which thing.
  let url: URL?
  private let ns = nowNs()
  /// Shorter than the tap stays: until then the owner's hand is seen, and makes us forget this.
  private var isYoung: Bool { nowNs() - ns < UInt64((actionSeconds - 10) * 1e9) }

  /// What the menu that hangs on `parent` is for. The thing must lie in there and still have the same address.
  func url(on parent: AXUIElement, _ calls: PlaceCalls) -> URL? {
    guard isYoung, let url, ancestors(el).contains(where: { CFEqual($0, parent) }), itemURL(el, calls) == url else { return nil }
    return url
  }

  /// What is remembered once this step goes out: a right click brings a thing, any other press forgets it unless it opens a submenu of that menu.
  /// `e` and `url`: what the step presses, and its address.
  static func after(_ was: MenuThing?, _ act: Act, on e: Element?, url: URL?, in front: Front, _ calls: PlaceCalls = world.places) -> MenuThing? {
    guard act.verb == .click, let e else { return nil }
    let was = was?.isYoung == true ? was : nil
    if let was, !e.kids.isEmpty, let parent = menuParent(of: e.el, calls), was.url(on: parent, calls) != nil { return was }
    guard front.bundleId == Zone.desktop.bundleId, front.owner == nil, act.opensMenu else { return nil }
    // With a menu open already, or the last one perhaps still on its way, the next one to be seen can be that of the other thing.
    let all = windows(), isOpen = all.contains { $0.pid == front.host && $0.layer == Int(CGWindowLevelForKey(.popUpMenuWindow)) } || !openMenus(of: front.host, in: all, focus: front.keysOf).isEmpty
    return MenuThing(el: e.el, url: isOpen || was != nil ? nil : url)
  }
  private init(el: AXUIElement, url: URL?) { self.el = el; self.url = url }
}

/// What the outermost menu around an item hangs on; the item may lie in a submenu.
func menuParent(of item: AXUIElement, _ calls: PlaceCalls) -> AXUIElement? {
  ancestors(item).last { calls.value($0, kAXRoleAttribute) as? String == kAXMenuRole }.flatMap { axElement(calls.value($0, kAXParentAttribute)) }
}

extension Act {
  /// cmd+o and cmd+down open what is chosen, in Finder and in an Open window.
  var opensByKey: Bool { chord.map { $0.flags.contains(.maskCommand) && ["o", "down"].contains($0.key) } == true }
  /// A right click, also as ctrl-click.
  var opensMenu: Bool { verb == .click && (button == .right || hold.contains(.maskControl)) }
}
