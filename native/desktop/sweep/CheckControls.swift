import AppKit

// The steps of `--check` that mark, set and pick. Written through Accessibility as a program outside does it, so that a dead twin
// is seen to say yes; what came of it is judged by the journal alone.

/// One element of this process, by the interface that programs outside have.
@MainActor struct Reach {
  let el: AXUIElement
  func read(_ what: String) -> AnyObject? {
    var value: AnyObject?
    return AXUIElementCopyAttributeValue(el, what as CFString, &value) == .success ? value : nil
  }
  var role: String { read(kAXRoleAttribute) as? String ?? "" }
  var names: [String] { [kAXTitleAttribute, kAXDescriptionAttribute, kAXValueAttribute].compactMap { read($0) as? String } + [(read(kAXTitleUIElementAttribute)).flatMap { Reach(el: $0 as! AXUIElement).read(kAXValueAttribute) as? String }].compactMap { $0 } }
  var inside: [Reach] { (read(kAXChildrenAttribute) as? [AXUIElement] ?? []).map(Reach.init) }
  /// The first that fits, from the top down, each element once: the tree may lead back to where it began, see `Check.blind`.
  /// `rows` false leaves out what lies in the rows of a table: there may be thousands.
  func first(rows: Bool = true, _ fits: (Reach) -> Bool) -> Reach? {
    var seen: Set<AXUIElement> = [], next = [self]
    while let it = next.popLast() {
      guard seen.insert(it.el).inserted else { continue }
      if fits(it) { return it }
      if rows || it.role != kAXRowRole { next += it.inside.reversed() }
    }
    return nil
  }
  /// The first of these roles with that name.
  func find(_ name: String, _ roles: Set<String>) -> Reach? { first(rows: false) { roles.contains($0.role) && $0.names.contains(name) } }
  func settable(_ what: String) -> Bool {
    var can: DarwinBoolean = false
    return AXUIElementIsAttributeSettable(el, what as CFString, &can) == .success && can.boolValue
  }
  /// What a program outside is told: true when it may write there and got no error.
  func set(_ what: String, _ value: AnyObject) -> Bool { settable(what) && AXUIElementSetAttributeValue(el, what as CFString, value) == .success }
}

