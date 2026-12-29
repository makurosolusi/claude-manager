import AppKit

// The steps of `--check` for windows and the menu-bar icon. A window is moved, sized, minimised and closed through Accessibility,
// as a program outside does it; where it is then is asked of the window server, and the journal is written by its delegate.
// A scene in which nothing may happen is also done wrongly first, which must be seen.

private let wide = CGSize(width: 1920, height: 1080)

extension Check {
  /// What must be told when somebody does the wrong thing, each in a scene of its own before the real one.
  func windowsMeasured(_ id: String, _ step: String, _ kit: String) throws {
    func gives(_ what: String, _ journal: String, holds: String? = nil, _ act: () throws -> Void) throws {
      try open(id, kit)
      try act()
      if !until(2, { told() == journal }) { throw Verdict.wrong("\(what): journal \(told())") }
      if let holds, main({ self.sweep.stage!.holds }) != holds { throw Verdict.wrong("\(what): holds \(main { self.sweep.stage!.holds } ?? "null")") }
    }
    switch id {
    case "win-two": try placesFree()
    case "win-same": try gives("both buttons", "pressed=left pressed=right") { for nth in 1...2 { try send(window("Twin", nth)) } }
    case "win-none": try gives("the buttons that are there", "pressed=first pressed=second") { try send(main { self.sweep.stage!.window }); try send(window("Second")) }
    case "win-dead":
      try gives("let go", "moved=760,400,420,260", holds: "760,400,420,260") {
        main { self.teller?.home = nil }
        try arrange(step, "Second")
      }
    case "win-size-least":
      try gives("without a least size", "sized=\(sizedTo(200, 150))", holds: "200x150") {
        main { self.sweep.stage!.others[0].minSize = .zero }
        try arrange(step, "Second")
      }
    case "win-half":
      try open(id, kit)
      let half = main { self.leftHalf }
      try write(CGRect(x: half.maxX, y: half.minY, width: half.width, height: half.height), "Second")
      pause(0.5)
      if main({ self.sweep.stage!.holds }) == "left half" { throw Verdict.wrong("the right half counts as the left one") }
    case "win-close-asks":
      try gives("Keep", "pressed=Keep") { try arrange(step, "Second"); try answer("Keep") }
      if main({ self.windows("Second").count }) != 1 { throw Verdict.wrong("Keep closed the window") }
      try gives("Discard", "pressed=Discard closed=-") { try arrange(step, "Second"); try answer("Discard") }
      // The next scene comes while the question is still open.
      try open(id, kit)
      try arrange(step, "Second")
      try windowsGone(kit)
    case "win-min":
      // The next scene comes while the window is still on its way, and once it is minimised.
      for wait in [0, 1.5] {
        try open(id, kit)
        try arrange(step, "Second")
        pause(wait)
        try windowsGone(kit)
      }
    default: return
    }
  }

  /// Answers false for a step of another scene.
  func windowStep(_ step: String, _ verb: String, _ names: [String], _ nth: Int, _ id: String) throws -> Bool {
    if id == "status-menu" { try iconStep(names[0]); return true }
    guard id.hasPrefix("win-") else { return false }
    guard verb == "click" else {
      try arrange(step, names[0])
      try arranged(id, step)
      return true
    }
    if names.count > 1 {
      let there = main { self.windows(names[1]).count }
      if there != (names[1] == "Twin" ? 2 : names[1] == "Third" ? 0 : 1) { throw Verdict.wrong("\(there) windows \"\(names[1])\"") }
      // Which one is meant cannot be said: nothing is pressed.
      if there != 1, !step.contains(" #") { return true }
      let named = try window(names[1], nth)
      main { self.atWork = named }
    }
    try send(main { self.atWork ?? self.sweep.stage!.window })
    return true
  }

  /// The next scene has one window and no icon, whatever the last one left behind.
  func windowsGone(_ kit: String) throws {
    try open("button", kit)
    let left = main { () -> [String] in
      let shown = (CGWindowListCopyWindowInfo(.optionOnScreenOnly, kCGNullWindowID) as? [[String: Any]] ?? []).filter { $0[kCGWindowOwnerPID as String] as? pid_t == getpid() }
      // Accessibility also names the minimised ones.
      return self.reaches().compactMap { $0.read(kAXTitleAttribute) as? String } + (shown.count > 1 ? ["\(shown.count) on the screen"] : []) + (self.icons().isEmpty ? [] : ["an icon"])
    }
    if left != ["Sweep Test"] { throw Verdict.wrong("left behind: \(left)") }
  }

  // MARK: windows

