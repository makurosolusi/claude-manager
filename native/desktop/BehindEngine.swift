// Single steps in a window behind others, with public macOS calls only. The caller has judged the step already, and `still`
// asks once more right before it goes out. What went out is never tried again another way.
import AppKit
import Carbon.HIToolbox

/// How long a program may take to show that a bar moved or a text is selected.
private let showsNs: UInt64 = 300_000_000
/// How long an element may take to go away after its own press.
private let goneNs: UInt64 = 500_000_000
/// How long after it was asked for its whole tree a Chrome-like program may take to say what can be pressed. It gives itself 2 seconds.
private let wholeTreeNs: UInt64 = 2_600_000_000
private let cannotScroll = Refused(.notFound, "This can't be scrolled from behind. Leave out --behind.")
private let cannotScrollPage = Refused(.notFound, "A web page can't be scrolled from behind. Use `claude-manager browser` for the page, or leave out --behind in this window.")

/// The macOS calls the engine needs, so that a test can stand in for them.
struct BehindCalls {
  /// Nil, here and for `settable`: the program did not answer in time.
  var actions: (AXUIElement) -> [String]?
  var act: (AXUIElement, _ action: String) -> AXError
  /// What it answers when asked for its role: `.invalidUIElement` once it is gone.
  var look: (AXUIElement) -> AXError
  var settable: (AXUIElement, _ attribute: String) -> Bool?
  var set: (AXUIElement, _ attribute: String, CFTypeRef) -> AXError
  var read: (AXUIElement, _ attribute: String) -> AnyObject?
  var frame: (AXUIElement) -> CGRect?
  /// Whether its window shows a document or a web address; also true when that cannot be told.
  var inDocument: (AXUIElement) -> Bool
  var post: (CGEvent, pid_t) -> Void
  /// When a Chrome-like program was asked for its whole tree; nil for any other.
  var asked: (pid_t) -> UInt64?
  /// Makes a Chrome-like program tell the newest state of the element's window; nothing for any other.
  var fresh: (pid_t, AXUIElement) -> Void
  /// Who gets the keys of the program, for the window of this element.
  var keys: (pid_t, AXUIElement) -> Keys
  /// What the program calls copy, cut and paste. A search through its menu bar.
  var words: (pid_t) throws -> Set<String>
}

final class BehindEngine: Background {
  private let calls: BehindCalls, lock = NSLock()
  /// `awake` comes from the timer or from `cancel`. Strict, as in Hands: a plain wait of 10 ms was measured to take up to 88.
  private let awake = DispatchSemaphore(value: 0), timer = DispatchSource.makeTimerSource(flags: .strict, queue: .global(qos: .userInteractive))
  private var stopped = false
  /// Of the step under way, and only for the work queue: whether anything went out, and how much text surely did.
  private var began = false, typed = 0
  /// The clipboard words of the program, kept while the same window is worked in. Only for the work queue.
  private var known: (pid: pid_t, window: CGWindowID, words: Set<String>)?
  /// Its brake. Never asked under the lock, which `cancel` takes: it may have to wait for macOS.
  private var may: () throws -> Void = {}
  private let source: CGEventSource? = {
    let s = CGEventSource(stateID: .combinedSessionState)
    s?.localEventsSuppressionInterval = 0 // as in Hands: the owner's own mouse goes on
    return s
  }()
  init(calls: BehindCalls = .macOS) {
    self.calls = calls
    timer.setEventHandler { [awake] in awake.signal() }
    timer.resume()
    // Never sent. The first one takes macOS about 50 ms to make, which would lie between a look and the first key.
    _ = CGEvent(keyboardEventSource: source, virtualKey: 0, keyDown: true)
  }

  /// Not one more key goes out once this has returned. It does not wait for an Accessibility call under way, which cannot be taken back.
  func cancel() {
    lock.withLock { stopped = true }
    awake.signal()
  }

