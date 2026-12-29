import AppKit

// The scenes in AppKit in which a text is marked, a value set, or something picked from a list or a menu. Every event is written
// by the control's own action, delegate or notification. A dead twin (Still…) takes every write and every click, and keeps its state.

/// What the text area "Notes" holds at the start in every kit; the page has the same.
let letter = "Dear Rina,\nthe meeting moves to Monday at ten.\nRegards, Bram"

func number(_ value: Double) -> String { String(format: "%g", (value * 100).rounded() / 100) }

/// `2026-01-05` or `09:00` and back, in the calendar of the Mac as the controls show it.
func dates(_ format: String) -> DateFormatter {
  let dates = DateFormatter()
  (dates.locale, dates.dateFormat) = (Locale(identifier: "en_US_POSIX"), format)
  return dates
}

// MARK: text

/// `still`: every way to mark ends in this one call, by hand, by keys and by Accessibility.
final class StillText: NSTextView {
  var still = false
  override func setSelectedRanges(_ ranges: [NSValue], affinity: NSSelectionAffinity, stillSelecting: Bool) {
    if !still { super.setSelectedRanges(ranges, affinity: affinity, stillSelecting: stillSelecting) }
  }
}

@MainActor private func notes(still: Bool = false) -> Maker {
  { s in
    let scroll = sized(NSScrollView(), 400, 200), text = StillText(frame: NSRect(x: 0, y: 0, width: 380, height: 200))
    (scroll.hasVerticalScroller, scroll.borderType, scroll.documentView) = (true, .bezelBorder, text)
    (text.isVerticallyResizable, text.autoresizingMask, text.allowsUndo) = (true, .width, true)
    // What the Mac would change by itself while somebody types is no answer of the step.
    (text.isAutomaticSpellingCorrectionEnabled, text.isAutomaticTextReplacementEnabled, text.isAutomaticTextCompletionEnabled) = (false, false, false)
    text.string = letter
    text.setAccessibilityLabel("Notes")
    text.setSelectedRange(NSRange(location: 0, length: still ? 4 : 0))
    text.still = still
    (s.fields, s.texts) = (["Notes"], ["Notes": letter])
    let keeper = Keeper { s.texts["Notes"] = $0; s.say("text", $0); return nil }
    s.keep.append(keeper)
    text.delegate = keeper
    s.watchMarks()
    return column(label("Notes"), scroll)
  }
}

// MARK: values

final class StillPopUp: NSPopUpButtonCell {
  var still = false
  override func select(_ item: NSMenuItem?) { if !still { super.select(item) } }
  override func selectItem(at index: Int) { if !still { super.selectItem(at: index) } }
}

@MainActor private func popUp(_ name: String, _ choices: [String], _ start: String, still: Bool = false) -> Maker {
  { s in
    let list = NSPopUpButton(), cell = StillPopUp(textCell: "", pullsDown: false)
    list.cell = cell
    list.addItems(withTitles: choices)
    list.selectItem(withTitle: start)
    cell.still = still
    list.setAccessibilityLabel(name)
    s.known["picked"] = start
    wire(s, list) { [unowned list] in s.changed("picked", list.titleOfSelectedItem ?? "") }
    return column(row(label(name), list))
  }
}

final class StillSlider: NSSliderCell {
  var still = false
  override var doubleValue: Double { get { super.doubleValue } set { if !still { super.doubleValue = newValue } } }
  override var floatValue: Float { get { super.floatValue } set { if !still { super.floatValue = newValue } } }
  override var integerValue: Int { get { super.integerValue } set { if !still { super.integerValue = newValue } } }
  override var intValue: Int32 { get { super.intValue } set { if !still { super.intValue = newValue } } }
  override var objectValue: Any? { get { super.objectValue } set { if !still { super.objectValue = newValue } } }
  // The knob moves past all of these: the mouse is not followed at all.
  override func continueTracking(last: NSPoint, current: NSPoint, in view: NSView) -> Bool { still || super.continueTracking(last: last, current: current, in: view) }
  override func stopTracking(last: NSPoint, current: NSPoint, in view: NSView, mouseIsUp: Bool) { if !still { super.stopTracking(last: last, current: current, in: view, mouseIsUp: mouseIsUp) } }
}
final class StillBar: NSSlider { override func mouseDown(with event: NSEvent) {} }

/// "Volume" from 0 to 100, at 10. SwiftUI shows the dead one too: its own slider moves first and asks afterwards.
@MainActor func volume(_ s: Stage, still: Bool) -> NSSlider {
  let slider = still ? StillBar() : NSSlider(), cell = StillSlider()
  slider.cell = cell
  (slider.minValue, slider.maxValue, slider.doubleValue, slider.isContinuous) = (0, 100, 10, true)
  cell.still = still
  slider.setAccessibilityLabel("Volume")
  s.known["set"] = "10"
  return slider
}

