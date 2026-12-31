// The badges in the Dock, as the red number on a chat program. Only a look, for the owner's dashboard: it needs Accessibility alone, works while
// the Mac is locked or an agent works, and changes nothing. A badge that could not be read is told as such, never as "no badge". Nothing is logged.
import AppKit

/// The macOS calls it needs, so that a test can stand in for them.
struct BadgeCalls {
  /// Not `world.ax`: that also says no when the program in front and Finder hang, and the owner would be told to switch on what is on.
  var trusted: () -> Bool = { AXIsProcessTrusted() }
  /// The programs that run, and where each lies.
  var running: () -> [(app: Running, at: URL?)] = { runningApps().filter { $0.activationPolicy != .prohibited }.map { (Running($0), $0.bundleURL) } }
  /// With the error: `axValue` drops it, and here "there is none" and "no answer" are not the same.
  var read: (AXUIElement, _ attribute: String) -> (error: AXError, value: AnyObject?) = { el, name in
    var v: CFTypeRef?
    let e = AXUIElementCopyAttributeValue(el, name as CFString, &v)
    return (e, v)
  }
  var places = PlaceCalls.macOS

  /// Nil only when the Dock says that there is none.
  fileprivate func told(_ el: AXUIElement, _ name: String) throws -> AnyObject? {
    let (error, value) = read(el, name)
    if error == .noValue || error == .attributeUnsupported { return nil }
    if error == .apiDisabled { throw accessOff } // of no single item: macOS answers nothing any more
    guard error == .success, let value else { throw noAnswer }
    return value
  }
}
var badgeCalls = BadgeCalls()

private let accessOff = Refused(.permission, "Accessibility is off.")
private let statusLabel = "AXStatusLabel", badgeMax = 32
/// For all items together. Each call may take half a second, and the dashboard waits 3 seconds.
private let badgesNs: UInt64 = 1_500_000_000

/// `{ apps: [{ id, name, badge, social }], unread: [id] }` of the running programs in the Dock; badge "": it has none.
func badges(_ calls: BadgeCalls = badgeCalls) throws -> Json {
  guard calls.trusted() else { throw accessOff }
  let running = calls.running()
  guard !running.isEmpty else { throw noAnswer } // macOS did not say it in time
  guard let dock = running.first(where: { $0.app.bundleId == Zone.dock.bundleId })?.app else { throw Refused(.notFound, "This place is not there.") }
  let end = nowNs() + badgesNs
  func kids(_ el: AXUIElement) throws -> [AXUIElement] { axElements(try calls.told(el, kAXChildrenAttribute)) }
  let items = try kids(AXUIElementCreateApplication(dock.pid)).filter { try calls.told($0, kAXRoleAttribute) as? String == kAXListRole }.flatMap(kids)
  guard !items.isEmpty else { throw noAnswer } // Finder and the Trash are always in it

  /// By its place, else by its id: macOS keeps Safari elsewhere than the Dock says.
  func program(_ url: URL) -> (app: Running, at: URL?)? {
    if let same = running.first(where: { $0.at?.path == url.path }) { return same }
    let id = calls.places.onDisk(url).bundleId
    return id.isEmpty ? nil : running.first { $0.app.bundleId == id }
  }
  var apps: [(id: String, name: String, badge: String, social: Bool)] = [], unread: [String] = []
  for item in items {
    guard nowNs() < end else { throw noAnswer }
    // Without these nobody can name the item, so an error here is one of the whole.
    guard try calls.told(item, kAXSubroleAttribute) as? String == kAXApplicationDockItemSubrole, let url = realURL(try calls.told(item, kAXURLAttribute)),
          let (app, at) = program(url), !app.bundleId.isEmpty else { continue }
    func isOut(_ title: String) -> Bool { calls.places.never(app.pid, app.app, [title]) || isNeverProgram([app.app, title], id: app.bundleId) }
    if isOut("") { continue }
    do {
      let title = clean(try calls.told(item, kAXTitleAttribute) as? String ?? "")
      if isOut(title) { continue }
      let badge = try badgeText(try calls.told(item, statusLabel))
      if let i = apps.firstIndex(where: { $0.id == app.bundleId }) {
        if apps[i].badge.isEmpty { apps[i].badge = badge }
        continue
      }
      // Nobody may be there to answer when macOS asks for access to the folder it lies in.
      let social = at.map(isGuarded) == false && calls.places.category(app.pid) == "public.app-category.social-networking"
      apps.append((app.bundleId, title.isEmpty ? clean(app.app) : title, badge, social))
    } catch let e as Refused where e.code == .permission { throw e } catch { if !unread.contains(app.bundleId) { unread.append(app.bundleId) } } // else it throws nothing but `noAnswer`
  }
  // Of a program that is there twice a badge counts as soon as one item has it; "none" only when both say so.
  unread.removeAll { id in apps.contains { $0.id == id && !$0.badge.isEmpty } }
  return ["apps": apps.filter { !unread.contains($0.id) }.map { ["id": $0.id, "name": $0.name, "badge": $0.badge, "social": $0.social] as Json }, "unread": unread]
}

/// One that is there but has nothing to show, as a space, is not "no badge".
private func badgeText(_ told: AnyObject?) throws -> String {
  guard let told else { return "" }
  guard let text = told as? String else { throw noAnswer }
  let shown = clean(text, max: badgeMax)
  guard text.isEmpty || !shown.isEmpty else { throw noAnswer }
  return shown
}
