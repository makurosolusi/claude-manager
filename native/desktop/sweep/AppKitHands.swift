import AppKit

// The scenes in AppKit for what a hand does: hover, drag, hold a button or a key, click three times, roll a list. How long
// something was held or lay still is measured here, when it arrives, and never taken from what the step asked for.

/// Held for so long counts as held, with half a second of room under the two seconds of the steps for a slow Mac.
let heldAtLeast = 1.5
/// The pointer lies still over the box for so long before the button goes up; a step leaves it there for one second.
private let restsAtLeast = 0.8
/// A pointer that moves by less than this, in points, lies still.
private let still: CGFloat = 2

var now: TimeInterval { ProcessInfo.processInfo.systemUptime }

extension Stage {
  /// What a press or a key that was down for so long tells; nil is one that came without a button, by Accessibility.
  func wasDown(since: TimeInterval?) {
    guard let since, now - since >= heldAtLeast else { return say("short") }
    say("held")
    note = "Recorded"
  }
}

// MARK: hover and drag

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

let pieceType = NSPasteboard.PasteboardType("test.sweep.piece")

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
  /// Gets how long the pointer had lain still over the box; false lets the piece jump back.
  var dropped: ((TimeInterval) -> Bool)?
  private var place = NSPoint.zero, since: TimeInterval = 0
  func enter(_ at: NSPoint) { (place, since) = (at, now) }
  func over(_ at: NSPoint) { if hypot(at.x - place.x, at.y - place.y) > still { enter(at) } }
  func drop(_ at: NSPoint) -> Bool { over(at); return dropped?(now - since) ?? false }
  override func draggingEntered(_ info: NSDraggingInfo) -> NSDragOperation { enter(info.draggingLocation); return .move }
  override func draggingUpdated(_ info: NSDraggingInfo) -> NSDragOperation { over(info.draggingLocation); return .move }
  override func performDragOperation(_ info: NSDraggingInfo) -> Bool { drop(info.draggingLocation) }
}

@MainActor func piece(_ name: String) -> Piece {
  let piece = sized(Piece(labelWithString: name), 80, 30)
  (piece.drawsBackground, piece.backgroundColor, piece.alignment) = (true, .selectedControlColor, .center)
  return piece
}

extension DropBox {
  /// Takes the piece when `may` says so, and shows then that it has it.
  func takes(_ piece: Piece, _ may: @escaping (TimeInterval) -> Bool) {
    registerForDraggedTypes([pieceType])
    dropped = { [unowned self, unowned piece] rested in
      guard may(rested) else { return false }
      piece.isHidden = true
      pin(label("\(piece.stringValue) is in"), in: contentView!, 20)
      return true
    }
  }
}

/// `rests`: how long the pointer must lie still over the box before it lets go, else the piece jumps back.
@MainActor private func dragging(_ name: String = "Piece", tells: String = "dropped", takes: Bool = true, rests: TimeInterval = 0) -> Maker {
  { s in
    let piece = piece(name), box = sized(DropBox(), 240, 160)
    box.title = "Box"
    if takes { box.takes(piece) { rested in s.say(rested >= rests ? tells : "too soon"); return rested >= rests } }
    return column(piece, box)
  }
}

// MARK: buttons

/// Tells its press when the button of the mouse goes up over it, with the time at which it went down.
final class Mic: NSButton {
  var released: ((TimeInterval?) -> Void)?
  private var since: TimeInterval?
  override func mouseDown(with event: NSEvent) {
    since = now
    super.mouseDown(with: event) // comes back once the button is up; the action is sent before
    since = nil
  }
  @objc func fire(_ sender: Any?) { released?(since) }
}