  func send(_ deed: Deed, to aim: Aim, still: () throws -> Void, may: @escaping () throws -> Void, deadlineNs: UInt64) throws -> Bool {
    began = false; typed = 0; self.may = may
    do {
      switch deed {
      case .press:
        if aim.role == kAXMenuItemRole { try noClipboard(aim.el, aim) }
        guard fieldRoles.contains(aim.role) else { return try act(kAXPressAction, "The element cannot be pressed.", aim, still, deadlineNs) }
        // A press gives a field no keyboard: it goes there with the caret at the end.
        return try enter(aim, CFRange(location: value(aim.el)?.utf16.count ?? 0, length: 0), still, deadlineNs)
      case .menu: return try act(kAXShowMenuAction, "The element has no menu.", aim, still, deadlineNs)
      case let .fill(text): return try fill(text, aim, still, deadlineNs)
      case let .type(text): return try type(text, aim, still, deadlineNs)
      case let .key(c):
        // Select All in the menu is switched off while the program is not in front.
        if c.key == "a", c.flags == .maskCommand, fieldRoles.contains(aim.role), calls.settable(aim.el, kAXSelectedTextRangeAttribute) == true, let text = value(aim.el) {
          let whole = CFRange(location: 0, length: text.utf16.count)
          try still()
          return try select(whole, aim, deadlineNs) && comes(deadlineNs) { selected(whole, aim.el) }
        }
        // Keys sent to a program behind do not reach its menus, so the judged item itself is pressed. A web page may use the keys itself.
        if let item = aim.command, !aim.web, c.key.count == 1, c.flags.contains(.maskCommand), !c.flags.contains(.maskSecondaryFn) {
          guard !item.ofMacOS else { throw bad("This command belongs to macOS, not to the program. Leave out --behind.") }
          guard item.enabled else { throw Refused(.disabled, "This menu command is switched off now. Try it in front, without --behind.") }
          try noClipboard(item.el, aim)
          try still()
          return try perform(kAXPressAction, item.el, deadlineNs)
        }
        try still()
        try key(c.code, c.flags, aim.pid, deadlineNs)
      case let .scroll(dx, dy): return try scroll(dx, dy, aim, still, deadlineNs)
      }
      return false
    } catch var e as Refused {
      e.began = began
      switch deed {
      case .type: e.typed = typed
      case .fill where !aim.web: e.typed = typed
      default: break
      }
      throw e
    }
  }

  // MARK: through Accessibility

  /// An item of a menu can be pressed too, and need not have a shortcut: AppKit names its command, as "copy:" or "pasteAsPlainText:".
  /// The menu of a web page has neither: there the title tells, by the program's own words.
  private func noClipboard(_ item: AXUIElement, _ aim: Aim) throws {
    let (char, modifiers, command, title) = try answered {
      (calls.read(item, kAXMenuItemCmdCharAttribute) as? String, calls.read(item, kAXMenuItemCmdModifiersAttribute) as? Int, calls.read(item, kAXIdentifierAttribute) as? String,
       clean(calls.read(item, kAXTitleAttribute) as? String ?? ""))
    }
    // The 8 says "without Command"; an item that names no modifiers has Command alone.
    let byKeys = char.map { clipboardKeys.contains($0.lowercased()) } == true && (modifiers ?? 0) & 8 == 0
    if byKeys || ["copy", "cut", "paste"].contains(where: { command?.lowercased().hasPrefix($0) == true }) { throw clipboardOnly }
    guard !title.isEmpty else { return }
    if known?.pid != aim.pid || known?.window != aim.window { known = (aim.pid, aim.window, try calls.words(aim.pid)) }
    if let known, says(title, oneOf: known.words) { throw clipboardOnly }
  }

  private func act(_ action: String, _ missing: String, _ aim: Aim, _ still: () throws -> Void, _ deadlineNs: UInt64) throws -> Bool {
    while true {
      guard let offered = calls.actions(aim.el) else { throw noAnswer }
      if offered.contains(action) { break }
      guard aim.web, let asked = calls.asked(aim.pid), nowNs() < asked + wholeTreeNs else { throw Refused(.notFound, missing) }
      try pause(50, deadlineNs)
      calls.fresh(aim.pid, aim.el)
    }
    try still()
    return try perform(action, aim.el, deadlineNs)
  }