extension Check {
  /// Answers false for a step that is none of these.
  func controlStep(_ step: String, _ verb: String, _ names: [String], _ id: String) throws -> Bool {
    let name = names.first ?? "", missing = Verdict.wrong("no \"\(name)\""), refused = Verdict.wrong("\"\(name)\" takes no write")
    switch verb {
    case "select", "caret":
      guard let text = main({ self.writer(name) }) else { throw missing }
      let notes = try reach(name, [kAXTextAreaRole])
      let part = part(of: main { text.string } as NSString, step, verb, names)
      if ["text-select", "text-select-dead"].contains(id) {
        // Over two lines with the mouse first: that the living one marks them says that the dead one was really asked.
        drag(main { let box = text.window!.convertToScreen(text.convert(text.bounds, to: nil)); return (NSPoint(x: box.minX + 40, y: box.maxY - 8), NSPoint(x: box.minX + 200, y: box.maxY - 24)) })
        if main({ text.selectedRange().length > 4 }) != (id == "text-select") { throw Verdict.wrong("the mouse marked \(main { text.selectedRange() })") }
      }
      guard main({ var part = part; return notes.set(kAXSelectedTextRangeAttribute, AXValueCreate(.cfRange, &part)!) }) else { throw refused }
      pause(0.05)
      if id == "text-select-dead", main({ text.selectedRange() }) != NSRange(location: 0, length: 4) { throw Verdict.wrong("the mark is another one") }
    case "set":
      let value = step.split(separator: " ").last!
      let control = try reach(name, [kAXSliderRole, kAXIncrementorRole, "AXDateTimeArea"])
      let date = dates(value.contains(":") ? "HH:mm" : "yyyy-MM-dd").date(from: String(value)), amount = Double(value.replacingOccurrences(of: "%", with: ""))
      if id == "set-slider" {
        // By its knob first: that the living one moves says that the dead one was really dragged.
        try slide(0.2)
        if !until(1, { main { control.read(kAXValueAttribute) as? Double }.map { abs($0 - 20) < 1 } == true }) { throw Verdict.wrong("the knob does not move") }
      }
      let written = main { control.set(kAXValueAttribute, date.map { $0 as NSDate } ?? amount! as NSNumber) }
      if !written, let amount, id == "set-stepper" {
        // As a person does it, one step after the other.
        for _ in 0..<20 where main({ control.read(kAXValueAttribute) as? Double }) != amount { _ = main { AXUIElementPerformAction(control.el, kAXIncrementAction as CFString) } }
      } else if !written, let amount, id == "set-slider" {
        try slide(amount / 100) // SwiftUI's own slider takes no write at all
      } else if !written { throw refused }
      pause(0.05)
      guard id == "set-slider-dead" else { return true }
      func still(_ after: String) throws { if main({ control.read(kAXValueAttribute) as? Double }) != 10 { throw Verdict.wrong("the slider is not at 10 after \(after)") } }
      try still("the write")
      _ = main { AXUIElementPerformAction(control.el, kAXIncrementAction as CFString) }
      try still("a step")
      try slide(0.5)
      try still("the knob")
    case "pick" where names.count == 2 && !["rows-far", "crowd-far"].contains(id):
      try choose(names[1], in: name, dead: id == "pick-dead")
    case "pick": try mark(Array(names.dropFirst()))
    // Not by the mouse: behind other programs a table takes no click from inside.
    case "click row": try mark(names)
    case "click" where id == "outline-open" && name == "Bali":
      guard until(1, { main { !self.named(name).isEmpty } }) else { throw missing }
      try mark(names)
    case "click" where id == "table-head":
      guard main({ !self.named(name).isEmpty }) else { throw missing }
      main {
        let window = self.sweep.stage!.window, at = window.convertPoint(fromScreen: self.named(name)[0].middle), down = self.mouseEvent(.leftMouseDown, at, window, 1)
        NSApp.postEvent(self.mouseEvent(.leftMouseUp, at, window, 1), atStart: false)
        self.press(down, at: at, in: window)
      }
    case "menu":
      let path = name.components(separatedBy: " > ")
      let item = main { () -> NSMenuItem? in path.dropFirst().reduce(NSApp.mainMenu!.item(withTitle: path[0])) { $0?.submenu?.item(withTitle: $1) } }
      guard let item else { throw missing }
      if main({ item.isEnabled }) == (id == "menu-off") { throw Verdict.wrong("\"\(name)\" is \(id == "menu-off" ? "not " : "")greyed") }
      fire { item.menu!.performActionForItem(at: item.menu!.index(of: item)) }
    case "click" where id == "button-far-plain":
      let item = try reach(name, [kAXButtonRole])
      let offers = main { () -> Bool in
        var actions: CFArray?
        return AXUIElementCopyActionNames(item.el, &actions) == .success && (actions as! [String]).contains("AXScrollToVisible")
      }
      if offers { throw Verdict.wrong("\"\(name)\" offers to be scrolled into view") }
      return false
    case "drag" where id == "table-column":
      guard main({ !self.named(names[0]).isEmpty && !self.named(names[1]).isEmpty }) else { throw missing }
      drag(main { (self.named(names[0])[0].middle, self.named(names[1])[0].middle) })
    case "key cmd+right": key("\u{F703}", 124, [.command, .function])
    case "key alt+shift+right": key("\u{F703}", 124, [.option, .shift, .function])
    default: return false
    }
    return true
  }

