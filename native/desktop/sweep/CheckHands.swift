import AppKit

// The steps of `--check` for what a hand does. Each gesture is also made too short or too early, which must tell something
// else, and a dead twin gets the very gesture that its living one was seen to take.

extension Check {
  /// What must not count, each in a scene of its own before the real one.
  func handsMeasured(_ id: String, _ kit: String) throws {
    func gives(_ what: String, _ journal: String, _ act: () throws -> Void) throws {
      try open(id, kit)
      try act()
      if !until(1.5, { told() == journal }) { throw Verdict.wrong("\(what): journal \(told())") }
    }
    switch id {
    case "press-hold":
      try gives("a short press", "short=-") { try hold("Mic", 0.3, kit) }
      try gives("a press without the mouse", "short=-") {
        if kit == "webkit" { _ = script("document.querySelector('button').click()") } else { fire { self.named("Mic")[0].press() } }
      }
    case "key-hold": try gives("a short press", "short=-") { try holdSpace(0.4, kit) }
    case "drag-pause":
      try gives("let go at once", "too soon=-") { try carry(0.1, kit) }
      try gives("moved until the end", "too soon=-") { try carry(1, kit, moving: true) }
    case "click-middle": try gives("the left button", "pressed=left") { _ = script("document.querySelector('a').click()") }
    case "scroll-zoom": try gives("the wheel alone", "") { _ = script(wheel(-100, cmd: false)); pause(0.2) }
    default: return
    }
  }

  /// Answers false for a step that is none of these.
  func handStep(_ verb: String, _ names: [String], _ id: String, _ kit: String) throws -> Bool {
    let name = names.first ?? ""
    switch verb {
    case "triple" where kit == "webkit":
      // The page gets it from the view that would get it from the window.
      guard let box = script("(() => { const b = document.querySelector('textarea').getBoundingClientRect(); return [b.x + b.width / 2, b.y + b.height / 2]; })()") as? [Double] else { throw Verdict.wrong("no \"\(name)\"") }
      for clicks in 1...3 {
        main {
          let web = self.sweep.web!, window = self.sweep.stage!.window, at = web.convert(NSPoint(x: box[0], y: box[1]), to: nil)
          web.mouseDown(with: self.mouseEvent(.leftMouseDown, at, window, clicks))
          web.mouseUp(with: self.mouseEvent(.leftMouseUp, at, window, clicks))
        }
        pause(0.05)
      }
    case "triple":
      guard let text = main({ self.writer(name) }) else { throw Verdict.wrong("no \"\(name)\"") }
      let window = main { self.sweep.stage!.window }, at = main { text.convert(NSPoint(x: text.visibleRect.midX, y: text.visibleRect.midY), to: nil) }
      for clicks in 1...3 {
        main {
          NSApp.postEvent(self.mouseEvent(.leftMouseUp, at, window, clicks), atStart: false)
          self.press(self.mouseEvent(.leftMouseDown, at, window, clicks), at: at, in: window)
        }
        pause(0.05)
      }
    case "middle":
      let kinds = "['mousedown', 'mouseup', 'auxclick']"
      _ = script("for (const kind of \(kinds)) document.querySelector('a').dispatchEvent(new MouseEvent(kind, { button: 1, bubbles: true, cancelable: true }))")
    case "click" where id.hasPrefix("press-hold"): try hold(name, 2, kit)
    // The menu is asked for and not opened: it would lie over the owner's windows.
    case "click" where id == "menu-right-ctrl" && name == "Notes": throw Verdict.skipped("a click with ctrl opens a menu over every window")
    case "drag" where id == "drag-pause": try carry(1, kit)
    case "scroll" where id != "scroll" && id != "scroll-end": try roll(names, id, kit)
    case "key right x5":
      for _ in 1...5 { stroke("ArrowRight", "\u{F703}", 124, kit) }
      stroke("ArrowRight", "\u{F703}", 124, kit, again: true) // the repeat of a held key is no sixth press
    case "key space --for 2s": try holdSpace(2, kit)
    default: return false
    }
    return true
  }

  // MARK: hold

  private func hold(_ name: String, _ seconds: Double, _ kit: String) throws {
    if kit == "webkit" {
      func part(_ kinds: String) { _ = script("for (const kind of [\(kinds)]) document.querySelector('button').dispatchEvent(new MouseEvent(kind, { button: 0, detail: 1, bubbles: true }))") }
      part("'mousedown'")
      pause(seconds)
      return part("'mouseup', 'click'")
    }
    guard until(1, { main { !self.named(name).isEmpty } }) else { throw Verdict.wrong("no \"\(name)\"") }
    let (window, at) = main { let window = self.sweep.stage!.window; return (window, window.convertPoint(fromScreen: self.named(name)[0].middle)) }
    guard let under = main({ window.contentView!.hitTest(at) }) else { throw Verdict.wrong("nothing under the pointer") }
    fire { self.press(self.mouseEvent(.leftMouseDown, at, window, 1), at: at, in: window) }
    pause(seconds)
    main {
      let up = self.mouseEvent(.leftMouseUp, at, window, 1)
      if under is NSControl { NSApp.postEvent(up, atStart: false) } else { under.mouseUp(with: up) } // a control waits for it in its own loop
    }
    pause(0.1)
  }

  /// The space bar with the repeats that macOS makes.
  private func holdSpace(_ seconds: Double, _ kit: String) throws {
    let end = now + seconds
    stroke(" ", " ", 49, kit, up: false)
    while now < end { pause(0.1); stroke(" ", " ", 49, kit, again: true) }
    stroke(" ", " ", 49, kit, down: false)
  }

