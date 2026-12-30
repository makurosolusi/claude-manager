import AppKit

/// Whether the screen is locked or another user has it. Says so once at the start and on each change.
final class Lock: NSObject {
  private var screen: Bool
  private var away: Bool
  private var last: Bool?
  private let changed: (Bool) -> Void

  init(changed: @escaping (Bool) -> Void) {
    let session = CGSessionCopyCurrentDictionary() as? [String: Any]
    screen = session?["CGSSessionScreenIsLocked"] as? Bool ?? false
    away = !(session?[kCGSessionOnConsoleKey as String] as? Bool ?? true)
    self.changed = changed
    super.init()
    // deliverImmediately: this app is never in front, and macOS would otherwise hold these back.
    let far = DistributedNotificationCenter.default()
    far.addObserver(self, selector: #selector(screenLocked), name: Notification.Name("com.apple.screenIsLocked"), object: nil, suspensionBehavior: .deliverImmediately)
    far.addObserver(self, selector: #selector(screenUnlocked), name: Notification.Name("com.apple.screenIsUnlocked"), object: nil, suspensionBehavior: .deliverImmediately)
    let near = NSWorkspace.shared.notificationCenter
    near.addObserver(self, selector: #selector(resigned), name: NSWorkspace.sessionDidResignActiveNotification, object: nil)
    near.addObserver(self, selector: #selector(returned), name: NSWorkspace.sessionDidBecomeActiveNotification, object: nil)
    tell()
  }

  @objc private func screenLocked() { screen = true; tell() }
  @objc private func screenUnlocked() { screen = false; tell() }
  @objc private func resigned() { away = true; tell() }
  @objc private func returned() { away = false; tell() }

  private func tell() {
    let now = screen || away
    if now == last { return }
    last = now
    say("{\"ev\":\"locked\",\"locked\":\(now)}")
    changed(now)
  }
}