  /// The windows of this process as a program outside has them.
  @MainActor var reaches: [Reach] {
    (Reach(el: AXUIElementCreateApplication(getpid())).read(kAXWindowsAttribute) as? [AXUIElement] ?? []).map(Reach.init)
  }
  /// While the screen is locked macOS names the program itself in place of each of its windows, and so its own child.
  @MainActor var blind: Bool { reaches.first?.role == kAXApplicationRole }
  /// What Accessibility does not find is only wrong where it finds windows at all.
  func unseen(_ what: String) -> Verdict { main { self.blind } ? .skipped("Accessibility shows no window while the screen is locked") : .wrong(what) }
  private func reach(_ name: String, _ roles: Set<String>) throws -> Reach {
    var found: Reach?
    _ = until(2) { found = main { self.reaches.first?.find(name, roles) }; return found != nil }
    guard let found else { throw unseen("no \"\(name)\" for Accessibility") }
    return found
  }

  /// Opens the pop-up and presses the item, as a program outside does it. The item acts only once the menu has closed.
  private func choose(_ item: String, in name: String, dead: Bool = false) throws {
    let list = try reach(name, [kAXPopUpButtonRole])
    func shown() -> String { main { list.read(kAXValueAttribute) as? String ?? "" } }
    let before = shown()
    fire { AXUIElementPerformAction(list.el, kAXPressAction as CFString) }
    var there: Reach?
    guard until(2, { there = main { list.find(item, [kAXMenuItemRole]) }; return there != nil }), let there else { throw Verdict.wrong("no menu with \"\(item)\"") }
    pause(0.1)
    fire { AXUIElementPerformAction(there.el, kAXPressAction as CFString) }
    pause(1)
    if shown() != (dead ? before : item) { throw Verdict.wrong("it shows \(shown())") }
    guard dead else { return }
    // The other ways to the same item: the choice of the menu itself, which mouse and keyboard end in, and a written value.
    let atOnce = main { () -> String? in
      let button = self.first(NSPopUpButton.self, in: self.sweep.stage!.window.contentView!)!, menu = button.menu!
      menu.performActionForItem(at: menu.indexOfItem(withTitle: item))
      defer { _ = AXUIElementSetAttributeValue(list.el, kAXValueAttribute as CFString, item as NSString) }
      return button.titleOfSelectedItem
    }
    // Before the loop goes round once more: nobody may see the refused one.
    if atOnce != before { throw Verdict.wrong("it shows \(atOnce ?? "nothing") for a moment") }
    pause(0.5)
    if shown() != before { throw Verdict.wrong("it shows \(shown()) in the end") }
  }

  /// The steps in the page that a program outside does by a write to Accessibility and that need no key: WebKit does not tell
  /// the page of each of them. Answers false for every other step.
  func pageReach(_ step: String, _ verb: String, _ names: [String], _ id: String) throws -> Bool {
    // A date takes no write in a page, and its menus do not open from inside.
    guard ["select", "caret", "fill"].contains(verb) || ["set-slider", "set-number"].contains(id) else { return false }
    let name = names[0]
    let it = try reach(name, [kAXTextAreaRole, kAXTextFieldRole, kAXSliderRole, kAXIncrementorRole])
    // Without the focus a page takes the write and changes nothing.
    _ = main { it.set(kAXFocusedAttribute, true as NSNumber) }
    pause(0.1)
    switch verb {
    case "select", "caret":
      let part = part(of: main { it.read(kAXValueAttribute) as? String ?? "" } as NSString, step, verb, names)
      guard main({ var part = part; return it.set(kAXSelectedTextRangeAttribute, AXValueCreate(.cfRange, &part)!) }) else { throw Verdict.wrong("\"\(name)\" takes no write") }
      pause(0.2)
      if verb == "caret" { return true }
      // An event that comes after all must not tell the same mark again.
      _ = script("document.dispatchEvent(new Event('selectionchange'))")
      pause(0.2)
      if told().components(separatedBy: "marked=").count != 2 { throw Verdict.wrong("one mark, journal \(told())") }
      return true
    case "set" where id == "set-slider":
      let value = Double(step.split(separator: " ").last!.dropLast())!
      for _ in 0..<20 where main({ (it.read(kAXValueAttribute) as? NSNumber)?.doubleValue ?? value }) < value {
        _ = main { AXUIElementPerformAction(it.el, kAXIncrementAction as CFString) }
        pause(0.05)
      }
      return true
    default: return main { it.set(kAXValueAttribute, (verb == "fill" ? names[1] : String(step.split(separator: " ").last!)) as NSString) }
    }
  }

