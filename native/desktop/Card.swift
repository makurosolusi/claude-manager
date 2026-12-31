// The question on the Mac. Only the owner's own hand can answer it: the buttons are drawn, not real ones, so there is
// nothing another program could press through Accessibility, and every click is checked against what the event tap saw.
import AppKit

struct Question {
  let ask: String, title: String, detail: String?, yes: String, no: String, crop: NSImage?, untilMs: Double

  init(_ v: Json) throws {
    guard let ask = v["ask"] as? String, !ask.isEmpty, ask.count <= 200 else { throw bad("The question has no id.") }
    guard let kind = v["kind"] as? String, ["ask", "allow"].contains(kind) else { throw bad("The kind is ask or allow.") }
    guard let title = (v["title"] as? String).map({ clean($0, max: 600) }), !title.isEmpty else { throw bad("The question has no title.") }
    guard let lang = v["lang"] as? String, ["en", "id"].contains(lang) else { throw bad("The language is en or id.") }
    guard let until = number(v["until"]), until > Date().timeIntervalSince1970 * 1000 else { throw bad("The question has no end, or it has passed.") }
    self.ask = ask; self.title = title; untilMs = until
    detail = (v["detail"] as? String).map { clean($0, max: 600) }.flatMap { $0.isEmpty ? nil : $0 }
    let once = kind == "ask" // the Yes of an allow card lasts
    (yes, no) = lang == "id" ? (once ? "Ya, sekali ini" : "Ya", "Tidak") : (once ? "Yes, this once" : "Yes", "No")
    crop = (v["crop"] as? String).flatMap { Data(base64Encoded: $0) }.flatMap { NSImage(data: $0) }
  }
}

/// Text, picture and two drawn buttons.
final class CardView: NSView {
  enum Button { case yes, no }
  private static let pad: CGFloat = 20, textLeft: CGFloat = 68, width: CGFloat = 400, wideWidth: CGFloat = 640, leastCrop: CGFloat = 24
  let q: Question
  var down: Button? { didSet { needsDisplay = true } }
  /// Set only while the card has the keyboard, which it gets when the owner clicks on it.
  var focus: Button? { didSet { needsDisplay = true } }
  private(set) var yesBox = CGRect.zero, noBox = CGRect.zero
  private(set) var titleBox = CGRect.zero, detailBox = CGRect.zero, cropBox = CGRect.zero
  private var titleText: NSAttributedString { CardView.text(q.title, .systemFont(ofSize: 14, weight: .semibold), .labelColor) }
  private var detailText: NSAttributedString? { q.detail.map { CardView.text($0, .systemFont(ofSize: 12), .labelColor) } }

  init(_ q: Question, maxHeight: CGFloat = .infinity) {
    self.q = q
    super.init(frame: .zero)
    lay(CardView.width, maxHeight)
    if frame.height > maxHeight { lay(CardView.wideWidth, maxHeight) } // the text alone is too tall
    setAccessibilityElement(true); setAccessibilityRole(.staticText)
    setAccessibilityValue([q.title, q.detail, "\(q.yes) / \(q.no)"].compactMap { $0 }.joined(separator: " "))
  }
  private func lay(_ width: CGFloat, _ maxHeight: CGFloat) {
    let left = CardView.textLeft, wide = width - left - CardView.pad, buttons: CGFloat = 30 + 18
    // Long names wrap; the whole question stays readable, since a cut one could hide what is asked.
    func high(_ t: NSAttributedString) -> CGFloat {
      ceil(t.boundingRect(with: CGSize(width: wide, height: 10_000), options: [.usesLineFragmentOrigin, .usesFontLeading]).height)
    }
    titleBox = CGRect(x: left, y: CardView.pad + 18, width: wide, height: max(18, high(titleText)))
    detailBox = detailText.map { CGRect(x: left, y: titleBox.maxY + 6, width: wide, height: high($0)) } ?? .zero
    cropBox = .zero
    var y = max(titleBox.maxY, detailBox.maxY) + 12
    if let c = q.crop, c.size.width > 0, c.size.height > 0 {
      let room = maxHeight - y - 16 - buttons, s = min(1, wide / c.size.width, 260 / c.size.height)
      // The text goes first: a picture that no longer fits gets smaller, and one too small to tell anything is left out.
      if c.size.height * s <= room || room >= CardView.leastCrop {
        let fit = min(s, room / c.size.height)
        cropBox = CGRect(x: left, y: y, width: c.size.width * fit, height: c.size.height * fit)
        y = cropBox.maxY + 16
      }
    }
    let yesWide = CardView.text(q.yes, .systemFont(ofSize: 13, weight: .medium), .white).size().width + 32
    yesBox = CGRect(x: width - CardView.pad - yesWide, y: y, width: yesWide, height: 30)
    noBox = CGRect(x: yesBox.minX - 10 - 84, y: y, width: 84, height: 30)
    setFrameSize(CGSize(width: width, height: y + buttons))
  }
  required init?(coder: NSCoder) { nil }
  override var isFlipped: Bool { true }
  override func accessibilityPerformPress() -> Bool { false }

