import AppKit
import WebKit

// `--check <scenes.json>`: does every step of the list inside this process, on the window's own objects, and compares the
// journal with `expect`. A step that cannot be done from inside is `not checked`, never `ok`.

enum Verdict: Error { case wrong(String), skipped(String) }

/// What the scene shows afterwards; `false` for a text that must be gone.
private let shownAfter: [String: (text: String, there: Bool)] = [
  "button": ("Count 1", true), "button-five": ("Count 5", true), "button-clock": ("Count 1", true), "button-late": ("Finished", true), "button-gone": ("Close card", false),
  "button-renames": ("Finish", true), "button-sheet": ("Sheet is here", true), "button-dialog": ("Dialog is here", true), "alert-button": ("Save it without a site?", false),
  "button-popover": ("Popover is here", true), "button-busy": ("Worked", true), "button-moves": ("Caught", true), "button-arrives": ("Welcome", true), "button-second": ("Chosen 2", true),
  "button-far": ("Chosen 40", true), "toolbar": ("Tool used", true), "link": ("More is here", true), "tab": ("Details are here", true), "menu-bar": ("Count 1", true),
  "menu-right": ("Marked", true), "menu-dead": ("Marked", false), "more": ("Options are here", true), "enter-key": ("Added", true), "shortcut": ("Count 1", true), "wait-text": ("Ready for you, Rina", true),
  "wait-gone": ("Loading", false), "double": ("Opened", true),
  "button-far-plain": ("Chosen 40", true), "crowd-button": ("Closed", true), "menu-deep": ("Exported As PDF", true),
  "click-middle": ("Opened in the background", true), "press-hold": ("Recorded", true), "drag-pause": ("Card is in", true),
  "scroll-zoom": ("Zoom 110", true), "key-repeat": ("Count 5", true), "key-hold": ("Recorded", true),
  "win-two": ("Stamped 1", true), "win-two-back": ("Stamped 2", true), "win-same-nth": ("Stamped 1", true), "win-front": ("Stamped 1", true), "status-menu": ("Marked", true),
]
/// What it shows from the start and still does afterwards.
private let shownAlways = ["button-under": "Panel on top", "wait-never": "Nothing comes", "key-repeat-dead": "Count 0", "click-middle-dead": "Prices"]
/// Clicked with mouse events. `button-five` proves that such clicks arrive, so that none on `button-under` means something.
private let byMouse: Set = ["button-five", "button-under"]
private let roles: Set = ["AXButton", "AXCheckBox", "AXRadioButton", "AXDisclosureTriangle", "AXLink"]

/// One object of the window's Accessibility tree, asked directly. Controls and SwiftUI answer the methods of today, rows of a
/// table only the older attributes, and SwiftUI's objects do not declare the protocol: so by selector.
@MainActor struct Element {
  let object: NSObject
  private static let older = ["accessibilityRole": "AXRole", "accessibilityTitle": "AXTitle", "accessibilityLabel": "AXDescription", "accessibilityValue": "AXValue", "accessibilityChildren": "AXChildren", "accessibilityHelp": "AXHelp"]
  /// A cell speaks for its control, but the name that was given to the control stays there.
  var view: NSView? { object as? NSView ?? (object as? NSCell)?.controlView }

  func read(_ what: String) -> Any? {
    let method = NSSelectorFromString(what), attribute = NSSelectorFromString("accessibilityAttributeValue:")
    if object.responds(to: method), let value = object.perform(method)?.takeUnretainedValue() { return value }
    guard let old = Self.older[what] ?? Optional(what), object.responds(to: attribute) else { return nil }
    return object.perform(attribute, with: old)?.takeUnretainedValue()
  }
  var role: String { read("accessibilityRole") as? String ?? "" }
  /// SwiftUI names a field or a picker only by the text beside it, its title element.
  var names: [String] {
    let title = (read("accessibilityTitleUIElement") as? NSObject).flatMap { Element(object: $0).read("accessibilityValue") as? String }
    return ["accessibilityTitle", "accessibilityLabel", "accessibilityValue"].compactMap { read($0) as? String } + [view?.accessibilityLabel(), title].compactMap { $0 }
  }
  var frame: NSRect {
    if object.responds(to: NSSelectorFromString("accessibilityFrame")), let frame = object.value(forKey: "accessibilityFrame") as? NSRect, !frame.isEmpty { return frame }
    return NSRect(origin: (read("AXPosition") as? NSValue)?.pointValue ?? .zero, size: (read("AXSize") as? NSValue)?.sizeValue ?? .zero)
  }
  var middle: NSPoint { NSPoint(x: frame.midX, y: frame.midY) }
  func press() {
    let press = #selector(NSAccessibilityProtocol.accessibilityPerformPress), older = NSSelectorFromString("accessibilityPerformAction:")
    if object.responds(to: press) { _ = object.perform(press) } else if object.responds(to: older) { _ = object.perform(older, with: "AXPress") }
  }
  func all(_ depth: Int = 0) -> [Element] {
    depth > 24 ? [] : [self] + (read("accessibilityChildren") as? [Any] ?? []).compactMap { $0 as? NSObject }.flatMap { Element(object: $0).all(depth + 1) }
  }
}

