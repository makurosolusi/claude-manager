import AppKit

// The scenes of scenes.json in AppKit. Every event is written by the action or the delegate call of the control itself.

final class Act: NSObject {
  private let act: () -> Void
  init(_ act: @escaping () -> Void) { self.act = act }
  @objc func fire(_ sender: Any?) { act() }
}

final class Flipped: NSView { override var isFlipped: Bool { true } }

/// An opaque plate that takes the clicks on it, as every view does that lies on top.
final class Plate: NSView {
  override func draw(_ dirty: NSRect) { NSColor.controlColor.setFill(); bounds.fill(); NSColor.separatorColor.setStroke(); NSBezierPath.stroke(bounds) }
  override func mouseDown(with event: NSEvent) {}
}

@MainActor private func label(_ text: String) -> NSTextField { NSTextField(labelWithString: text) }

@MainActor private func button(_ s: Stage, _ title: String, _ act: @escaping () -> Void) -> NSButton {
  let button = NSButton(title: title, target: nil, action: nil)
  wire(s, button, act)
  return button
}

@MainActor private func wire(_ s: Stage, _ control: NSControl, _ act: @escaping () -> Void) {
  let target = Act(act)
  s.keep.append(target)
  control.target = target
  control.action = #selector(Act.fire)
}

@MainActor private func stack(_ way: NSUserInterfaceLayoutOrientation, _ views: [NSView]) -> NSStackView {
  let stack = NSStackView(views: views)
  stack.orientation = way
  stack.alignment = way == .vertical ? .leading : .centerY
  stack.spacing = 12
  return stack
}
@MainActor private func row(_ views: NSView...) -> NSStackView { stack(.horizontal, views) }

@MainActor private func pin(_ view: NSView, in parent: NSView, _ inset: CGFloat) {
  view.translatesAutoresizingMaskIntoConstraints = false
  parent.addSubview(view)
  NSLayoutConstraint.activate([
    view.topAnchor.constraint(equalTo: parent.topAnchor, constant: inset), view.leadingAnchor.constraint(equalTo: parent.leadingAnchor, constant: inset),
    view.trailingAnchor.constraint(lessThanOrEqualTo: parent.trailingAnchor, constant: -inset), view.bottomAnchor.constraint(lessThanOrEqualTo: parent.bottomAnchor, constant: -inset),
  ])
}

@MainActor private func column(_ views: NSView...) -> NSView {
  let page = NSView()
  pin(stack(.vertical, views), in: page, 20)
  return page
}

@MainActor private func sized<V: NSView>(_ view: V, _ width: CGFloat, _ height: CGFloat) -> V {
  view.translatesAutoresizingMaskIntoConstraints = false
  NSLayoutConstraint.activate([view.widthAnchor.constraint(equalToConstant: width), view.heightAnchor.constraint(equalToConstant: height)])
  return view
}

@MainActor private func scroller(_ content: NSView, _ width: CGFloat, _ height: CGFloat) -> NSScrollView {
  let scroll = sized(NSScrollView(), width, height), document = Flipped()
  scroll.hasVerticalScroller = true
  scroll.borderType = .bezelBorder
  document.translatesAutoresizingMaskIntoConstraints = false
  scroll.documentView = document
  pin(content, in: document, 8)
  NSLayoutConstraint.activate([
    document.topAnchor.constraint(equalTo: scroll.contentView.topAnchor), document.leadingAnchor.constraint(equalTo: scroll.contentView.leadingAnchor),
    document.widthAnchor.constraint(equalTo: scroll.contentView.widthAnchor), document.bottomAnchor.constraint(equalTo: content.bottomAnchor, constant: 8),
  ])
  return scroll
}

// MARK: buttons

@MainActor private func counter(clock: Bool = false) -> Maker {
  { s in
    let count = label("Count 0")
    return column(button(s, "Add one") { s.press(); count.stringValue = "Count \(s.count)" }, clock ? row(count, ticking(s)) : count)
  }
}

@MainActor private func ticking(_ s: Stage) -> NSTextField {
  let clock = label("Clock 0")
  s.every(200) { s.clock += 1; clock.stringValue = "Clock \(s.clock)" }
  return clock
}