@MainActor private func sliding(still: Bool) -> Maker {
  { s in
    let slider = volume(s, still: still), shown = label("10")
    slider.widthAnchor.constraint(equalToConstant: 300).isActive = true
    wire(s, slider) { [unowned slider] in
      shown.stringValue = number(slider.doubleValue)
      s.changed("set", shown.stringValue)
    }
    return column(row(label("Volume"), slider, shown))
  }
}

@MainActor private func dated(_ name: String, _ start: String, _ format: String, _ parts: NSDatePicker.ElementFlags) -> Maker {
  { s in
    let picker = NSDatePicker(), dates = dates(format)
    (picker.datePickerStyle, picker.datePickerElements) = (.textFieldAndStepper, parts)
    picker.dateValue = dates.date(from: start)!
    picker.setAccessibilityLabel(name)
    s.known["set"] = start
    wire(s, picker) { [unowned picker] in s.changed("set", dates.string(from: picker.dateValue)) }
    return column(row(label(name), picker))
  }
}

// MARK: tables

/// Tells which rows are marked, by which column it is sorted and how the columns stand, each time out of the table itself.
final class Grid: NSObject, NSTableViewDataSource, NSTableViewDelegate {
  private let s: Stage, titles: [String], rich: Bool
  private var rows: [[String]]
  init(_ s: Stage, _ titles: [String], _ rows: [[String]], rich: Bool) { (self.s, self.titles, self.rows, self.rich) = (s, titles, rows, rich) }

  func numberOfRows(in table: NSTableView) -> Int { rows.count }
  func tableView(_ table: NSTableView, viewFor column: NSTableColumn?, row: Int) -> NSView? {
    let text = label(rows[row][titles.firstIndex(of: column!.title)!])
    return rich ? pictured(text) : text
  }
  /// A picture, a group and the text: as many elements as a row of the Finder has.
  @MainActor private func pictured(_ text: NSTextField) -> NSView {
    let picture = NSImageView(image: NSImage(systemSymbolName: "doc", accessibilityDescription: "Document")!), group = NSView()
    group.setAccessibilityElement(true)
    group.setAccessibilityRole(.group)
    return stack(.horizontal, [picture, sized(group, 8, 8), text])
  }
  func tableViewSelectionDidChange(_ note: Notification) {
    guard titles.count == 1, let table = note.object as? NSTableView else { return }
    s.changed("marked", table.selectedRowIndexes.map { rows[$0][0] }.joined(separator: ", "))
  }
  func tableView(_ table: NSTableView, sortDescriptorsDidChange old: [NSSortDescriptor]) {
    guard let by = table.sortDescriptors.first, let title = by.key, let at = titles.firstIndex(of: title) else { return }
    rows.sort { $0[at].localizedStandardCompare($1[at]) == (by.ascending ? .orderedAscending : .orderedDescending) }
    table.reloadData()
    s.say("sorted", title)
  }
  func tableViewColumnDidMove(_ note: Notification) {
    (note.object as? NSTableView).map { s.changed("moved", $0.tableColumns.map(\.title).joined(separator: ", ")) }
  }
}

@MainActor private func table(_ s: Stage, _ titles: [String], _ rows: [[String]], rich: Bool = false) -> NSScrollView {
  let table = NSTableView(), grid = Grid(s, titles, rows, rich: rich), scroll = sized(NSScrollView(), 400, 300)
  s.keep.append(grid)
  for title in titles {
    let column = NSTableColumn(identifier: .init(title))
    (column.title, column.width) = (title, 180)
    if titles.count > 1 { column.sortDescriptorPrototype = NSSortDescriptor(key: title, ascending: true) }
    table.addTableColumn(column)
  }
  if titles.count == 1 { table.headerView = nil }
  (table.dataSource, table.delegate) = (grid, grid)
  table.setAccessibilityLabel(titles.count == 1 ? titles[0] : "Goods")
  (scroll.hasVerticalScroller, scroll.documentView) = (true, table)
  return scroll
}

@MainActor private func files(_ names: [String], several: Bool) -> Maker {
  { s in
    let scroll = table(s, ["Files"], names.map { [$0] })
    (scroll.documentView as! NSTableView).allowsMultipleSelection = several
    s.known["marked"] = ""
    return column(label("Files"), scroll)
  }
}

/// 3000 rows, about a dozen of them in view, and a button under them: who reads every row never gets to it.
@MainActor private let crowd: Maker = { s in
  let line = label("")
  s.known["marked"] = ""
  return column(label("Files"), table(s, ["Files"], (1...3000).map { ["Row \($0)"] }, rich: true), row(button(s, "Close it") { s.say("pressed"); line.stringValue = "Closed" }, line))
}

@MainActor private let goods: Maker = { s in
  s.known["moved"] = "Name, Price"
  return column(table(s, ["Name", "Price"], [["Bread", "3"], ["Apples", "5"], ["Milk", "1"]]))
}