  /// Safari closes a tab and answers `.attributeUnsupported` (-25205) for its button: gone right after that answer, it went with its own press.
  /// No other answer gets a look: `.invalidUIElement` (-25202) means that it was gone before, so nothing was pressed.
  private func perform(_ action: String, _ el: AXUIElement, _ deadlineNs: UInt64) throws -> Bool {
    let answer = try out(deadlineNs) { calls.act(el, action) }
    if answer == .attributeUnsupported, try comes(deadlineNs, within: goneNs, every: 25, { calls.look(el) == .invalidUIElement }) { return false }
    return try confirmed(answer)
  }

  private func fill(_ text: String, _ aim: Aim, _ still: () throws -> Void, _ deadlineNs: UInt64) throws -> Bool {
    guard let settable = calls.settable(aim.el, kAXValueAttribute) else { throw noAnswer }
    guard settable else { throw Refused(.notFound, "This field cannot be filled from behind. Click it and type.") }
    guard try enter(aim, nil, still, deadlineNs) else { throw Refused(.helper, "The program did not answer in time, so nothing was filled in.") }
    try still() // it can turn into a password field once it has the focus
    if aim.web { return try sent(deadlineNs) { calls.set(aim.el, kAXValueAttribute, text as CFString) } }

    // A program's own field shows a value that is written into it, but may not take it over. What is typed over the old text it does.
    let unselected = Refused(.notFound, "The old text cannot be selected from behind, so nothing was typed. Leave out --behind.")
    guard calls.settable(aim.el, kAXSelectedTextRangeAttribute) == true, let length = value(aim.el)?.utf16.count ?? calls.read(aim.el, kAXNumberOfCharactersAttribute) as? Int else { throw unselected }
    let whole = CFRange(location: 0, length: length)
    _ = try select(whole, aim, deadlineNs) // the field itself says below whether it worked
    guard try comes(deadlineNs, { selected(whole, aim.el) }) else { throw unselected }
    guard text.isEmpty else { return try type(text, aim, still, deadlineNs) }
    try still()
    try key(CGKeyCode(kVK_Delete), [], aim.pid, deadlineNs)
    return false // the caller reads every filled field back
  }

  private func value(_ el: AXUIElement) -> String? { calls.read(el, kAXValueAttribute) as? String }
  private func selected(_ range: CFRange, _ el: AXUIElement) -> Bool {
    var now = CFRange()
    guard let v = calls.read(el, kAXSelectedTextRangeAttribute), CFGetTypeID(v) == AXValueGetTypeID(), AXValueGetValue(v as! AXValue, .cfRange, &now) else { return false }
    return now.location == range.location && now.length == range.length
  }
  /// Waits a little for what a program shows a moment later.
  private func comes(_ deadlineNs: UInt64, within ns: UInt64 = showsNs, every ms: Int = 10, _ there: () -> Bool) throws -> Bool {
    let end = nowNs() + ns
    while !there() { guard nowNs() < end else { return false }; try pause(ms, deadlineNs) }
    return true
  }

  /// Puts the keyboard into a field. Without a `caret` it stays where the program puts it, on a web page at the start. False: the program took too long to say.
  /// On a web page only by the caret: AXFocused there makes WebKit bring the browser to the front. A caret alone moves no keys that go to the address bar.
  private func enter(_ aim: Aim, _ caret: CFRange?, _ still: () throws -> Void, _ deadlineNs: UInt64) throws -> Bool {
    let cannot = Refused(.notFound, "This field cannot be used from behind. Leave out --behind.")
    if aim.web {
      let up = try answered { climb(aim.el) }
      if !inPage(aim, up) {
        guard let view = try view(up) else { throw cannot }
        try still()
        _ = try sent(deadlineNs) { calls.set(view, kAXFocusedAttribute, kCFBooleanTrue) }
        guard try comes(deadlineNs, { calls.fresh(aim.pid, aim.el); return inPage(aim, up) }) else { throw cannot }
      }
    }
    try still()
    if aim.web {
      guard try select(caret ?? CFRange(location: 0, length: 0), aim, deadlineNs) else { return false }
    } else {
      guard try sent(deadlineNs, { calls.set(aim.el, kAXFocusedAttribute, kCFBooleanTrue) }) else { return false }
      if let caret, calls.settable(aim.el, kAXSelectedTextRangeAttribute) == true {
        try still()
        guard try select(caret, aim, deadlineNs) else { return false }
      }
    }
    // Chrome's page tells it some milliseconds later.
    guard try comes(deadlineNs, { calls.fresh(aim.pid, aim.el); return hasKeys(aim) }) else { throw cannot }
    return true
  }

