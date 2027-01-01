// The menus a program has open. Such a menu can hang nowhere in its tree, neither under its button nor at the focus, but it always has a window of its own.
import AppKit

private let menuLayer = Int(CGWindowLevelForKey(.popUpMenuWindow))

/// The windows of the menus these programs have open, front to back.
func menuWindows(of pids: [pid_t], in all: [Win]) -> [Win] { all.filter { pids.contains($0.pid) && $0.layer == menuLayer } }

/// The menu windows this step is to close: a click does, on an item or beside the menu, and so do these keys. An item with a submenu keeps them open.
func menusClosed(by act: Act, on e: Element?, of pids: [pid_t]) -> Set<CGWindowID> {
  guard act.verb == .click ? e?.role != kAXMenuItemRole || e?.kids.isEmpty == true : act.verb == .key && ["enter", "esc", "space"].contains(act.chord?.key) else { return [] }
  return Set(menuWindows(of: pids, in: windows()).map(\.id))
}

/// The open menus of `host`, front to back. `all`: the windows on the screen. Without a menu window what `focus` says counts: whose focus lies in a menu.
func openMenus(of host: pid_t, in all: [Win], focus: pid_t?) -> [AXUIElement] {
  let own = menuWindows(of: [host], in: all) // of another program nothing is asked
  if own.isEmpty { return openMenu(focus).map { [$0] } ?? [] }
  var out: [AXUIElement] = []
  for w in own {
    guard let hit = element(at: CGPoint(x: w.frame.midX, y: w.frame.midY), of: host) else { continue }
    // A submenu can lie over the middle of the menu it hangs in.
    if let menu = ancestors(hit).first(where: { el in axValue(el, kAXRoleAttribute) as? String == kAXMenuRole && !out.contains { CFEqual($0, el) } }) { out.append(menu) }
  }
  return out
}

private func element(at p: CGPoint, of pid: pid_t) -> AXUIElement? {
  #if CM_TRIAL
  if let madeUp { return madeUp.hit(p) }
  #endif
  var hit: AXUIElement?
  Late.note(AXUIElementCopyElementAtPosition(AXUIElementCreateApplication(pid), Float(p.x), Float(p.y), &hit))
  return hit
}