@MainActor private func mic(dead: Bool = false) -> Maker {
  { s in
    let mic = sized(Mic(title: "Mic", target: nil, action: #selector(Mic.fire)), 120, 40), line = label("")
    mic.target = mic
    if !dead { mic.released = { s.wasDown(since: $0); line.stringValue = s.note } }
    return column(mic, line)
  }
}

/// A card with a menu of its own; the event says whether the card or the item was pressed.
/// `after`: the label once the item was chosen; nil when it does nothing.
@MainActor func contextMenu(_ name: String, _ item: String, _ after: String?) -> Maker {
  { s in
    let line = label(""), card = sized(button(s, name) { s.say("pressed", name) }, 160, 60), menu = NSMenu()
    let entry = NSMenuItem(title: item, action: #selector(Act.fire), keyEquivalent: ""), target = Act { if let after { s.say("pressed", item); line.stringValue = after } }
    s.keep.append(target)
    entry.target = target
    menu.addItem(entry)
    card.menu = menu
    return column(card, line)
  }
}

// MARK: three clicks

/// Three paragraphs, the second one the longest by far: the middle of the text lies in it, however the lines break.
let paragraphs = [
  "The first part tells how the garden looked in spring, when the old trees were full of birds.",
  "The second part is about the summer, when the well ran dry for eleven days and the whole street came with buckets to share what was left in the big tank. The pond stayed green until the rain came back, and the old bench under the pear tree was the only cool place left in the garden at noon.",
  "The third part ends in autumn, when the leaves were gathered in one great heap by the wall.",
]

/// A third click marks the line break after the paragraph too: that one is left out of what is told.
func withoutBreak(_ text: String) -> String { text.hasSuffix("\n") ? String(text.dropLast()) : text }

@MainActor private func story(still: Bool = false) -> Maker {
  { s in
    // The place has its size before the text comes in: a text that grows along from nothing is twice as wide and half out of view.
    let place = NSRect(x: 0, y: 0, width: 400, height: 160), scroll = sized(NSScrollView(frame: place), 400, 160), text = StillText(frame: place)
    (scroll.borderType, scroll.documentView) = (.bezelBorder, text)
    (text.isVerticallyResizable, text.autoresizingMask, text.font) = (true, .width, .systemFont(ofSize: 13))
    text.string = paragraphs.joined(separator: "\n")
    text.setAccessibilityLabel("Letter")
    text.setSelectedRange(NSRange(location: 0, length: 0))
    text.still = still
    s.watchMarks(withoutBreak)
    return column(scroll)
  }
}

// MARK: long lists

/// The rows of a table that lie wholly in view, by the table's own places. SwiftUI's List is such a table inside.
@MainActor struct InView {
  let table: NSTableView
  private func whole(_ from: CGFloat, _ to: CGFloat, _ low: CGFloat, _ high: CGFloat) -> Bool { from >= low - 1 && to <= high + 1 }
  private func row(_ n: Int) -> Bool { let row = table.rect(ofRow: n), seen = table.visibleRect; return whole(row.minY, row.maxY, seen.minY, seen.maxY) }
  private func column(_ n: Int) -> Bool { let column = table.rect(ofColumn: n), seen = table.visibleRect; return whole(column.minX, column.maxX, seen.minX, seen.maxX) }
  var first: Int? { (0..<table.numberOfRows).first(where: row).map { $0 + 1 } }
  var last: Int? { (0..<table.numberOfRows).last(where: row).map { $0 + 1 } }
  var lastColumn: String? { table.tableColumns.indices.last(where: column).map { table.tableColumns[$0].title } }
  func holds(_ n: Int) -> Bool { n <= table.numberOfRows && row(n - 1) }
}

/// What a scene with a long list looks at.
enum Look { case first, last, item(Int) }

let listed = (1...200).map { "Item \($0)" }

extension Stage {
  /// Holds what the list shows when it is asked. The two that look at an end also tell when the other end was reached.
  func watchRows(_ look: Look, atEnd: Bool = false, _ find: @escaping () -> NSTableView?) {
    seen = {
      guard let table = find() else { return "no list" }
      let view = InView(table: table)
      switch look {
      case .first: return view.first.map { "Item \($0)" } ?? "no row"
      case .last: return view.last.map { "Item \($0)" } ?? "no row"
      case .item(let n): return view.holds(n) ? "in view" : "out of view"
      }
    }
    known["reached"] = "top"
    laidOut = { [unowned self] in
      guard let table = find(), let clip = table.enclosingScrollView?.contentView else { return }
      if atEnd { table.scrollRowToVisible(table.numberOfRows - 1) }
      if case .item = look { return }
      clip.postsBoundsChangedNotifications = true
      keep.append(NotificationCenter.default.addObserver(forName: NSView.boundsDidChangeNotification, object: clip, queue: nil) { [weak self] _ in
        MainActor.assumeIsolated {
          let view = InView(table: table)
          if view.last == table.numberOfRows { self?.changed("reached", "bottom") } else if view.first == 1 { self?.changed("reached", "top") }
        }
      })
    }
  }
}

/// `still`: takes every way to scroll and stays where it is, with its bar.
final class StillClip: NSClipView {
  override func setBoundsOrigin(_ origin: NSPoint) {}
  override func scroll(to origin: NSPoint) {}
}
final class StillBand: NSScroller {
  override var doubleValue: Double { get { super.doubleValue } set {} }
  override var floatValue: Float { get { super.floatValue } set {} }
}

@MainActor private func list(_ look: Look, atEnd: Bool = false) -> Maker {
  { s in
    let scroll = table(s, ["List"], listed.map { [$0] })
    s.known["marked"] = ""
    s.watchRows(look, atEnd: atEnd) { [weak scroll] in scroll?.documentView as? NSTableView }
    return column(scroll)
  }
}

@MainActor private let deadList: Maker = { s in
  let scroll = table(s, ["List"], listed.map { [$0] }), rows = scroll.documentView
  scroll.contentView = StillClip()
  scroll.documentView = rows
  scroll.verticalScroller = StillBand()
  s.known["marked"] = ""
  s.watchRows(.last) { [weak scroll] in scroll?.documentView as? NSTableView }
  s.watch(scroll.contentView)
  return column(scroll)
}

@MainActor private let wide: Maker = { s in
  let titles = (1...12).map { "Column \($0)" }
  let scroll = table(s, titles, (1...5).map { n in titles.indices.map { "\(n * ($0 + 1))" } }), rows = scroll.documentView as! NSTableView
  rows.setAccessibilityLabel("Table")
  rows.columnAutoresizingStyle = .noColumnAutoresizing
  scroll.hasHorizontalScroller = true
  s.seen = { [unowned rows] in InView(table: rows).lastColumn ?? "no column" }
  return column(scroll)
}

// MARK: keys

/// An area that takes the keyboard. A key that is held repeats itself: those are no presses.
final class KeyArea: NSBox {
  var down: ((NSEvent) -> Void)?, up: ((NSEvent) -> Void)?
  override var acceptsFirstResponder: Bool { true }
  override func keyDown(with event: NSEvent) { if !event.isARepeat { down?(event) } }
  override func keyUp(with event: NSEvent) { up?(event) }
}

@MainActor private func area(_ name: String, _ inside: NSView) -> KeyArea {
  let area = sized(KeyArea(), 240, 100)
  area.title = name
  area.setAccessibilityLabel(name)
  pin(inside, in: area.contentView!, 12)
  return area
}

@MainActor private func steps(dead: Bool = false) -> Maker {
  { s in
    let ready = label(" "), count = label("Count 0"), area = area("Counter", count)
    if !dead {
      area.down = { event in
        guard event.specialKey == .rightArrow else { return }
        s.count += 1
        s.say("counted", "\(s.count)")
        count.stringValue = "Count \(s.count)"
      }
    }
    return column(button(s, "Steps") { [unowned area] in s.window.makeFirstResponder(area); ready.stringValue = "Press the right arrow" }, ready, area)
  }
}

@MainActor private let talk: Maker = { s in
  let line = label(" "), area = area("Talk", line)
  var since: TimeInterval?
  area.down = { if $0.charactersIgnoringModifiers == " " { since = now } }
  area.up = { event in
    guard event.charactersIgnoringModifiers == " ", since != nil else { return }
    s.wasDown(since: since)
    since = nil
    line.stringValue = s.note
  }
  s.laidOut = { [unowned area] in s.window.makeFirstResponder(area) }
  return column(area)
}

// MARK: the list

@MainActor let appKitHands: [String: Maker] = [
  "drag": dragging(), "drag-dead": dragging(takes: false), "drag-pause": dragging("Card", tells: "moved", rests: restsAtLeast),
  "click-three": story(), "click-three-dead": story(still: true),
  "press-hold": mic(), "press-hold-dead": mic(dead: true),
  "menu-right-ctrl": contextMenu("Notes", "Rename", "Renamed"),
  "scroll-bottom": list(.last), "scroll-top": list(.first), "scroll-bottom-dead": deadList, "scroll-right": wide,
  "scroll-to": list(.item(120)), "scroll-to-up": list(.item(120), atEnd: true), "scroll-to-none": list(.item(999)),
  "key-repeat": steps(), "key-repeat-dead": steps(dead: true), "key-hold": talk,
]