  /// Whether the keys go to this field now.
  private func hasKeys(_ aim: Aim) -> Bool {
    switch calls.keys(aim.pid, aim.el) {
    case let .element(e): return lies(e, in: aim.el)
    case .page: return calls.read(aim.el, kAXFocusedAttribute) as? Bool == true
    case .nobody: return false
    }
  }
  /// Whether they go to something in its web page, so that the caret can take them. `up`: from the field to its window.
  private func inPage(_ aim: Aim, _ up: [(el: AXUIElement, role: String)]) -> Bool {
    switch calls.keys(aim.pid, aim.el) {
    case let .element(e): return up.last { $0.role == "AXWebArea" }.map { lies(e, in: $0.el) } == true
    case .page: return true
    case .nobody: return false
    }
  }
  /// The browser's own view around the page. A focused AXWebArea or AXScrollArea would bring the browser to the front.
  private func view(_ up: [(el: AXUIElement, role: String)]) throws -> AXUIElement? {
    guard let page = up.lastIndex(where: { $0.role == "AXWebArea" }) else { return nil }
    for (el, role) in up[(page + 1)...] where !["", kAXScrollAreaRole, kAXWindowRole, kAXApplicationRole].contains(role) {
      guard let settable = calls.settable(el, kAXFocusedAttribute) else { throw noAnswer }
      if settable { return el }
    }
    return nil
  }
  private func lies(_ el: AXUIElement, in outer: AXUIElement) -> Bool { climb(el, to: outer).last.map { CFEqual($0.el, outer) } == true }
  /// The element and what it lies in, up to its window or `end`.
  private func climb(_ el: AXUIElement, to end: AXUIElement? = nil) -> [(el: AXUIElement, role: String)] {
    var out: [(el: AXUIElement, role: String)] = [], next: AXUIElement? = el
    while let at = next, out.count < 200 { // as `rolesUp`
      out.append((at, calls.read(at, kAXRoleAttribute) as? String ?? ""))
      if out.last?.role == kAXWindowRole || end.map({ CFEqual($0, at) }) == true { break }
      next = axElement(calls.read(at, kAXParentAttribute))
    }
    return out
  }

  private func select(_ range: CFRange, _ aim: Aim, _ deadlineNs: UInt64) throws -> Bool {
    var range = range
    guard let value = AXValueCreate(.cfRange, &range) else { throw Refused(.helper, "macOS made no text range.") }
    return try sent(deadlineNs) { calls.set(aim.el, kAXSelectedTextRangeAttribute, value) }
  }

  private func sent(_ deadlineNs: UInt64, _ call: () -> AXError) throws -> Bool { try confirmed(try out(deadlineNs, call)) }
  private func out(_ deadlineNs: UInt64, _ call: () -> AXError) throws -> AXError {
    try may()
    try lock.withLock { try ready(deadlineNs) }
    began = true
    return call()
  }
  /// False: the program took too long to say, for one because it opened a dialog.
  private func confirmed(_ answer: AXError) throws -> Bool {
    switch answer {
    case .success: return true
    case .cannotComplete: return false
    default: throw Refused(.helper, "The program did not do the step (error \(answer.rawValue)).")
    }
  }

  // MARK: scrolling

  private typealias Bar = (el: AXUIElement, old: Double, new: Double, way: String)
  private func stays(_ way: String) -> Refused { Refused(.helper, "The program was asked to scroll \(way), but it did not move.") }
  private let unknown = Refused(.helper, "The program did not answer, so it is not known whether it scrolled.")

