// The menus a program has open. Such a menu can hang nowhere in its tree, neither under its button nor at the focus, but it always has a window of its own.
import AppKit

private let menuLayer = Int(CGWindowLevelForKey(.popUpMenuWindow))

/// The open menus of `host`, front to back. `all`: the windows on the screen. Without a menu window what `focus` says counts: whose focus lies in a menu.
func openMenus(of host: pid_t, in all: [Win], focus: pid_t?) -> [AXUIElement] {
  let own = all.filter { $0.pid == host && $0.layer == menuLayer } // of another program nothing is asked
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