  /// Those of that title, on the screen or minimised, the left one first.
  @MainActor private func windows(_ title: String) -> [NSWindow] {
    NSApp.windows.filter { ($0.isVisible || $0.isMiniaturized) && $0.title == title }.sorted { ($0.frame.minX, -$0.frame.maxY) < ($1.frame.minX, -$1.frame.maxY) }
  }
  private func window(_ title: String, _ nth: Int = 1) throws -> NSWindow {
    let all = main { self.windows(title) }
    guard all.count >= nth else { throw Verdict.wrong("no window \"\(title)\"") }
    return all[nth - 1]
  }
  @MainActor private var teller: WindowTeller? { sweep.stage!.others.first?.delegate as? WindowTeller }
  @MainActor private func reaches() -> [Reach] {
    (Reach(el: AXUIElementCreateApplication(getpid())).read(kAXWindowsAttribute) as? [AXUIElement] ?? []).map(Reach.init)
  }
  private func reach(_ title: String) throws -> Reach {
    guard let one = main({ self.reaches().first { $0.read(kAXTitleAttribute) as? String == title } }) else { throw Verdict.wrong("Accessibility names no window \"\(title)\"") }
    return one
  }

  private func press(_ name: String, in window: NSWindow) throws {
    func found() -> Element? { main { Element(object: window).all().first { $0.role == "AXButton" && $0.names.contains(name) } } }
    guard until(2, { found() != nil }), let button = found() else { throw Verdict.wrong("no \"\(name)\" in \"\(main { window.title })\"") }
    fire { button.press() }
  }
  private func send(_ window: NSWindow) throws { try press("Send", in: window) }
  private func answer(_ name: String) throws {
    let second = try window("Second")
    guard until(2, { main { second.attachedSheet?.isVisible == true } }), let sheet = main({ second.attachedSheet }) else { throw Verdict.wrong("no question") }
    try press(name, in: sheet)
  }

  /// "x,y,w,h" as the window server has it, which counts from the top left corner by itself.
  private func shownAt(_ title: String) throws -> String {
    let window = try window(title)
    return main {
      let info = (CGWindowListCopyWindowInfo(.optionIncludingWindow, CGWindowID(window.windowNumber)) as? [[String: Any]])?.first
      guard let box = info?[kCGWindowBounds as String] as? NSDictionary, let frame = CGRect(dictionaryRepresentation: box) else { return "no frame" }
      return self.text(frame)
    }
  }
  private func text(_ frame: CGRect) -> String { [frame.minX, frame.minY, frame.width, frame.height].map { "\(Int($0.rounded()))" }.joined(separator: ",") }
  /// The second window with another size at the place where it is.
  private func sizedTo(_ width: Int, _ height: Int) -> String {
    let start = main { self.startAt }
    return "\(Int(start.x)),\(Int(start.y)),\(width),\(height)"
  }
  /// Where the second window starts, counted from the top: reckoned from the main window and not read from the second.
  @MainActor private var startAt: CGPoint {
    let first = NSScreen.screens[0], main = sweep.stage!.window.frame, place = freePlace(beside: main, [], in: first.visibleFrame)
    return CGPoint(x: place.minX, y: first.frame.height - place.maxY)
  }
  @MainActor private var leftHalf: CGRect {
    let first = NSScreen.screens[0], free = first.visibleFrame
    return CGRect(x: free.minX, y: first.frame.height - free.maxY, width: (free.width / 2).rounded(.down), height: free.height)
  }

  // MARK: arranging

  private func write(_ frame: CGRect, _ title: String) throws {
    let it = try reach(title)
    var (origin, size) = (frame.origin, frame.size)
    let taken = main { it.set(kAXPositionAttribute, AXValueCreate(.cgPoint, &origin)!) && it.set(kAXSizeAttribute, AXValueCreate(.cgSize, &size)!) }
    if !taken { throw Verdict.wrong("\"\(title)\" takes no frame") }
  }

  /// `window "Second" move 760,400`: what comes after the title.
  private func arrange(_ step: String, _ title: String) throws {
    let words = step.components(separatedBy: "\" ").last!.split(separator: " ").map(String.init), it = try reach(title)
    let numbers = (words.last ?? "").split { $0 == "," || $0 == "x" }.compactMap { Double($0) }
    let taken: Bool
    switch words[0] {
    case "move": var to = CGPoint(x: numbers[0], y: numbers[1]); taken = main { it.set(kAXPositionAttribute, AXValueCreate(.cgPoint, &to)!) }
    case "size": var to = CGSize(width: numbers[0], height: numbers[1]); taken = main { it.set(kAXSizeAttribute, AXValueCreate(.cgSize, &to)!) }
    case "left": try write(main { self.leftHalf }, title); taken = true
    case "min": taken = main { it.set(kAXMinimizedAttribute, true as NSNumber) }
    case "front":
      let window = try window(title)
      if !main({ window.isMiniaturized }) { throw Verdict.wrong("\"\(title)\" is not minimised at the start") }
      taken = main { self.atWork = window; return it.set(kAXMinimizedAttribute, false as NSNumber) }
      if !until(3, { main { !window.isMiniaturized && window.isVisible } }) { throw Verdict.wrong("\"\(title)\" does not come back") }
    case "close":
      guard let button = main({ it.read(kAXCloseButtonAttribute) }) else { throw Verdict.wrong("no button to close \"\(title)\"") }
      fire { AXUIElementPerformAction(button as! AXUIElement, kAXPressAction as CFString) }
      taken = true
    default: throw Verdict.wrong("unknown step \(step)")
    }
    if !taken { throw Verdict.wrong("\"\(title)\" takes no \(words[0])") }
  }