  /// Moves the scroll bars themselves: a wheel event does nothing in a window behind. Every bar is found before the first one moves.
  private func scroll(_ dx: Double, _ dy: Double, _ aim: Aim, _ still: () throws -> Void, _ deadlineNs: UInt64) throws -> Bool {
    guard dx != 0 || dy != 0 else { throw bad("There is nothing to scroll.") }
    guard !aim.web else { throw cannotScrollPage } // the bar found there may be the page's, not that of a list inside it
    var bars: [Bar] = []
    for (points, way, vertical) in [(dy, dy > 0 ? "down" : "up", true), (dx, dx > 0 ? "right" : "left", false)] where points != 0 {
      guard let found = try bar(points, way, vertical: vertical, from: aim.el) else { throw cannotScroll }
      bars.append(found)
    }
    for bar in bars {
      try still()
      _ = try sent(deadlineNs) { calls.set(bar.el, kAXValueAttribute, bar.new as CFNumber) } // the bar itself says below whether it moved
    }
    for bar in bars {
      var at: Double?
      guard try comes(deadlineNs, { at = place(bar.el); return at.map { $0 != bar.old } == true }) else { throw at == nil ? unknown : stays(bar.way) }
    }
    return true
  }

  /// The bar that moves what the element lies in, where it is (0 to 1) and where it is to go; nil when there is none.
  private func bar(_ points: Double, _ way: String, vertical: Bool, from el: AXUIElement) throws -> Bar? {
    let late = Late.count, name = vertical ? kAXVerticalScrollBarAttribute : kAXHorizontalScrollBarAttribute
    func role(_ el: AXUIElement) -> String? { calls.read(el, kAXRoleAttribute) as? String }
    func length(_ el: AXUIElement) -> Double? { calls.frame(el).map { vertical ? $0.height : $0.width } }
    func longest(_ of: AXUIElement, _ attribute: String) -> Double? { axElements(calls.read(of, attribute)).filter { role($0) != kAXScrollBarRole }.compactMap(length).max() }

    var next: AXUIElement? = el
    for _ in 0..<200 { // as `rolesUp`: a web page can be very deep
      guard let area = next else { break }
      if role(area) == kAXScrollAreaRole, let bar = axElement(calls.read(area, name)) {
        guard let settable = calls.settable(bar, kAXValueAttribute) else { throw noAnswer }
        if settable {
          let old = place(bar), seen = length(area), whole = longest(area, kAXContentsAttribute) ?? longest(area, kAXChildrenAttribute)
          guard Late.count == late else { throw noAnswer }
          guard let old, let seen, let whole else { throw cannotScroll }
          let hidden = whole - seen
          guard hidden >= 1 else { throw Refused(.notFound, "There is nothing to scroll there: all of it is in view.") }
          guard (points > 0 ? 1 - old : old) * hidden >= 0.5 else { throw Refused(.notFound, "This is already scrolled all the way \(way).") }
          return (bar, old, min(1, max(0, old + points / hidden)), way)
        }
      }
      // One that did not answer may have been the right one; the next would move something else.
      guard Late.count == late else { throw noAnswer }
      next = axElement(calls.read(area, kAXParentAttribute))
    }
    guard Late.count == late else { throw noAnswer }
    return nil
  }
  private func place(_ bar: AXUIElement) -> Double? { (calls.read(bar, kAXValueAttribute) as? Double).flatMap { (0...1).contains($0) ? $0 : nil } }

  // MARK: typing