  private static func text(_ s: String, _ font: NSFont, _ color: NSColor, centred: Bool = false) -> NSAttributedString {
    let p = NSMutableParagraphStyle(); p.alignment = centred ? .center : .natural; p.lineBreakMode = .byWordWrapping
    return NSAttributedString(string: s, attributes: [.font: font, .foregroundColor: color, .paragraphStyle: p])
  }
  func button(at p: CGPoint) -> Button? { yesBox.contains(p) ? .yes : noBox.contains(p) ? .no : nil }

  override func draw(_ dirty: NSRect) {
    let body = NSBezierPath(roundedRect: bounds.insetBy(dx: 0.5, dy: 0.5), xRadius: 14, yRadius: 14)
    NSColor.windowBackgroundColor.setFill(); body.fill()
    NSColor.separatorColor.setStroke(); body.stroke()
    NSApp.applicationIconImage?.draw(in: CGRect(x: 16, y: CardView.pad - 2, width: 40, height: 40), from: .zero, operation: .sourceOver, fraction: 1, respectFlipped: true, hints: nil)
    CardView.text("claude-manager", .systemFont(ofSize: 11), .secondaryLabelColor).draw(at: CGPoint(x: CardView.textLeft, y: CardView.pad - 2))
    titleText.draw(with: titleBox, options: [.usesLineFragmentOrigin, .usesFontLeading])
    detailText?.draw(with: detailBox, options: [.usesLineFragmentOrigin, .usesFontLeading])
    if !cropBox.isEmpty {
      q.crop?.draw(in: cropBox, from: .zero, operation: .sourceOver, fraction: 1, respectFlipped: true, hints: nil)
      NSColor.separatorColor.setStroke(); NSBezierPath(rect: cropBox).stroke()
    }
    for (which, box, label, main) in [(Button.no, noBox, q.no, false), (Button.yes, yesBox, q.yes, true)] {
      let shape = NSBezierPath(roundedRect: box, xRadius: 7, yRadius: 7)
      let fill = main ? NSColor.controlAccentColor : NSColor.quaternaryLabelColor
      (down == which ? fill.blended(withFraction: 0.25, of: .black) ?? fill : fill).setFill(); shape.fill()
      if focus == which {
        let ring = NSBezierPath(roundedRect: box.insetBy(dx: -2.5, dy: -2.5), xRadius: 9, yRadius: 9)
        ring.lineWidth = 3; NSColor.keyboardFocusIndicatorColor.setStroke(); ring.stroke()
      }
      let t = CardView.text(label, .systemFont(ofSize: 13, weight: .medium), main ? .white : .labelColor, centred: true), h = t.size().height
      t.draw(in: CGRect(x: box.minX, y: box.midY - h / 2, width: box.width, height: h))
    }
  }
}

/// Never brings our app to the front, so the target app keeps its place and its keyboard until the owner clicks on the card.
private final class CardPanel: NSPanel {
  var onEvent: (NSEvent) -> Bool = { _ in false }
  override var canBecomeKey: Bool { true }
  override var canBecomeMain: Bool { false }
  override func sendEvent(_ e: NSEvent) { if !onEvent(e) { super.sendEvent(e) } }
}

/// Whether the newest press of this kind was the owner's own: seen by the tap within the last second, at this place, and none from a program beside it.
func ownersPress(_ presses: [Brake.Press], at p: CGPoint?, by hand: (Int64) -> Bool = isOwnersHand) -> Bool {
  guard let last = presses.last, presses.allSatisfy({ !$0.ours && hand($0.pid) }) else { return false }
  guard let p else { return true }
  return hypot(last.at.x - p.x, last.at.y - p.y) <= 2
}

/// Whether a window of another program lies over the card, even one that lets clicks through. `all` is front to back. The pointer
/// itself is a window of WindowServer. A card that is not on the screen counts as covered.
func isCovered(_ card: CGWindowID, in all: [Win], isPointer: (pid_t) -> Bool = isWindowServer) -> Bool {
  guard let at = all.firstIndex(where: { $0.id == card }) else { return true }
  return all[..<at].contains { $0.pid != getpid() && $0.frame.intersects(all[at].frame) && !isPointer($0.pid) }
}

/// A click that was already on its way when the card appeared, or moved under the pointer, is not an answer; neither is one
/// after the pointer was put there.
struct Settling {
  static let ns: UInt64 = 700_000_000
  private var from: UInt64 = 0
  mutating func start(_ now: UInt64) { from = now }
  func allows(pressAt: UInt64, lastJump: UInt64) -> Bool { pressAt > max(from, lastJump) + Settling.ns }
}

/// Main thread only.
final class Card: NSObject, NSWindowDelegate {
  private let brake: Brake, opened: (Bool) -> Void, answer: (_ ask: String, _ yes: Bool) -> Void
  private var panel: CardPanel?, view: CardView?, place = CGPoint.zero, settling = Settling(), end: DispatchWorkItem?, pressedAt = CGPoint.zero
  init(brake: Brake, opened: @escaping (Bool) -> Void, answer: @escaping (String, Bool) -> Void) { self.brake = brake; self.opened = opened; self.answer = answer }