  /// One key, down and up. `again`: only a repeat of the one that is down.
  private func stroke(_ web: String, _ text: String, _ code: UInt16, _ kit: String, down: Bool = true, up: Bool = true, again: Bool = false) {
    if kit == "webkit" {
      if down { _ = script("document.activeElement.dispatchEvent(new KeyboardEvent('keydown', { key: '\(web)', repeat: \(again), bubbles: true, cancelable: true }))") }
      if up, !again { _ = script("document.activeElement.dispatchEvent(new KeyboardEvent('keyup', { key: '\(web)', bubbles: true }))") }
      return
    }
    let flags: NSEvent.ModifierFlags = code == 49 ? [] : [.function, .numericPad]
    if down { main { self.sweep.stage!.window.sendEvent(self.keyEvent(text, code, flags, again: again)) } }
    if up, !again { main { self.sweep.stage!.window.sendEvent(self.keyEvent(text, code, flags, .keyUp)) } }
    pause(0.02)
  }

  // MARK: carry

  /// The card over the box, still there for so long, and let go. In AppKit from where the drag of macOS calls the box on.
  private func carry(_ rests: Double, _ kit: String, moving: Bool = false) throws {
    let box = kit == "webkit" ? nil : main { self.first(DropBox.self, in: self.sweep.stage!.window.contentView!) }
    if kit != "webkit", box == nil { throw Verdict.wrong("no box") }
    func over(_ kind: String, _ x: Int) {
      if let box { main { let at = NSPoint(x: x, y: 100); kind == "dragenter" ? box.enter(at) : kind == "drop" ? _ = box.drop(at) : box.over(at) } } else {
        _ = script("document.querySelector('.drag').lastChild.dispatchEvent(new DragEvent('\(kind)', { clientX: \(x), clientY: 100, bubbles: true, cancelable: true }))")
      }
    }
    var x = 100
    over("dragenter", x)
    let end = now + rests
    while now < end { if moving { x += 5 }; over("dragover", x); pause(0.05) }
    over("drop", x)
  }

  // MARK: roll

  private func wheel(_ by: Int, cmd: Bool) -> String {
    "document.querySelector('.map').dispatchEvent(new WheelEvent('wheel', { deltaY: \(by), metaKey: \(cmd), bubbles: true, cancelable: true }))"
  }

  private func roll(_ names: [String], _ id: String, _ kit: String) throws {
    if id == "scroll-to-none" { return } // there is nothing to roll to; no event may come by itself
    if id == "scroll-zoom" { _ = script(wheel(-100, cmd: true)); return }
    let before = holds(kit)
    let expected = ["scroll-bottom-dead": "Item 12", "scroll-to": "out of view", "scroll-to-up": "out of view"][id]
    if expected.map({ $0 != before }) ?? (id == "scroll-right" && before == "Column 12") { throw Verdict.wrong("holds \(before ?? "null") at the start") }
    let back = id == "scroll-top" && before != "Item 1"
    if kit == "webkit" {
      let to = names.count > 1 ? "[...it.children].find((e) => e.textContent === '\(names[1])').scrollIntoView({ block: 'center' })"
        : id == "scroll-right" ? "it.scrollLeft = it.scrollWidth" : "it.scrollTop = \(back ? "0" : "it.scrollHeight")"
      _ = script("{ const it = document.querySelector('.rows,.wide'); \(to) }")
      return pause(0.4)
    }
    guard let table = main({ self.first(NSTableView.self, in: self.sweep.stage!.window.contentView!) }), let area = main({ table.enclosingScrollView }) else { throw Verdict.wrong("no list") }
    if names.count > 1 { main { table.scrollRowToVisible(Int(names[1].dropFirst(5))! - 1) }; return pause(0.1) }
    // By the wheel first and then by the bar: that the living list goes both ways says that the dead one was really asked.
    let dead = id == "scroll-bottom-dead", wide = id == "scroll-right"
    func place() -> CGFloat { main { wide ? area.contentView.bounds.minX : area.contentView.bounds.minY } }
    let start = place(), by: Int32 = back ? 120 : -120
    main {
      let turn = CGEvent(scrollWheelEvent2Source: nil, units: .pixel, wheelCount: 2, wheel1: wide ? 0 : by, wheel2: wide ? by : 0, wheel3: 0)!
      area.scrollWheel(with: NSEvent(cgEvent: turn)!)
    }
    if until(1, { place() != start }) == dead { throw Verdict.wrong("the wheel moved it by \(place() - start)") }
    let bar = main { () -> Reach? in
      let window = (Reach(el: AXUIElementCreateApplication(getpid())).read(kAXWindowsAttribute) as? [AXUIElement])?.first.map(Reach.init)
      return window?.bar(wide ? kAXHorizontalScrollBarAttribute : kAXVerticalScrollBarAttribute)
    }
    guard let bar else { throw Verdict.wrong("no scroll bar") }
    if !main({ bar.set(kAXValueAttribute, (back ? 0 : 1) as NSNumber) }) { throw Verdict.wrong("the bar takes no write") }
    pause(0.2)
    if dead {
      main { table.scrollRowToVisible(199) }
      if place() != start || holds(kit) != before { throw Verdict.wrong("the dead list moved") }
      if main({ (bar.read(kAXValueAttribute) as? Double) ?? 0 }) != 0 { throw Verdict.wrong("the bar moved") }
    }
  }

  private func holds(_ kit: String) -> String? { kit == "webkit" ? script("window.sweepHolds()") as? String : main { self.sweep.stage?.holds } }
}

private extension Reach {
  @MainActor func bar(_ which: String) -> Reach? {
    if role == kAXScrollAreaRole, let bar = read(which) { return Reach(el: bar as! AXUIElement) }
    return role == kAXRowRole ? nil : inside.lazy.compactMap { $0.bar(which) }.first
  }
}