  /// Where the window is after the step of this scene, by the window server.
  private func arranged(_ id: String, _ step: String) throws {
    let start = "\(sizedTo(Int(besideSize.width), Int(besideSize.height)))"
    func ends(_ frame: String) throws {
      pause(0.2)
      if !until(2, { (try? shownAt("Second")) == frame }) { throw Verdict.wrong("it is at \(try shownAt("Second")) and not at \(frame)") }
    }
    switch id {
    case "win-move": try ends("760,400,420,260")
    case "win-size": try ends(sizedTo(500, 320))
    case "win-size-least": try ends(sizedTo(400, 240))
    case "win-half": try ends(text(main { self.leftHalf }))
    case "win-slow":
      try ends(start)
      pause(0.2)
      if !told().isEmpty { throw Verdict.wrong("too early: journal \(told())") }
      try ends("760,400,420,260")
      // Once: a second move is taken back.
      pause(0.5)
      try write(CGRect(x: 800, y: 420, width: 420, height: 260), "Second")
      try ends("760,400,420,260")
    case "win-dead":
      try ends(start)
      var big = CGSize(width: 500, height: 320)
      let it = try reach("Second")
      if !main({ it.set(kAXSizeAttribute, AXValueCreate(.cgSize, &big)!) }) { throw Verdict.wrong("it takes no size") }
      try ends(start)
      pause(0.5)
      if !told().isEmpty { throw Verdict.wrong("journal \(told())") }
    case "win-min":
      let second = try window("Second")
      if !until(3, { main { second.isMiniaturized && !second.isVisible } }) { throw Verdict.wrong("it is not minimised") }
    case "win-close": if !until(2, { main { self.windows("Second").isEmpty } }) { throw Verdict.wrong("it is still there") }
    case "win-close-asks":
      let second = try window("Second")
      let asks = until(2) { main { second.attachedSheet.map { sheet in
        let names = Element(object: sheet).all().flatMap(\.names)
        return ["Do you want to keep the changes?", "Keep", "Discard"].allSatisfy(names.contains)
      } == true } }
      if !asks { throw Verdict.wrong("no question with its two buttons") }
      if main({ !second.isVisible }) { throw Verdict.wrong("the window is gone") }
    default: return
    }
  }

  /// On displays of several sizes, also one that does not begin at 0,0, and on this one.
  private func placesFree() throws {
    let displays = [wide, CGSize(width: 1440, height: 810), CGSize(width: 1280, height: 720), CGSize(width: 1024, height: 1290)].map { CGRect(origin: CGPoint(x: -200, y: 70), size: $0) }
    let (size, margin) = main { (Sweep.size, Sweep.margin) }
    for display in displays {
      let own = NSRect(origin: CGPoint(x: display.minX + margin, y: display.maxY - margin - size.height), size: size), one = freePlace(beside: own, [], in: display)
      if !display.contains(one) || one.intersects(own) || one.size != besideSize { throw Verdict.wrong("on \(display.size) the window is at \(one)") }
      if display.width == wide.width || display.height > 1200 {
        let two = freePlace(beside: own, [one], in: display)
        if !display.contains(two) || two.intersects(own) || two.intersects(one) || two.minX <= one.minX && two.minY == one.minY { throw Verdict.wrong("on \(display.size) the other window is at \(two)") }
      }
    }
    try open("win-same", "appkit")
    let (left, right, first, area) = main { (self.windows("Twin")[0].frame, self.windows("Twin")[1].frame, self.sweep.stage!.window.frame, NSScreen.screens[0].visibleFrame) }
    if left.intersects(right) || left.intersects(first) || right.intersects(first) || !area.contains(left) || !area.contains(right) { throw Verdict.wrong("the windows are at \(left) and \(right)") }
    try windowsGone("appkit")
  }

  // MARK: the menu-bar icon

  /// As a program outside finds them.
  @MainActor private func icons() -> [Reach] {
    Reach(el: AXUIElementCreateApplication(getpid())).read("AXExtrasMenuBar").map { Reach(el: $0 as! AXUIElement).inside } ?? []
  }

  /// The menu is asked for and not opened: it would lie over the owner's windows.
  private func iconStep(_ name: String) throws {
    if name == "Sweep" {
      if !until(2, { main { self.icons().contains { $0.names.contains(name) } } }) { throw Verdict.wrong("no icon \"\(name)\" in the menu bar") }
      return
    }
    guard let menu = main({ self.sweep.stage!.icon?.menu }), let at = main({ menu.items.firstIndex { $0.title == name } }) else { throw Verdict.wrong("no \"\(name)\" in the menu") }
    fire { menu.performActionForItem(at: at) }
  }
}