  /// Takes the place of an open one.
  func show(_ q: Question) {
    opened(true)
    remove()
    let mouse = NSEvent.mouseLocation, gap: CGFloat = 24
    let screen = NSScreen.screens.first { $0.frame.contains(mouse) } ?? NSScreen.main
    let area = screen?.visibleFrame ?? .zero
    let v = CardView(q, maxHeight: area.height - gap)
    place = CGPoint(x: area.midX - v.frame.width / 2, y: max(area.minY, area.maxY - v.frame.height - gap))
    let p = CardPanel(contentRect: CGRect(origin: place, size: v.frame.size), styleMask: [.borderless, .nonactivatingPanel], backing: .buffered, defer: false)
    p.contentView = v; p.isOpaque = false; p.backgroundColor = .clear; p.hasShadow = true; p.isMovable = false; p.isReleasedWhenClosed = false
    // Above everything a program normally shows, menus and full screen included. What still gets over it makes it unanswerable.
    p.hidesOnDeactivate = false; p.level = .screenSaver; p.collectionBehavior = [.canJoinAllSpaces, .fullScreenAuxiliary, .stationary]
    p.delegate = self
    p.onEvent = { [weak self] in self?.handle($0) ?? false }
    panel = p; view = v
    brake.seed(at: CGEvent(source: nil)?.location, screens: Display.all().map(\.frame))
    settle()
    p.orderFrontRegardless()
    let work = DispatchWorkItem { [weak self] in self?.close(q.ask) } // the dashboard counts silence as No
    end = work
    DispatchQueue.main.asyncAfter(deadline: .now() + max(0, q.untilMs / 1000 - Date().timeIntervalSince1970), execute: work)
  }

  /// Closes this question, or whichever is open for nil.
  func close(_ ask: String?) {
    guard let v = view, ask == nil || ask == v.q.ask else { return }
    remove()
    opened(false)
  }
  private func remove() {
    end?.cancel(); end = nil
    panel?.orderOut(nil); panel = nil; view = nil
  }

  private func settle() { settling.start(nowNs()) }
  /// True when this press can be an answer. Else the card comes to the front and its waiting time starts anew.
  private func onTop() -> Bool {
    guard let p = panel else { return false }
    if !isCovered(CGWindowID(exactly: p.windowNumber) ?? kCGNullWindowID, in: windows()) { return true }
    log("ignored a press on the card: another window lies over it")
    p.orderFrontRegardless(); settle()
    return false
  }
  func windowDidMove(_ n: Notification) { if let p = panel, p.frame.origin != place { p.setFrameOrigin(place); settle() } }
  func windowDidResignKey(_ n: Notification) { view?.focus = nil }

  private func handle(_ e: NSEvent) -> Bool {
    guard let v = view else { return true }
    switch e.type {
    case .leftMouseDown:
      v.down = onTop() ? v.button(at: v.convert(e.locationInWindow, from: nil)) : nil; pressedAt = spot(e)
      panel?.makeKey()
      return true
    case .leftMouseDragged: return true
    case .leftMouseUp:
      let on = v.button(at: v.convert(e.locationInWindow, from: nil)), pressed = v.down
      v.down = nil
      if let on, on == pressed { decide(on, [(.leftMouseDown, pressedAt), (.leftMouseUp, spot(e))]) }
      return true
    case .keyDown:
      switch e.keyCode {
      case 48: v.focus = v.focus == .no ? .yes : .no // Tab
      case 36, 49, 76: if let f = v.focus, !e.isARepeat { decide(f, [(.keyDown, nil)]) } // Return, Space, Enter
      default: break
      }
      return true
    default: return false
    }
  }

  /// Where an event happened, in the tap's coordinates: from the top left of the main display.
  private func spot(_ e: NSEvent) -> CGPoint {
    let p = panel?.convertPoint(toScreen: e.locationInWindow) ?? .zero
    return CGPoint(x: p.x, y: CGDisplayBounds(CGMainDisplayID()).height - p.y)
  }

  private func decide(_ b: CardView.Button, _ presses: [(kind: CGEventType, at: CGPoint?)]) {
    guard let v = view, onTop() else { return }
    let ask = v.q.ask
    // The tap runs beside us: give it a moment to have seen the same press.
    DispatchQueue.main.asyncAfter(deadline: .now() + 0.06) { [weak self] in
      guard let self, self.view?.q.ask == ask else { return }
      guard presses.allSatisfy({ ownersPress(self.brake.recent($0.kind), at: $0.at) }) else { return log("ignored a press on the card that was not the owner's") }
      guard let began = self.brake.recent(presses[0].kind).last?.ns, self.settling.allows(pressAt: began, lastJump: self.brake.lastJump()) else { return self.settle() }
      self.close(ask)
      self.answer(ask, b == .yes)
    }
  }
}