/// Changes itself through the usual action and raises afterwards, or raises at once and takes no click or key either.
final class Raising: NSButton {
  var actsFirst = false
  override func mouseDown(with event: NSEvent) { if actsFirst { super.mouseDown(with: event) } }
  override func performClick(_ sender: Any?) { if actsFirst { super.performClick(sender) } }
  override class var cellClass: AnyClass? { get { RaisingCell.self } set {} }
}

/// The Accessibility element of a button is its cell, so the press arrives here.
final class RaisingCell: NSButtonCell {
  override func accessibilityPerformPress() -> Bool {
    (controlView as? NSButton)?.performClick(nil)
    NSException(name: .genericException, reason: "Sweep Test: this press answers with an error").raise()
    return false
  }
}

@MainActor private func raising(_ title: String, actsFirst: Bool) -> Maker {
  { s in
    let box = Raising(checkboxWithTitle: title, target: nil, action: nil)
    box.actsFirst = actsFirst
    wire(s, box) { s.say("pressed") } // also by a mouse click, which is a real change
    return column(box)
  }
}

@MainActor private func check(_ start: Bool) -> Maker {
  { s in
    let box = NSButton(checkboxWithTitle: "Show grid", target: nil, action: nil)
    box.state = start ? .on : .off
    wire(s, box) { s.say("toggled", box.state == .on ? "on" : "off") }
    return column(box)
  }
}

// MARK: text

/// What the program took over from its fields: only what their delegate was told.
final class Keeper: NSObject, NSTextFieldDelegate, NSTextViewDelegate {
  private let take: (String) -> String?
  /// `take` answers a text when the field has to show another one.
  init(_ take: @escaping (String) -> String?) { self.take = take }
  func controlTextDidChange(_ note: Notification) {
    guard let field = note.object as? NSTextField, let other = take(field.stringValue) else { return }
    field.stringValue = other
  }
  func textDidChange(_ note: Notification) { _ = (note.object as? NSTextView).map { take($0.string) } }
}

final class Field: NSTextField {
  var focused: (() -> Void)?
  override func becomeFirstResponder() -> Bool {
    let took = super.becomeFirstResponder()
    if took { focused?() }
    return took
  }
}

@MainActor private func field(_ s: Stage, _ name: String, _ start: String = "", most: Int = .max, tell: @escaping (String) -> String = { $0 }, then: ((String) -> Void)? = nil) -> (row: NSStackView, field: Field) {
  let field = Field(string: start)
  field.setAccessibilityLabel(name)
  field.cell?.sendsActionOnEndEditing = false // only Enter sends the action
  field.widthAnchor.constraint(equalToConstant: 240).isActive = true
  s.fields.append(name)
  s.texts[name] = start
  let keeper = Keeper { text in
    let kept = String(text.prefix(most))
    s.texts[name] = kept
    s.say("text", tell(kept))
    then?(kept)
    return kept == text ? nil : kept
  }
  s.keep.append(keeper)
  field.delegate = keeper
  return (row(label(name), field), field)
}

@MainActor private func named(_ start: String = "") -> Maker { { s in column(field(s, "Name", start).row) } }

@MainActor private let twoFields: Maker = { s in
  let rows = ["First", "Second"].map { name in
    let made = field(s, name)
    made.field.focused = { s.say("focused", name) }
    return made.row
  }
  return column(rows[0], rows[1])
}

@MainActor private func suggesting(_ s: Stage) -> NSView {
  let page = NSView(), list = Plate(), under = button(s, "Next") { s.say("pressed", "Next") }
  let city = field(s, "City", then: { text in
    list.subviews.forEach { $0.removeFromSuperview() }
    list.isHidden = text.isEmpty
    pin(stack(.vertical, ["North", "South", "Old Town"].map { label("\(text) \($0)") }), in: list, 8)
  })
  list.isHidden = true
  pin(stack(.vertical, [city.row, under]), in: page, 20)
  page.addSubview(sized(list, 240, 110))
  NSLayoutConstraint.activate([list.topAnchor.constraint(equalTo: city.field.bottomAnchor), list.trailingAnchor.constraint(equalTo: city.field.trailingAnchor)])
  under.leadingAnchor.constraint(equalTo: city.field.leadingAnchor).isActive = true
  return page
}