  private func type(_ text: String, _ aim: Aim, _ still: () throws -> Void, _ deadlineNs: UInt64) throws -> Bool {
    guard !text.isEmpty else { throw bad("There is no text to type.") }
    let all = aim.web ? text.flatMap { pieces(String($0)) } : pieces(text) // Chrome drops an event with several letters
    // A Tab or Enter has to do what the key does; written into the field it would be a mere character.
    let plain = all.allSatisfy { if case .text = $0 { return true } else { return false } }
    if plain, !aim.web, fieldRoles.contains(aim.role), !calls.inDocument(aim.el), calls.settable(aim.el, kAXSelectedTextAttribute) == true {
      let before = value(aim.el)
      try still()
      guard try sent(deadlineNs, { calls.set(aim.el, kAXSelectedTextAttribute, text as CFString) }) else { return false }
      let now = value(aim.el)
      return now != before && now?.contains(text) == true // the text may have been there already
    }
    let wait = max(1, min(10, 5_000 / all.count)) // as in Hands.type
    var looked: UInt64 = 0
    for piece in all {
      if nowNs() - looked > 40_000_000 { try still(); looked = nowNs() }
      switch piece {
      case let .key(code, n):
        try key(CGKeyCode(code), [], aim.pid, deadlineNs); typed += n
        looked = 0 // the next letter may go into another field
        if code == 48 { try pause(30, deadlineNs) }
      case let .text(units, n): try key(0, [], aim.pid, deadlineNs, text: units); typed += n
      }
      try pause(wait, deadlineNs)
    }
    return false
  }

  // MARK: single events

  private var noEvent: Refused { Refused(.helper, "macOS made no input event.") }

  /// Down and up belong together: nothing comes between them, so no key stays down. The up has no Command: some programs would keep the key held.
  private func key(_ code: CGKeyCode, _ flags: CGEventFlags, _ pid: pid_t, _ deadlineNs: UInt64, text: [UInt16]? = nil) throws {
    let both = [true, false].compactMap { stamp(CGEvent(keyboardEventSource: source, virtualKey: code, keyDown: $0), flags: $0 ? flags : flags.subtracting(.maskCommand)) }
    guard both.count == 2 else { throw noEvent }
    if let text { for e in both { e.keyboardSetUnicodeString(stringLength: text.count, unicodeString: text) } }
    try post(both, pid, deadlineNs)
  }
  /// Under the lock that `cancel` takes.
  private func post(_ events: [CGEvent], _ pid: pid_t, _ deadlineNs: UInt64) throws {
    try may()
    try lock.withLock {
      try ready(deadlineNs)
      began = true
      for e in events { calls.post(e, pid) }
    }
  }
  /// Waits, and wakes at once for a `cancel`.
  private func pause(_ ms: Int, _ deadlineNs: UInt64) throws {
    timer.schedule(deadline: .now() + .milliseconds(ms), leeway: .nanoseconds(0))
    awake.wait()
    try lock.withLock { try ready(deadlineNs) }
  }
  /// Under the lock.
  private func ready(_ deadlineNs: UInt64) throws {
    guard !stopped else { throw Refused(.stopped, "The engine was stopped.") }
    guard nowNs() < deadlineNs else { throw Refused(.helper, "The action took too long and was ended.") }
  }
}

extension BehindCalls {
  static let macOS = BehindCalls(
    actions: { el in
      var names: CFArray?
      let answer = AXUIElementCopyActionNames(el, &names)
      return answer == .cannotComplete ? nil : answer == .success ? names as? [String] ?? [] : []
    },
    act: { AXUIElementPerformAction($0, $1 as CFString) },
    look: { var role: CFTypeRef?; return AXUIElementCopyAttributeValue($0, kAXRoleAttribute as CFString, &role) },
    settable: { el, name in
      var yes: DarwinBoolean = false
      let answer = AXUIElementIsAttributeSettable(el, name as CFString, &yes)
      return answer == .cannotComplete ? nil : answer == .success && yes.boolValue
    },
    set: { AXUIElementSetAttributeValue($0, $1 as CFString, $2) },
    read: axValue,
    frame: axFrame,
    inDocument: { el in
      guard let window = axElement(axValue(el, kAXWindowAttribute)) else { return true }
      let late = Late.count, address = axValue(window, kAXDocumentAttribute) as? String
      return address?.isEmpty == false || Late.count > late
    },
    post: { $0.postToPid($1) },
    asked: { world.whole.asked($0) },
    fresh: { pid, el in
      guard world.whole.isChromeLike(pid), let window = axElement(axValue(el, kAXWindowAttribute)), let frame = axFrame(window) else { return }
      refresh(pid, window: frame)
    },
    keys: { pid, el in axElement(axValue(el, kAXWindowAttribute)).map { whoGetsKeys(of: pid, in: $0) } ?? .nobody },
    words: clipboardWords)
}