  private func part(of all: NSString, _ step: String, _ verb: String, _ names: [String]) -> CFRange {
    let from = all.range(of: names[1])
    if verb == "caret" { return CFRange(location: step.contains("\" after \"") ? NSMaxRange(from) : from.location, length: 0) }
    return CFRange(location: from.location, length: NSMaxRange(all.range(of: names.last!)) - from.location)
  }

  /// Marks these rows and no other, all in one write.
  private func mark(_ names: [String]) throws {
    guard let list = main({ self.reaches.first?.find([kAXTableRole, kAXOutlineRole]) }) else { throw unseen("no list") }
    // A group that opens has its rows a moment later.
    let written = until(2) { main {
      let rows = list.read(kAXRowsAttribute) as? [AXUIElement] ?? []
      let these = names.compactMap { name -> AXUIElement? in
        if name.hasPrefix("Row "), let n = Int(name.dropFirst(4)) { return n <= rows.count ? rows[n - 1] : nil }
        return rows.first { Reach(el: $0).shows(name) }
      }
      return these.count == names.count && list.set(kAXSelectedRowsAttribute, these as CFArray)
    } }
    if !written { throw Verdict.wrong("the list takes no marked rows") }
    pause(0.05)
  }

  /// What lies there gets it directly: behind other programs a window keeps the first click on a text or a table for itself.
  @MainActor func press(_ down: NSEvent, at: NSPoint, in window: NSWindow) {
    window.contentView!.hitTest(at)?.mouseDown(with: down)
  }

  /// The knob to this part of its way, by the calls that the mouse makes in the end: the loop of a slider takes no posted events.
  private func slide(_ part: Double) throws {
    let there = main { () -> Bool in
      guard let slider = self.first(NSSlider.self, in: self.sweep.stage!.window.contentView!), let cell = slider.cell as? NSSliderCell else { return false }
      let knob = cell.knobRect(flipped: slider.isFlipped), way = slider.bounds.width - knob.width
      let from = NSPoint(x: knob.midX, y: knob.midY), to = NSPoint(x: knob.width / 2 + way * part, y: knob.midY)
      _ = cell.startTracking(at: from, in: slider)
      _ = cell.continueTracking(last: from, current: to, in: slider)
      cell.stopTracking(last: to, current: to, in: slider, mouseIsUp: true)
      slider.sendAction(slider.action, to: slider.target)
      return true
    }
    if !there { throw Verdict.wrong("no slider") }
    pause(0.05)
  }

  /// With the button of the mouse down from here to there, in screen points. The pointer itself stays where it is.
  private func drag(_ way: (from: NSPoint, to: NSPoint)) {
    let (window, from, to) = main { let window = self.sweep.stage!.window; return (window, window.convertPoint(fromScreen: way.from), window.convertPoint(fromScreen: way.to)) }
    // The control waits for the rest in a loop of its own: one after the other, as a hand does it.
    fire { self.press(self.mouseEvent(.leftMouseDown, from, window, 1), at: from, in: window) }
    for part in 1...10 {
      let at = NSPoint(x: from.x + (to.x - from.x) * CGFloat(part) / 10, y: from.y + (to.y - from.y) * CGFloat(part) / 10)
      main { NSApp.postEvent(self.mouseEvent(.leftMouseDragged, at, window, 1), atStart: false) }
      pause(0.02)
    }
    main { NSApp.postEvent(self.mouseEvent(.leftMouseUp, to, window, 1), atStart: false) }
    pause(0.1)
  }
}

private extension Reach {
  func find(_ roles: Set<String>) -> Reach? { first { roles.contains($0.role) } }
  func shows(_ name: String) -> Bool { first { $0.names.contains(name) } != nil }
}