// MARK: lists, tabs, toolbar

final class Rows: NSObject, NSTableViewDataSource, NSTableViewDelegate {
  private let chosen: (String) -> Void
  init(_ chosen: @escaping (String) -> Void) { self.chosen = chosen }
  func numberOfRows(in table: NSTableView) -> Int { 5 }
  func tableView(_ table: NSTableView, viewFor column: NSTableColumn?, row: Int) -> NSView? { NSTextField(labelWithString: "Row \(row + 1)") }
  func tableViewSelectionDidChange(_ note: Notification) {
    guard let table = note.object as? NSTableView, table.selectedRow >= 0 else { return }
    chosen("Row \(table.selectedRow + 1)")
  }
}

final class Tabs: NSObject, NSTabViewDelegate {
  private let chosen: (String) -> Void
  init(_ chosen: @escaping (String) -> Void) { self.chosen = chosen }
  func tabView(_ tabs: NSTabView, didSelect item: NSTabViewItem?) { item.map { chosen($0.label) } }
}

final class Tools: NSObject, NSToolbarDelegate {
  private let id = NSToolbarItem.Identifier("tool"), act: Act
  init(_ act: Act) { self.act = act }
  func toolbarAllowedItemIdentifiers(_ bar: NSToolbar) -> [NSToolbarItem.Identifier] { [id] }
  func toolbarDefaultItemIdentifiers(_ bar: NSToolbar) -> [NSToolbarItem.Identifier] { [id] }
  func toolbar(_ bar: NSToolbar, itemForItemIdentifier id: NSToolbarItem.Identifier, willBeInsertedIntoToolbar: Bool) -> NSToolbarItem? {
    let item = NSToolbarItem(itemIdentifier: id)
    item.label = "Tool"
    item.image = NSImage(systemSymbolName: "wrench", accessibilityDescription: "Tool")
    item.isBordered = true
    item.target = act
    item.action = #selector(Act.fire)
    return item
  }
}

@MainActor private func lines(atEnd: Bool) -> Maker {
  { s in
    let scroll = scroller(stack(.vertical, (1...100).map { label("Line \($0)") }), 400, 380), clip = scroll.contentView
    scroll.setAccessibilityLabel("Lines")
    s.watch(clip)
    if atEnd {
      s.laidOut = {
        clip.scroll(to: NSPoint(x: 0, y: (clip.documentView?.frame.height ?? 0) - clip.bounds.height))
        scroll.reflectScrolledClipView(clip)
      }
    }
    return column(scroll)
  }
}

// MARK: the pointer

final class Hovered: NSButton {
  var hovered: ((Bool) -> Void)?
  override func updateTrackingAreas() {
    super.updateTrackingAreas()
    guard trackingAreas.allSatisfy({ $0.owner !== self }) else { return }
    addTrackingArea(NSTrackingArea(rect: .zero, options: [.mouseEnteredAndExited, .activeAlways, .inVisibleRect], owner: self))
  }
  override func mouseEntered(with event: NSEvent) { hovered?(true) }
  override func mouseExited(with event: NSEvent) { hovered?(false) }
}

private let pieceType = NSPasteboard.PasteboardType("test.sweep.piece")

final class Piece: NSTextField, NSDraggingSource {
  func draggingSession(_ session: NSDraggingSession, sourceOperationMaskFor context: NSDraggingContext) -> NSDragOperation { context == .withinApplication ? .move : [] }
  override func mouseDown(with event: NSEvent) {} // the text itself takes no click
  override func mouseDragged(with event: NSEvent) {
    let carried = NSPasteboardItem()
    carried.setString(stringValue, forType: pieceType) // on the pasteboard of the drag, never the clipboard
    let item = NSDraggingItem(pasteboardWriter: carried)
    item.setDraggingFrame(bounds, contents: bitmapImageRepForCachingDisplay(in: bounds).map { rep in
      cacheDisplay(in: bounds, to: rep)
      let image = NSImage(size: bounds.size)
      image.addRepresentation(rep)
      return image
    })
    beginDraggingSession(with: [item], event: event, source: self)
  }
}