@MainActor private final class Raised { nonisolated init() {}; var `is` = false }

final class Check: @unchecked Sendable {
  let sweep: Sweep
  private let list: URL
  /// Written and read on the main thread only.
  @MainActor private var lines: [[String: Any]] = []
  @MainActor private var menu: NSMenu?
  /// The window that a step named last; nil is the one of the scene.
  @MainActor var atWork: NSWindow?

  @MainActor init(_ sweep: Sweep, _ list: URL) {
    (self.sweep, self.list) = (sweep, list)
    Journal.sink = { self.lines.append($0) }
  }

  func start() {
    setlinebuf(stdout)
    Thread.detachNewThread { [self] in
      guard let data = try? Data(contentsOf: list), let file = try? JSONSerialization.jsonObject(with: data) as? [String: Any], let scenes = file["scenes"] as? [[String: Any]] else {
        print("wrong \(list.path) is not the list")
        exit(1)
      }
      var wrong = 0
      // SwiftUI builds its Accessibility tree only once somebody asked: this process asks itself for its role.
      main { var role: AnyObject?; AXUIElementCopyAttributeValue(AXUIElementCreateApplication(getpid()), kAXRoleAttribute as CFString, &role) }
      // A folder of its own unless one was named.
      let own = FileManager.default.temporaryDirectory.appendingPathComponent("sweep-check-\(getpid())"), named = main { Files.folder != nil }
      if !named {
        do { try FileManager.default.createDirectory(at: own, withIntermediateDirectories: false) } catch { print("wrong no folder for the files: \(error)"); exit(1) }
        main { Files.folder = own }
      }
      for scene in scenes {
        let id = scene["id"] as! String, kits = scene["kits"] as! [String]
        for kit in ["appkit", "swiftui"] where !kits.contains(kit) && main({ (kit == "appkit" ? appKitScenes : swiftUIScenes)[id] != nil }) {
          wrong += 1
          print("\(id) \(kit): wrong built, but not in the list")
        }
        for kit in kits {
          var verdict = "ok"
          do { try run(scene, id, kit) } catch Verdict.skipped(let why) { verdict = "not checked \(why)" } catch Verdict.wrong(let what) { verdict = "wrong \(what)"; wrong += 1 } catch { verdict = "wrong \(error)"; wrong += 1 }
          print("\(id) \(kit): \(verdict)")
        }
      }
      if !named {
        do { try FileManager.default.removeItem(at: own) } catch { wrong += 1; print("wrong \(own.path) stays: \(error)") }
      }
      exit(wrong == 0 ? 0 : 1)
    }
  }

  // MARK: the two threads

  @discardableResult func main<T>(_ act: @escaping @MainActor () -> T) -> T {
    var result: T?
    let done = DispatchSemaphore(value: 0)
    onLoop { result = act(); done.signal() }
    done.wait()
    return result!
  }
  /// For what may keep the main thread: a modal alert, a busy press.
  func fire(_ act: @escaping @MainActor () -> Void) { onLoop(act); pause(0.05) }
  func pause(_ seconds: Double) { Thread.sleep(forTimeInterval: seconds) }

  func until(_ seconds: Double, _ met: () -> Bool) -> Bool {
    let end = Date(timeIntervalSinceNow: seconds)
    while Date() < end { if met() { return true }; pause(0.02) }
    return met()
  }

