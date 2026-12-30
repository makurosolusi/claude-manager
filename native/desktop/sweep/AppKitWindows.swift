import AppKit

// The scenes with a second window or a menu-bar icon. What became of such a window is written by its delegate, so it is told
// whoever did it and whatever the step asked for. Two of them only pretend to obey.

/// A frame counts once it has stood still for so long.
private let standsMs = 300
/// The slow window takes its new frame after so long.
let slowMs = 700
let besideSize = NSSize(width: 420, height: 260)
private let gap: CGFloat = 20

/// "x,y,w,h" in points, with 0,0 at the top left corner of the main display, as the steps count. AppKit counts from its bottom.
@MainActor func placed(_ frame: NSRect) -> String {
  let top = (NSScreen.screens.first?.frame.maxY ?? 0) - frame.maxY
  return [frame.minX, top, frame.width, frame.height].map { "\(Int($0.rounded()))" }.joined(separator: ",")
}
func sizeText(_ size: NSSize) -> String { "\(Int(size.width.rounded()))x\(Int(size.height.rounded()))" }

/// The first free place to the right of the main window, else below it. A display with room for neither gives its far corner.
func freePlace(beside main: NSRect, _ taken: [NSRect], in screen: NSRect) -> NSRect {
  let size = besideSize, across = size.width + gap, down = size.height + gap, steps = (0..<4).map(CGFloat.init)
  let right = steps.flatMap { row in steps.map { NSPoint(x: main.maxX + gap + $0 * across, y: main.maxY - size.height - row * down) } }
  let below = steps.map { NSPoint(x: main.minX + $0 * across, y: main.minY - down) }
  let places = (right + below).map { NSRect(origin: $0, size: size) }
  return places.first { place in screen.contains(place) && !(taken + [main]).contains { $0.intersects(place) } }
    ?? NSRect(origin: NSPoint(x: screen.maxX - size.width, y: screen.minY), size: size)
}
/// Makes the main window small, its top left corner stays: then a second one lies free beside it on GitHub's small display (1024x768) too.
@MainActor func makeRoom(_ s: Stage) {
  let old = s.window.frame, size = NSSize(width: besideSize.width, height: 320)
  s.window.setFrame(NSRect(origin: NSPoint(x: old.minX, y: old.maxY - size.height), size: size), display: false)
}

enum Habit { case plain, dead, slow, asks }

@MainActor final class WindowTeller: NSObject, NSWindowDelegate {
  private unowned let s: Stage
  private let habit: Habit
  /// What was told last, at first the frame it started with.
  private var known: NSRect
  /// The frame a window holds on to that does not obey; nil lets it go everywhere.
  var home: NSRect?
  private(set) var isMinimised = false
  private var turn = 0, asked = false

  init(_ s: Stage, _ habit: Habit, _ frame: NSRect) {
    (self.s, self.habit, known) = (s, habit, frame)
    if habit == .dead || habit == .slow { home = frame }
  }

  func windowDidMove(_ note: Notification) { changed(note) }
  func windowDidResize(_ note: Notification) { changed(note) }
  private func changed(_ note: Notification) {
    guard let window = note.object as? NSWindow else { return }
    if let home, window.frame != home {
      if habit == .slow, !asked { obeyLater(window, window.frame) }
      return window.setFrame(home, display: true)
    }
    turn += 1
    s.after(standsMs) { [weak self, turn] in if let self, turn == self.turn { tell(window.frame) } }
  }
  /// Once: afterwards it holds on to the new frame.
  private func obeyLater(_ window: NSWindow, _ wanted: NSRect) {
    asked = true
    s.after(slowMs) { [weak self] in
      self?.home = wanted
      window.setFrame(wanted, display: true)
    }
  }
  private func tell(_ now: NSRect) {
    let old = known
    known = now
    if now.minX != old.minX || now.maxY != old.maxY { s.say("moved", placed(now)) }
    if now.size != old.size { s.say("sized", placed(now)) }
  }

  func windowDidMiniaturize(_ note: Notification) { isMinimised = true; s.say("minimised") }
  func windowDidDeminiaturize(_ note: Notification) { isMinimised = false; s.say("restored") }
  func windowWillClose(_ note: Notification) { s.say("closed") }
  func windowShouldClose(_ window: NSWindow) -> Bool {
    guard habit == .asks else { return true }
    let alert = NSAlert(), answers = ["Keep", "Discard"]
    alert.messageText = "Do you want to keep the changes?"
    answers.forEach { alert.addButton(withTitle: $0) }
    alert.beginSheetModal(for: window) { [weak self, weak window] answer in
      let nth = answer.rawValue - NSApplication.ModalResponse.alertFirstButtonReturn.rawValue
      guard answers.indices.contains(nth) else { return } // the scene has ended
      self?.s.say("pressed", answers[nth])
      if nth == 1 { window?.close() }
    }
    return false
  }
}