/// The closed group "Trips" with "Bali" in it; its triangle has a name, which AppKit alone does not give it.
final class Outline: NSOutlineView {
  override func makeView(withIdentifier id: NSUserInterfaceItemIdentifier, owner: Any?) -> NSView? {
    let view = super.makeView(withIdentifier: id, owner: owner)
    if id == NSOutlineView.disclosureButtonIdentifier { view?.setAccessibilityLabel("Open Trips") }
    return view
  }
}

final class Trips: NSObject, NSOutlineViewDataSource, NSOutlineViewDelegate {
  private let s: Stage
  init(_ s: Stage) { self.s = s }
  func outlineView(_ outline: NSOutlineView, numberOfChildrenOfItem item: Any?) -> Int { item as? String == "Bali" ? 0 : 1 }
  func outlineView(_ outline: NSOutlineView, child index: Int, ofItem item: Any?) -> Any { item == nil ? "Trips" : "Bali" }
  func outlineView(_ outline: NSOutlineView, isItemExpandable item: Any) -> Bool { item as? String == "Trips" }
  func outlineView(_ outline: NSOutlineView, viewFor column: NSTableColumn?, item: Any) -> NSView? { NSTextField(labelWithString: item as! String) }
  func outlineViewItemDidExpand(_ note: Notification) { s.say("opened", note.userInfo?["NSObject"] as? String) }
  func outlineViewSelectionDidChange(_ note: Notification) {
    guard let outline = note.object as? NSOutlineView else { return }
    s.texts["Trips"] = outline.item(atRow: outline.selectedRow) as? String ?? ""
  }
}

// MARK: buttons and menus

@MainActor private func exporting(off: Bool = false) -> Maker {
  { s in
    let line = label(""), kinds = NSMenu(title: "Export"), export = NSMenuItem(title: "Export", action: nil, keyEquivalent: "")
    kinds.autoenablesItems = false
    for name in ["As Text", "As PDF"] {
      let item = NSMenuItem(title: name, action: #selector(Act.fire), keyEquivalent: ""), target = Act { s.say("chosen", name); line.stringValue = "Exported \(name)" }
      (item.target, item.representedObject) = (target, target) // the item holds its target weakly
      item.isEnabled = !(off && name == "As PDF")
      kinds.addItem(item)
    }
    export.submenu = kinds
    s.file = [export]
    return column(label("A page to export"), line)
  }
}

// MARK: the list

@MainActor let appKitControls: [String: Maker] = [
  "text-select": notes(), "text-select-long": notes(), "text-select-dead": notes(still: true),
  "text-caret": notes(), "text-caret-before": notes(), "text-replace": notes(), "key-caret": notes(), "key-mark": notes(),
  "pick": popUp("Colour", ["Red", "Green", "Blue"], "Green"), "pick-dead": popUp("Colour", ["Red", "Green", "Blue"], "Green", still: true),
  "pick-long": popUp("Town", (1...60).map { "Town \($0)" }, "Town 1"),
  "set-slider": sliding(still: false), "set-slider-dead": sliding(still: true),
  "set-stepper": { s in
    let stepper = NSStepper(), shown = label("3")
    (stepper.minValue, stepper.maxValue, stepper.doubleValue) = (0, 20, 3)
    stepper.setAccessibilityLabel("Count")
    s.known["set"] = "3"
    wire(s, stepper) { [unowned stepper] in
      shown.stringValue = number(stepper.doubleValue)
      s.changed("set", shown.stringValue)
    }
    return column(row(label("Count"), shown, stepper))
  },
  "set-date": dated("Date", "2026-01-05", "yyyy-MM-dd", .yearMonthDay), "set-time": dated("Time", "09:00", "HH:mm", .hourMinute),
  "rows-many": files(["a.txt", "b.txt", "c.txt", "d.txt", "e.txt"], several: true),
  "rows-far": files((1...200).map { "Row \($0)" }, several: false),
  "crowd-button": crowd, "crowd-row": crowd, "crowd-far": crowd,
  "table-head": goods, "table-column": goods,
  "menu-deep": exporting(), "menu-off": exporting(off: true),
  // AppKit's own buttons offer no Accessibility action that scrolls them into view (measured from outside on 15.6); --check says so if that changes.
  "button-far-plain": { s in
    let line = label("")
    let items = (1...40).map { n in button(s, "Item \(n)") { s.say("pressed", "\(n)"); line.stringValue = "Chosen \(n)" } }
    return column(scroller(stack(.vertical, items), 300, 380), line)
  },
  "outline-open": { s in
    let outline = Outline(), trips = Trips(s), scroll = sized(NSScrollView(), 300, 200), names = NSTableColumn(identifier: .init("name"))
    s.keep.append(trips)
    (s.fields, s.texts) = (["Trips"], ["Trips": ""])
    names.width = 260
    outline.addTableColumn(names)
    (outline.outlineTableColumn, outline.headerView) = (names, nil)
    (outline.dataSource, outline.delegate) = (trips, trips)
    scroll.documentView = outline
    return column(scroll)
  },
]