  // MARK: one scene

  func open(_ id: String, _ kit: String) throws {
    main { self.lines = []; self.menu = nil; self.atWork = nil; self.sweep.take("{\"scene\":\"\(id)\",\"kit\":\"\(kit)\"}") }
    guard until(12, { main { self.lines.contains { $0["ready"] != nil || $0["error"] != nil } } }) else { throw Verdict.wrong("no answer") }
    if let why = main({ self.lines.compactMap { $0["error"] as? String }.first }) { throw why == "no page" ? Verdict.skipped(why) : Verdict.wrong(why) }
  }

  private func run(_ scene: [String: Any], _ id: String, _ kit: String) throws {
    if id == "double", kit != "webkit" { try clicksCounted(kit) }
    if id == "hover", kit != "webkit" { try pointerAvoided(kit) }
    try handsMeasured(id, kit)
    try windowsMeasured(id, (scene["steps"] as! [String])[0], kit)
    try panelsMeasured(id, kit)
    try open(id, kit)
    try readable(scene, id, kit)
    if let (text, there) = shownAfter[id], shows(text, kit) == there { throw Verdict.wrong("\"\(text)\" at the start") }
    let width = main { self.sweep.stage!.window.frame.width }

    for step in scene["steps"] as! [String] { try kit == "webkit" ? pageStep(step, id) : nativeStep(step, id, kit) }

    let expect = scene["expect"] as? [String: Any]
    if let holds = expect?["holds"] as? String {
      pause(0.3)
      let held = kit == "webkit" ? script("window.sweepHolds()") as? String : main { self.sweep.stage?.holds }
      guard held == holds else { throw Verdict.wrong("holds \(held ?? "null")") }
    }
    if let expect {
      if expect["event"] != nil {
        _ = until(1.5) { main { self.meets(expect) } }
        pause(0.25) // one too many comes late
        guard main({ self.meets(expect) }) else { throw Verdict.wrong("journal \(told())") }
      }
    } else {
      pause(0.4)
      guard main({ self.events.isEmpty }) else { throw Verdict.wrong("journal \(told())") }
    }
    if main({ self.lines.contains { $0["event"] as? String == "active" } }) { throw Verdict.wrong("came to the front") }
    if let (text, there) = shownAfter[id] ?? shownAlways[id].map({ ($0, true) }), !until(3.5, { shows(text, kit) == there }) { throw Verdict.wrong("\"\(text)\" is \(there ? "not there" : "still there")") }
    if id == "button-window", main({ self.sweep.stage!.window.isVisible }) { throw Verdict.wrong("the window is still there") }
    if id == "button-grows", main({ self.sweep.stage!.window.frame.width }) != width + 80 { throw Verdict.wrong("the window did not grow by 80") }
    if id == "fill-cut", kit != "webkit", let shown = main({ self.writer("Short")?.string }), shown != "abc" { throw Verdict.wrong("the field shows \(shown)") }
    if id == "button-dead-tip", !tipped(kit) { throw Verdict.wrong("no help text \"A small tip\"") }
    if id.hasPrefix("win-") || id == "status-menu" { try windowsGone(kit) }
    if id == "panel-save", main({ try? String(contentsOf: Files.folder!.appendingPathComponent("sub/new.txt"), encoding: .utf8) }) != "A copy" { throw Verdict.wrong("the file was not written") }
    if id.hasPrefix("panel-") { try panelsGone(kit) }
  }

  /// Every way to click the card of `double`, each in a new scene: what is told at once and what after the wait for a second click.
  private func clicksCounted(_ kit: String) throws {
    let wait = NSEvent.doubleClickInterval + 0.3
    func expect(_ what: String, _ journal: String, _ line: String?) throws {
      if told() != journal { throw Verdict.wrong("\(what): journal \(told())") }
      for text in ["Chosen", "Opened"] where shows(text, kit) != (text == line) { throw Verdict.wrong("\(what): \"\(text)\" is \(text == line ? "not there" : "there")") }
    }
    try open("double", kit)
    try mouse("Card", 1)
    try expect("one click, at once", "", nil)
    pause(wait)
    try expect("one click", "pressed=single", "Chosen")

    try open("double", kit)
    for clicks in 1...2 { try mouse("Card", 1, clicks: clicks) }
    try expect("two clicks, at once", "pressed=double", "Opened")
    pause(wait)
    try expect("two clicks", "pressed=double", "Opened")

    try open("double", kit)
    for clicks in 1...3 { try mouse("Card", 1, clicks: clicks) }
    pause(wait)
    if !told().hasPrefix("pressed=double") { throw Verdict.wrong("three clicks: journal \(told())") }

    try open("double", kit)
    try mouse("Card", 1)
    try open("double", kit)
    pause(wait)
    try expect("left during the wait", "", nil)

    fire { self.pressable("Card")?.press() }
    try expect("a press without the mouse", "pressed=single", "Chosen")
  }