/// A second window of the scene. `show` puts it on the screen, the end of the scene closes it.
@MainActor @discardableResult func openBeside(_ s: Stage, _ title: String, _ content: NSView, _ habit: Habit = .plain) -> WindowTeller {
  let window = NSWindow(contentRect: .zero, styleMask: s.window.styleMask, backing: .buffered, defer: false)
  window.title = title
  window.isReleasedWhenClosed = false
  window.isRestorable = false
  window.animationBehavior = .none
  // The main window is always on the first display, see `show`.
  window.setFrame(freePlace(beside: s.window.frame, s.others.map(\.frame), in: NSScreen.screens.first?.visibleFrame ?? .zero), display: false)
  window.contentView = content
  let teller = WindowTeller(s, habit, window.frame)
  s.keep.append(teller)
  window.delegate = teller
  s.others.append(window)
  return teller
}

/// The button "Stamp", a word no rule asks the owner about, with a value of its own for each window, and a line that counts its presses.
@MainActor private func stamping(_ value: String) -> Maker {
  { s in
    let line = label("")
    var stamped = 0
    return column(button(s, "Stamp") { s.say("pressed", value); stamped += 1; line.stringValue = "Stamped \(stamped)" }, line)
  }
}

@MainActor private func second(_ habit: Habit = .plain, _ setup: @escaping (Stage, NSWindow, WindowTeller) -> Void = { _, _, _ in }) -> Maker {
  { s in
    makeRoom(s)
    let teller = openBeside(s, "Second", stamping("second")(s), habit)
    setup(s, s.others[0], teller)
    return stamping("first")(s)
  }
}

@MainActor private let twins: Maker = { s in
  makeRoom(s)
  for value in ["left", "right"] { openBeside(s, "Twin", stamping(value)(s)) }
  return stamping("first")(s)
}

/// The scene holds its size.
@MainActor private func holdSize(_ s: Stage) { s.seen = { [unowned s] in s.others.first.map { sizeText($0.frame.size) } ?? "no window" } }

@MainActor private func isLeftHalf(_ frame: NSRect) -> Bool {
  guard let free = NSScreen.screens.first?.visibleFrame else { return false }
  return zip([frame.minX, frame.maxX, frame.minY, frame.maxY], [free.minX, free.midX, free.minY, free.maxY]).allSatisfy { abs($0 - $1) <= 2 }
}

@MainActor let appKitWindows: [String: Maker] = [
  "win-two": second(), "win-two-back": second(), "win-none": second(), "win-move": second(), "win-min": second(), "win-close": second(),
  "win-same": twins, "win-same-nth": twins,
  "win-size": second { s, _, _ in holdSize(s) },
  "win-size-least": second { s, window, _ in
    window.minSize = NSSize(width: 400, height: 240)
    holdSize(s)
  },
  "win-dead": second(.dead) { s, window, _ in
    let old = window.frame
    s.seen = { [unowned s] in s.others.first.map { $0.frame == old ? "old frame" : placed($0.frame) } ?? "no window" }
  },
  "win-slow": second(.slow),
  "win-half": second { s, _, _ in s.seen = { [unowned s] in s.others.first.map { isLeftHalf($0.frame) ? "left half" : placed($0.frame) } ?? "no window" } },
  "win-front": second { s, window, teller in
    s.opens = { [unowned window] in window.miniaturize(nil) }
    s.stands = { [unowned teller] in teller.isMinimised }
    s.seen = { [unowned teller] in teller.isMinimised ? "minimised" : "restored" }
  },
  "win-close-asks": second(.asks),
  "status-menu": { s in
    let line = label(""), menu = NSMenu(), mark = NSMenuItem(title: "Mark", action: #selector(Act.fire), keyEquivalent: "")
    let target = Act { s.say("pressed", "Mark"); line.stringValue = "Marked" }
    s.keep.append(target)
    mark.target = target
    menu.addItem(mark)
    s.opens = { [unowned s] in
      let icon = NSStatusBar.system.statusItem(withLength: NSStatusItem.variableLength)
      icon.button?.title = "Sweep"
      icon.menu = menu
      s.icon = icon
    }
    return column(line)
  },
]