final class DropBox: NSBox {
  var dropped: (() -> Void)?
  override func draggingEntered(_ info: NSDraggingInfo) -> NSDragOperation { .move }
  override func performDragOperation(_ info: NSDraggingInfo) -> Bool { dropped?(); return true }
}

@MainActor private func dragging(takes: Bool) -> Maker {
  { s in
    let piece = sized(Piece(labelWithString: "Piece"), 80, 30), box = sized(DropBox(), 240, 160)
    (piece.drawsBackground, piece.backgroundColor, piece.alignment) = (true, .selectedControlColor, .center)
    box.title = "Box"
    if takes {
      box.registerForDraggedTypes([pieceType])
      box.dropped = { [unowned box] in
        s.say("dropped")
        piece.isHidden = true
        pin(label("Piece is in"), in: box.contentView!, 20)
      }
    }
    return column(piece, box)
  }
}

// MARK: the list

@MainActor let appKitScenes: [String: Maker] = [
  "button": counter(), "button-five": counter(), "button-clock": counter(clock: true),
  "button-dead": { s in column(button(s, "Idle") {}) },
  "button-dead-tip": { s in
    let idle = button(s, "Idle") {}
    idle.toolTip = "A small tip"
    return column(idle)
  },
  "button-dead-clock":{ s in column(button(s, "Idle") {}, ticking(s)) },
  "button-quiet": { s in column(button(s, "Quiet") { s.say("pressed") }) },
  "button-late": { s in
    let end = label("")
    return column(button(s, "Slow") { s.say("pressed"); s.after(1500) { end.stringValue = "Finished" } }, end)
  },
  "button-gone": { s in
    let card = sized(Plate(), 260, 100)
    pin(button(s, "Close card") { s.say("pressed"); card.removeFromSuperview() }, in: card, 30)
    return column(card)
  },
  "button-renames": { s in
    var begin: NSButton!
    begin = button(s, "Begin") { [unowned s] in s.say("pressed"); (s.keep.last as? NSButton)?.title = "Finish" }
    s.keep.append(begin)
    return column(begin)
  },
  "button-window": { s in column(button(s, "Close this") { s.closeWindow() }) },
  "button-grows": { s in column(button(s, "Grow") { s.growWindow() }) },
  "button-sheet": { s in
    column(button(s, "Open sheet") {
      s.say("pressed")
      let sheet = NSWindow(contentRect: NSRect(x: 0, y: 0, width: 300, height: 120), styleMask: [.titled], backing: .buffered, defer: false)
      sheet.isReleasedWhenClosed = false
      sheet.contentView = column(label("Sheet is here"))
      s.window.beginSheet(sheet)
    })
  },
  "button-dialog": { s in
    column(button(s, "Open dialog") {
      s.say("pressed")
      let alert = NSAlert()
      alert.messageText = "Dialog is here"
      alert.runModal()
    })
  },
  "alert-button": { s in
    let alert = NSAlert()
    alert.messageText = "Save it without a site?"
    ["Add site", "Go on"].forEach { alert.addButton(withTitle: $0) }
    timer(0) {
      alert.beginSheetModal(for: s.window) { answer in
        if answer == .alertFirstButtonReturn { s.say("pressed", "Add site") } else if answer == .alertSecondButtonReturn { s.say("pressed", "Go on") }
      }
    }
    return column()
  },
  "button-popover": { s in
    var info: NSButton!
    let popover = NSPopover(), content = NSViewController()
    content.view = column(label("Popover is here"))
    popover.contentViewController = content
    popover.behavior = .semitransient
    s.keep.append(popover)
    info = button(s, "Info") { [unowned s] in
      s.say("pressed")
      if let info = s.keep.last as? NSButton { popover.show(relativeTo: info.bounds, of: info, preferredEdge: .maxY) }
    }
    s.keep.append(info)
    return column(info)
  },
  "button-busy": { s in
    let end = label("")
    return column(button(s, "Work") { s.work(); end.stringValue = "Worked" }, end)
  },
  "button-acts-errors": raising("Acts then errors", actsFirst: true),
  "button-errors": raising("Errors only", actsFirst: false),
  "button-off": { s in
    let off = button(s, "Off now") { s.say("pressed") }
    off.isEnabled = false
    return column(off)
  },
  "button-under": { s in
    let page = Flipped(), under = button(s, "Under") { s.say("pressed") }, plate = Plate(frame: NSRect(x: 20, y: 20, width: 320, height: 120))
    under.setFrameOrigin(NSPoint(x: 60, y: 90))
    page.addSubview(under)
    pin(label("Panel on top"), in: plate, 20)
    page.addSubview(plate)
    return page
  },
  "button-moves": { s in
    let page = Flipped(), line = label("Caught"), mover = button(s, "Mover") { s.say("pressed"); line.stringValue = "Caught" }
    mover.setFrameOrigin(NSPoint(x: 20, y: 20))
    line.setFrameOrigin(NSPoint(x: 20, y: 70))
    line.stringValue = "" // keeps the size of its text
    page.addSubview(mover)
    page.addSubview(line)
    s.slide { mover.setFrameOrigin(NSPoint(x: 20 + $0, y: 20)) }
    return page
  },
  "button-arrives": { s in
    let place = sized(stack(.vertical, []), 300, 40), line = label("")
    s.after(1000) { place.addArrangedSubview(button(s, "Arrives") { s.say("pressed"); line.stringValue = "Welcome" }) }
    return column(place, line)
  },
  "button-second": { s in
    let line = label("")
    let rows = (1...3).map { n in row(label("Row \(n)"), button(s, "Pick") { s.say("pressed", "\(n)"); line.stringValue = "Chosen \(n)" }) }
    return column(rows[0], rows[1], rows[2], line)
  },
  "button-far": { s in
    let line = label("")
    return column(scroller(stack(.vertical, (1...40).map { n in button(s, "Item \(n)") { s.say("pressed", "\(n)"); line.stringValue = "Chosen \(n)" } }), 300, 380), line)
  },
  "toolbar": { s in
    let used = label(""), tools = Tools(Act { s.say("pressed"); used.stringValue = "Tool used" }), bar = NSToolbar(identifier: "sweep")
    s.keep.append(tools)
    bar.delegate = tools
    bar.displayMode = .iconAndLabel
    s.window.toolbar = bar
    return column(used)
  },
  "check-on": check(false), "check-already": check(true), "check-off": check(true),
  "radio": { s in
    let group = ["Low", "Medium", "High"].map { name in
      let radio = NSButton(radioButtonWithTitle: name, target: nil, action: #selector(Act.fire))
      radio.state = name == "Low" ? .on : .off
      return radio
    }
    // Buttons of one group need one action and one parent; each has its own target here.
    group.forEach { radio in wire(s, radio) { [unowned radio] in s.say("chosen", radio.title) } }
    return column(group[0], group[1], group[2])
  },
  "segments": { s in
    let parts = NSSegmentedControl(labels: ["One", "Two", "Three"], trackingMode: .selectOne, target: nil, action: nil)
    parts.selectedSegment = 0
    wire(s, parts) { [unowned parts] in s.say("chosen", parts.label(forSegment: parts.selectedSegment) ?? "") }
    return column(parts)
  },
  "tab": { s in
    let tabs = sized(NSTabView(), 420, 240), chosen = Tabs { s.say("chosen", $0) }
    for (name, text) in [("General", "General is here"), ("Details", "Details are here")] {
      let item = NSTabViewItem()
      item.label = name
      item.view = column(label(text))
      tabs.addTabViewItem(item)
    }
    s.keep.append(chosen)
    tabs.delegate = chosen
    return column(tabs)
  },
  "popup": { s in
    let colours = NSPopUpButton()
    colours.addItems(withTitles: ["Red", "Green", "Blue"])
    colours.setAccessibilityLabel("Colour")
    wire(s, colours) { [unowned colours] in s.say("chosen", colours.titleOfSelectedItem ?? "") }
    return column(row(label("Colour"), colours))
  },
  "menu-bar": counting(key: ""), "shortcut": counting(key: "h"),
  "shortcut-dead": { _ in column(label("Nothing listens")) },
  "menu-right": { s in
    let marked = label(""), card = sized(button(s, "Card") { s.say("pressed", "Card") }, 160, 60), menu = NSMenu()
    let mark = NSMenuItem(title: "Mark", action: #selector(Act.fire), keyEquivalent: ""), target = Act { s.say("pressed", "Mark"); marked.stringValue = "Marked" }
    s.keep.append(target)
    mark.target = target
    menu.addItem(mark)
    card.menu = menu
    return column(card, marked)
  },
  "more": { s in
    let text = label("Options are here"), more = button(s, "") {}
    more.setButtonType(.pushOnPushOff)
    more.bezelStyle = .disclosure
    more.setAccessibilityLabel("Options")
    text.isHidden = true
    wire(s, more) { [unowned more] in
      s.say("toggled", more.state == .on ? "on" : "off")
      text.isHidden = more.state != .on
    }
    return column(row(more, label("Options")), text)
  },
  "row": { s in
    let table = NSTableView(), rows = Rows { s.say("chosen", $0) }, scroll = sized(NSScrollView(), 300, 200)
    s.keep.append(rows)
    table.addTableColumn(NSTableColumn(identifier: .init("name")))
    table.headerView = nil
    (table.dataSource, table.delegate) = (rows, rows)
    scroll.documentView = table
    return column(scroll)
  },
  "fill": named(), "fill-over": named("Old text"), "fill-same": named("Rina"), "fill-accents": named(), "type": named(),
  "fill-three": { s in
    let rows = ["Name", "City", "Street"].map { name in field(s, name, tell: { "\(name): \($0)" }).row }
    return column(rows[0], rows[1], rows[2])
  },
  "fill-cut": { s in column(field(s, "Short", most: 3).row) },
  "fill-fixed": { s in
    let made = field(s, "Fixed", "Stays")
    made.field.isEditable = false
    made.field.isSelectable = true
    return column(made.row)
  },
  "fill-lines": { s in
    let scroll = NSTextView.scrollableTextView(), text = scroll.documentView as! NSTextView
    text.setAccessibilityLabel("Notes")
    s.fields = ["Notes"]
    let keeper = Keeper { s.texts["Notes"] = $0; s.say("text", $0); return nil }
    s.keep.append(keeper)
    text.delegate = keeper
    return column(label("Notes"), sized(scroll, 400, 200))
  },
  "fill-suggests": suggesting,
  "focus": twoFields, "tab-key": twoFields,
  "enter-key": { s in
    let made = field(s, "Item"), added = label("")
    wire(s, made.field) { s.say("entered"); added.stringValue = "Added" }
    return column(made.row, added)
  },
  "scroll": lines(atEnd: false), "scroll-end": lines(atEnd: true),
  "wait-text": { s in
    let text = label("")
    s.after(1000) { text.stringValue = "Ready for you, Rina"; s.say("shown") }
    return column(text)
  },
  "wait-gone": { s in
    let text = label("Loading")
    s.after(1000) { text.removeFromSuperview(); s.say("gone") }
    return column(text)
  },
  "wait-never": { _ in column(label("Nothing comes")) },
  "double": { s in
    let line = label("")
    return column(sized(button(s, "Card") { s.clicked { line.stringValue = $0 } }, 160, 60), line)
  },
  "hover": { s in
    let hint = label(""), card = sized(Hovered(title: "Card", target: nil, action: nil), 160, 60)
    card.hovered = { inside in
      if inside { s.say("hovered") }
      hint.stringValue = inside ? "Hint is here" : ""
    }
    s.avoidPointer()
    return column(sized(NSView(), 1, s.place), card, hint)
  },
  "drag": dragging(takes: true), "drag-dead": dragging(takes: false),
]

@MainActor private func counting(key: String) -> Maker {
  { s in
    let count = label("Count 0")
    s.tool = (key, { s.press(); count.stringValue = "Count \(s.count)" })
    return column(count)
  }
}