  /// The card of `hover` with the pointer said to be in either half, outside, and three times on the card that was there before.
  private func pointerAvoided(_ kit: String) throws {
    defer { main { Stage.pointer = { NSEvent.mouseLocation } } }
    var card = NSRect.zero
    func place(_ what: String, _ pointer: NSPoint) throws {
      main { Stage.pointer = { pointer } }
      try open("hover", kit)
      guard until(2, { main { self.pressable("Card") != nil } }) else { throw Verdict.wrong("no \"Card\"") }
      card = main { self.pressable("Card")!.frame }
      let content = main { self.content }
      if card.isEmpty || card.contains(pointer) || !content.contains(card) { throw Verdict.wrong("pointer \(what): the card is at \(card) in \(content)") }
    }
    try place("outside", NSPoint(x: -9000, y: -9000))
    let content = main { self.content }
    try place("in the upper half", NSPoint(x: content.midX, y: content.maxY - 50))
    try place("in the lower half", NSPoint(x: content.midX, y: content.minY + 50))
    for _ in 1...3 { try place("on the last card", NSPoint(x: card.midX, y: card.midY)) }
  }
  @MainActor private var content: NSRect { let window = sweep.stage!.window; return window.contentRect(forFrameRect: window.frame) }

  @MainActor private var events: [[String: Any]] { lines.filter { $0["event"] != nil && $0["event"] as? String != "active" } }
  func told() -> String { main { self.events.map { "\($0["event"]!)=\($0["value"] ?? "-")" }.joined(separator: " ") } }

  /// The rule of the runner: with `times` so many of that name and value, else the last of that name has the value.
  @MainActor private func meets(_ expect: [String: Any]) -> Bool {
    let value = expect["value"] as? String, same = events.filter { $0["event"] as? String == expect["event"] as? String }
    if let between = expect["between"] as? [Double] { return (same.last?["value"] as? String).flatMap(Double.init).map { between[0] <= $0 && $0 <= between[1] } ?? false }
    guard let times = expect["times"] as? Int else { return same.last.map { $0["value"] as? String == value } ?? false }
    return same.filter { value == nil || $0["value"] as? String == value }.count == times
  }

  // MARK: what the window says of itself

  /// The controls of that name first, plain texts after them; never the window, which has the program's name.
  @MainActor func named(_ name: String) -> [Element] {
    let hits = NSApp.windows.filter(\.isVisible).flatMap { Element(object: $0).all() }.filter { !($0.object is NSWindow) && $0.names.contains(name) }
    return hits.filter { $0.role != "AXStaticText" } + hits.filter { $0.role == "AXStaticText" }
  }
  @MainActor private var rows: [Element] { Element(object: sweep.stage!.window).all().filter { $0.role == "AXRow" } }
  @MainActor private func pressable(_ name: String, _ nth: Int = 1) -> Element? {
    let hits = named(name).filter { roles.contains($0.role) }
    return hits.count >= nth ? hits[nth - 1] : nil
  }
  private func shows(_ text: String, _ kit: String) -> Bool {
    kit == "webkit" ? (script("document.body.innerText") as? String)?.contains(text) == true : main { !self.named(text).isEmpty }
  }
  private func tipped(_ kit: String) -> Bool {
    kit == "webkit" ? script("!!document.querySelector('button[title=\"A small tip\"]')") as? Bool == true : main { self.pressable("Idle")?.read("accessibilityHelp") as? String == "A small tip" }
  }
  /// By the view and not the role: a field that cannot be edited has the role of a plain text in AppKit.
  @MainActor private func field(_ name: String) -> NSView? {
    named(name).compactMap(\.view).first { ($0 as? NSTextField)?.isSelectable ?? ($0 is NSTextView) }
  }
  /// Gives the field of that name the keyboard and answers the text view that writes into it.
  @MainActor func writer(_ name: String) -> NSTextView? {
    guard let window = sweep.stage?.window, let view = field(name) else { return nil }
    if view !== window.firstResponder, (view as? NSControl)?.currentEditor() == nil { window.makeFirstResponder(view) }
    return window.firstResponder as? NSTextView
  }

