// The two permissions as they really are, and whether the Mac is awake and unlocked. Nothing here asks macOS on a timer.
import AppKit
import Carbon.HIToolbox

struct Grants: Equatable { let ax: Bool, screen: Bool; var json: Json { ["ax": ax, "screen": screen] } }

/// `AXIsProcessTrusted` can say yes for a dead switch, so an app is really read. One that hangs must not look like a lost permission.
func accessibilityWorks() -> Bool {
  guard AXIsProcessTrusted() else { return false }
  let finder = NSRunningApplication.runningApplications(withBundleIdentifier: "com.apple.finder").first
  for app in [frontApp(), finder].compactMap({ $0 }) {
    var v: CFTypeRef?
    switch AXUIElementCopyAttributeValue(AXUIElementCreateApplication(app.processIdentifier), kAXRoleAttribute as CFString, &v) {
    case .success, .noValue, .attributeUnsupported: return true
    default: continue
    }
  }
  return false
}

/// The only place that may make macOS show a question.
func askGrant(_ which: String) {
  if which == "ax" { _ = AXIsProcessTrustedWithOptions([kAXTrustedCheckOptionPrompt.takeUnretainedValue() as String: true] as CFDictionary) } else { _ = CGRequestScreenCaptureAccess() }
}

/// Locked, another user's turn, or every display asleep. When macOS does not say, it counts as locked.
func screenLocked() -> Bool {
  guard let s = CGSessionCopyCurrentDictionary() as? Json else { return true }
  if boolean(s["CGSSessionScreenIsLocked"]) == true || integer(s["CGSSessionScreenIsLocked"]) == 1 { return true }
  if boolean(s["kCGSSessionOnConsoleKey"]) != true && integer(s["kCGSSessionOnConsoleKey"]) != 1 { return true }
  let all = Display.all()
  return all.isEmpty || all.allSatisfy { CGDisplayIsAsleep($0.id) != 0 }
}

/// Some program takes a password now: macOS hides the keys, and we hide the picture and keep our hands off.
func secureInputOn() -> Bool { world.secureInput() }

/// Everything that needs the real Mac and can be replaced in the tests of our own logic. The shipped program never changes it.
struct World {
  var allowed: (Int32) -> Bool = isDashboard
  var post: (CGEvent) -> Void = { $0.post(tap: .cghidEventTap) }
  var secureInput: () -> Bool = { IsSecureEventInputEnabled() }
  var locked: () -> Bool = screenLocked
  var brakeReady: (Tap, Double) -> Bool = { $0.keep(seconds: $1) }
  var brakeAnew: (Tap, Double) -> Bool = { $0.renew(seconds: $1) }
  /// For the brake, right before something goes out behind.
  var front: () -> pid_t? = { frontApp(within: 0.1)?.processIdentifier }
  /// The name of the program when its window is put away.
  var awayName: (Pinned) -> String? = nameWhenPutAway
  var ax: () -> Bool = accessibilityWorks
  var screen: (Camera) -> Bool = { CGPreflightScreenCaptureAccess() && $0.works() }
  var ask: (String) -> Void = askGrant
  var camera: () -> Camera = { Camera() }
  var eyes: (Camera) -> Eyes = { Eyes($0) }
  var engine: () -> Background = { BehindEngine() }
  var whole = WholeTree()
  var places = PlaceCalls.macOS
  var askWith = askMacOS
  var lingerSeconds = 10.0
}
var world = World()

/// Tells us when the Mac is locked, sleeps, wakes, or a permission may have changed.
final class Watch {
  private var tokens: [(NotificationCenter, NSObjectProtocol)] = []
  init(locked: @escaping (Bool) -> Void, grants: @escaping () -> Void) {
    func on(_ c: NotificationCenter, _ name: String, _ f: @escaping () -> Void) { tokens.append((c, c.addObserver(forName: Notification.Name(name), object: nil, queue: .main) { _ in f() })) }
    let system = DistributedNotificationCenter.default(), workspace = NSWorkspace.shared.notificationCenter
    on(system, "com.apple.screenIsLocked") { locked(true) }
    on(system, "com.apple.screenIsUnlocked") { locked(false) } // the session's own answer lags behind this
    for name in [NSWorkspace.screensDidSleepNotification, NSWorkspace.sessionDidResignActiveNotification] { on(workspace, name.rawValue) { locked(true) } }
    for name in [NSWorkspace.screensDidWakeNotification, NSWorkspace.sessionDidBecomeActiveNotification] { on(workspace, name.rawValue) { locked(world.locked()) } }
    // Sent just before the new answer counts.
    on(system, "com.apple.accessibility.api") { DispatchQueue.global().asyncAfter(deadline: .now() + 0.5, execute: grants) }
  }
}
