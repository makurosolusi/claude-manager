import AppKit

/// What the pill looks like: draws itself, takes the click, and knows its own width.
final class PillView: NSView {
  static let height: CGFloat = 32
  private static let widest: CGFloat = 420
  private static let edge: CGFloat = 12, dot: CGFloat = 8, gap: CGFloat = 8, stop: CGFloat = 10

  var click: () -> Void = {}
  private var text = ""
  private var time: String?  // nil: a note, without time and stop square
  private var under = false { didSet { needsDisplay = true } }

  func show(text: String, time: String?) {
    self.text = text.components(separatedBy: .newlines).joined(separator: " ")
    self.time = time
    setAccessibilityElement(true)
    setAccessibilityRole(.button)
    setAccessibilityLabel(self.text)
    needsDisplay = true
  }

  private var words: NSAttributedString {
    let cut = NSMutableParagraphStyle()
    cut.lineBreakMode = .byTruncatingTail
    return NSAttributedString(string: text, attributes: [.font: NSFont.systemFont(ofSize: 13, weight: .medium), .foregroundColor: NSColor.white, .paragraphStyle: cut])
  }

  private var clock: NSAttributedString? {
    time.map { NSAttributedString(string: $0, attributes: [.font: NSFont.monospacedDigitSystemFont(ofSize: 13, weight: .medium), .foregroundColor: NSColor.white]) }
  }

  /// Everything but the words.
  private var fixed: CGFloat {
    let tail = clock.map { Self.gap + ceil($0.size().width) + Self.gap + Self.stop } ?? 0
    return Self.edge + Self.dot + tail + Self.edge
  }

  var width: CGFloat { min(Self.widest, fixed + (text.isEmpty ? 0 : Self.gap + ceil(words.size().width))) }

  override func draw(_ dirty: NSRect) {
    let shape = NSBezierPath(roundedRect: bounds.insetBy(dx: 0.5, dy: 0.5), xRadius: (bounds.height - 1) / 2, yRadius: (bounds.height - 1) / 2)
    NSColor(white: under ? 0.16 : 0, alpha: 0.85).setFill()
    shape.fill()
    NSColor(white: 1, alpha: 0.15).setStroke()
    shape.stroke()
    var x = Self.edge
    (time == nil ? NSColor.systemGray : NSColor.systemRed).setFill()
    NSBezierPath(ovalIn: NSRect(x: x, y: (bounds.height - Self.dot) / 2, width: Self.dot, height: Self.dot)).fill()
    x += Self.dot
    if !text.isEmpty {
      x += Self.gap
      let room = max(0, bounds.width - fixed - Self.gap), line = ceil(words.size().height)
      words.draw(with: NSRect(x: x, y: (bounds.height - line) / 2, width: room, height: line), options: [.usesLineFragmentOrigin, .truncatesLastVisibleLine])
      x += room
    }
    guard let clock else { return }
    x += Self.gap
    clock.draw(at: NSPoint(x: x, y: (bounds.height - ceil(clock.size().height)) / 2))
    x += ceil(clock.size().width) + Self.gap
    NSColor.white.setFill()
    NSBezierPath(roundedRect: NSRect(x: x, y: (bounds.height - Self.stop) / 2, width: Self.stop, height: Self.stop), xRadius: 2.5, yRadius: 2.5).fill()
  }

  override func updateTrackingAreas() {
    super.updateTrackingAreas()
    trackingAreas.forEach(removeTrackingArea)
    addTrackingArea(NSTrackingArea(rect: .zero, options: [.mouseEnteredAndExited, .activeAlways, .inVisibleRect], owner: self))
  }
  override func mouseEntered(with event: NSEvent) { under = true }
  override func mouseExited(with event: NSEvent) { under = false }
  override func acceptsFirstMouse(for event: NSEvent?) -> Bool { true }
  override func mouseDown(with event: NSEvent) {}
  override func mouseUp(with event: NSEvent) { if bounds.contains(convert(event.locationInWindow, from: nil)) { click() } }
  override func accessibilityPerformPress() -> Bool { click(); return true }
}

/// Floats above every app and full-screen space and never takes the keyboard from the one in front.
final class PillPanel: NSPanel {
  override var canBecomeKey: Bool { false }
  override var canBecomeMain: Bool { false }

  init(view: PillView) {
    super.init(contentRect: NSRect(x: 0, y: 0, width: 1, height: PillView.height), styleMask: [.borderless, .nonactivatingPanel], backing: .buffered, defer: false)
    level = .statusBar
    collectionBehavior = [.canJoinAllSpaces, .fullScreenAuxiliary, .stationary, .ignoresCycle]
    isOpaque = false
    backgroundColor = .clear
    hidesOnDeactivate = false  // a panel hides by default, and this app is never active
    isReleasedWhenClosed = false
    animationBehavior = .none
    contentView = view
  }
}