  // MARK: a step in the native kits

  /// `click "Pick" #2` → click, [Pick], 2
  private func parts(_ step: String) -> (verb: String, names: [String], nth: Int) {
    let quoted = try! NSRegularExpression(pattern: #""(?:[^"\\]|\\.)*""#), whole = step as NSString
    let names = quoted.matches(in: step, range: NSRange(location: 0, length: whole.length)).map { match in
      (try? JSONSerialization.jsonObject(with: Data(whole.substring(with: match.range).utf8), options: .fragmentsAllowed)) as? String ?? ""
    }
    return (String(step.prefix { $0 != "\"" }).trimmingCharacters(in: .whitespaces), names, step.range(of: " #").flatMap { Int(step[$0.upperBound...]) } ?? 1)
  }

  private func nativeStep(_ step: String, _ id: String, _ kit: String) throws {
    let (verb, names, nth) = parts(step), name = names.first ?? "", missing = Verdict.wrong("no \"\(name)\"")
    if try windowStep(step, verb, names, nth, id) || panelStep(verb, names, id, kit) || handStep(verb, names, id, "") || controlStep(step, verb, names, id) { return }
    switch verb {
    case "click", "click field":
      if ["button-acts-errors", "button-errors"].contains(id) { return try pressAndErr(name, acts: id == "button-acts-errors") }
      if let item = main({ self.menuItem(name) }) { return main { item.menu!.performActionForItem(at: item.menu!.index(of: item)) } }
      if main({ NSApp.mainMenu!.items.contains { $0.title == name } }) { return }
      // A control that comes by itself is there after a while.
      guard until(2, { main { self.named(name).count >= nth } }) else { throw missing }
      if main({ self.named(name)[0].role == "AXPopUpButton" }) {
        return main { self.menu = (self.sweep.stage!.window.contentView.flatMap { self.first(NSPopUpButton.self, in: $0) })?.menu }
      }
      if main({ self.writer(name) }) != nil { return }
      if id == "row" {
        // Behind other programs a window keeps the first click on a table for itself: by arrow keys.
        let place = main { () -> Int in
          self.sweep.stage!.window.makeFirstResponder(self.first(NSTableView.self, in: self.sweep.stage!.window.contentView!))
          return self.rows.firstIndex { $0.all().contains { $0.names.contains(name) } }!
        }
        return (0...place).forEach { _ in key("\u{F701}", 125) }
      }
      if byMouse.contains(id) || main({ self.pressable(name, nth) }) == nil { return try mouse(name, nth) }
      fire { self.pressable(name, nth)?.press() }
    case "check", "uncheck":
      guard let on = main({ self.pressable(name)?.read("accessibilityValue") as? Int }) else { throw missing }
      if (on == 1) != (verb == "check") { fire { self.pressable(name)?.press() } }
    case "fill":
      guard main({ self.field(name) }) != nil else { throw Verdict.wrong("no field \"\(name)\"") }
      let text = main { self.writer(name) }, takes = main { text?.isEditable == true }
      if takes == (id == "fill-fixed") { throw Verdict.wrong("\"\(name)\" \(takes ? "takes" : "refuses") a text") }
      if takes { main { text!.selectAll(nil); text!.insertText(names[1], replacementRange: text!.selectedRange()) } }
    case "type":
      for letter in name { key(String(letter), 0) }
    case "key tab": key("\t", 48)
    case "key enter": key("\r", 36)
    case "key cmd+shift+h", "key cmd+shift+j":
      let letter = String(verb.last!)
      main { _ = NSApp.mainMenu!.performKeyEquivalent(with: self.keyEvent(letter, letter == "h" ? 4 : 38, [.command, .shift])) }
    case "right":
      guard until(1, { main { self.pressable(name) != nil } }) else { throw missing }
      main {
        let window = self.sweep.stage!.window, at = window.convertPoint(fromScreen: self.pressable(name)!.middle)
        self.menu = window.contentView!.hitTest(at)?.menu(for: self.mouseEvent(.rightMouseDown, at, window, 1))
        self.menu?.update()
      }
      if main({ self.menu }) == nil { throw Verdict.wrong("no context menu") }
    case "scroll":
      let found = main { () -> Bool in
        guard let area = self.named(name).first(where: { $0.role == "AXScrollArea" })?.object as? NSScrollView ?? self.first(NSScrollView.self, in: self.sweep.stage!.window.contentView!), !self.named(name).isEmpty else { return false }
        let clip = area.contentView, most = area.documentView!.frame.height - clip.bounds.height
        clip.scroll(to: NSPoint(x: 0, y: min(most, clip.bounds.minY + 300)))
        area.reflectScrolledClipView(clip)
        return true
      }
      if !found { throw missing }
    case "double":
      try mouse(name, 1)
      try mouse(name, 1, clicks: 2)
    case let wait where wait.hasPrefix("wait"): return // what comes or not is judged afterwards
    default: throw Verdict.skipped("\(verb) needs the real pointer")
    }
  }

  /// The press must raise, which the main loop survives, and the box be changed or not as the scene says. That AppKit answers
  /// a program outside with an error cannot be seen from here.
  private func pressAndErr(_ name: String, acts: Bool) throws {
    guard let box = main({ self.pressable(name) }) else { throw Verdict.wrong("no \"\(name)\"") }
    let raised = Raised()
    fire { raised.is = true; box.press(); raised.is = false }
    if !main({ raised.is }) { throw Verdict.wrong("the press came back without an error") }
    if !acts { try mouse(name, 1) }
    if main({ self.pressable(name)?.read("accessibilityValue") as? Int }) != (acts ? 1 : 0) { throw Verdict.wrong("the checkbox is \(acts ? "unchanged" : "changed")") }
  }

  @MainActor private func menuItem(_ name: String) -> NSMenuItem? {
    menu?.items.first { $0.title == name } ?? NSApp.mainMenu!.items.first { $0.title == "Tools" }?.submenu?.items.first { $0.title == name }
  }
  @MainActor func first<V: NSView>(_ type: V.Type, in view: NSView) -> V? {
    view as? V ?? view.subviews.lazy.compactMap { self.first(type, in: $0) }.first
  }

  @MainActor func mouseEvent(_ type: NSEvent.EventType, _ at: NSPoint, _ window: NSWindow, _ clicks: Int) -> NSEvent {
    NSEvent.mouseEvent(with: type, location: at, modifierFlags: [], timestamp: ProcessInfo.processInfo.systemUptime, windowNumber: window.windowNumber, context: nil, eventNumber: 0, clickCount: clicks, pressure: 1)!
  }
  func mouse(_ name: String, _ nth: Int, clicks: Int = 1) throws {
    guard main({ self.named(name).count >= nth }) else { throw Verdict.wrong("no \"\(name)\"") }
    main {
      let window = self.sweep.stage!.window, at = window.convertPoint(fromScreen: self.named(name)[nth - 1].middle), down = self.mouseEvent(.leftMouseDown, at, window, clicks)
      NSApp.postEvent(self.mouseEvent(.leftMouseUp, at, window, clicks), atStart: false) // a pressed control waits for it in its own loop
      window.sendEvent(down)
    }
    pause(0.08)
  }

  @MainActor func keyEvent(_ text: String, _ code: UInt16, _ flags: NSEvent.ModifierFlags = [], _ type: NSEvent.EventType = .keyDown, again: Bool = false) -> NSEvent {
    NSEvent.keyEvent(with: type, location: .zero, modifierFlags: flags, timestamp: ProcessInfo.processInfo.systemUptime, windowNumber: sweep.stage!.window.windowNumber, context: nil, characters: text, charactersIgnoringModifiers: text, isARepeat: again, keyCode: code)!
  }
  func key(_ text: String, _ code: UInt16, _ flags: NSEvent.ModifierFlags = []) {
    main { self.sweep.stage!.window.sendEvent(self.keyEvent(text, code, flags)) }
    pause(0.03)
  }

  // MARK: a step in the page

  func script(_ source: String) -> Any? {
    var result: Any?
    let done = DispatchSemaphore(value: 0)
    onLoop {
      guard let web = self.sweep.web else { done.signal(); return }
      web.evaluateJavaScript(source) { value, _ in result = value; done.signal() }
    }
    _ = done.wait(timeout: .now() + 5)
    return result
  }

  private func pageStep(_ step: String, _ id: String) throws {
    let (verb, names, nth) = parts(step)
    let args = String(data: try! JSONSerialization.data(withJSONObject: [verb, names, nth, step]), encoding: .utf8)!
    if verb.hasPrefix("wait") { return }
    if try panelStep(verb, names, id, "webkit") || handStep(verb, names, id, "webkit") || pageReach(step, verb, names, id) { return }
    if ["key tab", "key enter"].contains(verb) { throw Verdict.skipped("\(verb) needs a real key in the page") }
    if ["hover", "drag"].contains(verb) { throw Verdict.skipped("\(verb) needs the real pointer") }
    // What a key would do to the text is done by the page's own editing commands: they say `input` and `selectionchange` as a key does.
    let source = """
    (([verb, names, nth, step]) => {
      const name = (e) => (e.getAttribute("aria-label") || e.labels?.[0]?.innerText || e.innerText || "").trim();
      if (verb === "type") return document.execCommand("insertText", false, names[0]);
      if (verb === "key cmd+right") { getSelection().modify("move", "forward", "lineboundary"); return true; }
      if (verb === "key alt+shift+right") { getSelection().modify("extend", "forward", "word"); return true; }
      if (verb.startsWith("key")) { document.dispatchEvent(new KeyboardEvent("keydown", { key: verb.at(-1), code: "Key" + verb.at(-1).toUpperCase(), metaKey: true, shiftKey: true, bubbles: true, cancelable: true })); return true; }
      const all = [...document.querySelectorAll("button,input,textarea,select,a,summary,[role]")].filter((e) => name(e) === names[0]), e = all[nth - 1];
      if (!e) return false;
      if (verb === "select" || verb === "caret") {
        const from = e.value.indexOf(names[1]), to = e.value.indexOf(names.at(-1)) + names.at(-1).length;
        const at = step.includes('" after "') ? to : from;
        e.focus();
        e.setSelectionRange(verb === "caret" ? at : from, verb === "caret" ? at : to);
        return true;
      }
      if (verb === "set" && !e.matches("input")) {
        for (const kind of ["pointerdown", "mousedown", "pointermove", "mousemove", "pointerup", "mouseup", "click"]) e.dispatchEvent(new MouseEvent(kind, { clientX: e.getBoundingClientRect().x + 80, bubbles: true }));
        for (const kind of ["keydown", "keyup"]) e.dispatchEvent(new KeyboardEvent(kind, { key: "ArrowRight", bubbles: true }));
        return e.getAttribute("aria-valuenow") === "10";
      }
      if (verb === "set" || verb === "pick") {
        e.value = verb === "pick" ? names[1] : step.split(" ").at(-1).replace("%", "");
        for (const kind of ["input", "change"]) e.dispatchEvent(new Event(kind, { bubbles: true }));
        return true;
      }
      if (verb === "fill") { e.focus(); e.select(); document.execCommand("insertText", false, names[1]); return true; }
      if ((verb === "check" || verb === "uncheck") && e.checked === (verb === "check")) return true;
      e.scrollIntoView({ block: "center" });
      const box = e.getBoundingClientRect(), top = document.elementFromPoint(box.x + box.width / 2, box.y + box.height / 2);
      const hit = e.contains(top) ? e : top;
      if (e.matches("input:not([type=checkbox]):not([type=radio]),textarea")) hit.focus();
      hit.click();
      if (verb === "double") { hit.dispatchEvent(new MouseEvent("click", { detail: 2, bubbles: true })); hit.dispatchEvent(new MouseEvent("dblclick", { detail: 2, bubbles: true })); }
      return true;
    })(\(args))
    """
    guard until(2, { script(source) as? Bool == true }) else { throw Verdict.wrong("no \"\(names.first ?? verb)\"") }
  }
}
