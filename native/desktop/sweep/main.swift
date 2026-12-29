import AppKit
import SwiftUI
import WebKit

// "Sweep Test": shows any scene of scenes.json on command and writes down by itself what really happened in it.
// The protocol and the reason for it: docs/plans/desktop-root-cause-t2081.md, section "The sweep".

/// Runs on the main loop in every common mode, so also while a menu, a drag or a modal alert has the loop.
func onLoop(_ act: @escaping @MainActor () -> Void) {
  RunLoop.main.perform(inModes: [.common]) { MainActor.assumeIsolated(act) }
  CFRunLoopWakeUp(CFRunLoopGetMain())
}

@MainActor @discardableResult func timer(_ ms: Int, repeats: Bool = false, _ act: @escaping @MainActor () -> Void) -> Timer {
  let timer = Timer(timeInterval: Double(ms) / 1000, repeats: repeats) { _ in MainActor.assumeIsolated(act) }
  RunLoop.main.add(timer, forMode: .common)
  return timer
}

/// stdout, one JSON object per line. `--check` listens instead.
@MainActor enum Journal {
  static var sink: (([String: Any]) -> Void)?
  static func write(_ line: [String: Any]) {
    if let sink { return sink(line) }
    var data = try! JSONSerialization.data(withJSONObject: line, options: [.sortedKeys, .withoutEscapingSlashes])
    data.append(10)
    FileHandle.standardOutput.write(data)
  }
}

typealias Maker = @MainActor (Stage) -> NSView

/// One scene from its request to the next one: what the program itself holds, its timers and its place in the journal.
@MainActor final class Stage: ObservableObject {
  let id: String, window: NSWindow
  @Published var count = 0
  @Published var clock = 0
  @Published var shown = false
  @Published var on = false
  /// The line that a press writes; blank and not empty, so that it has its height from the start.
  @Published var note = " "
  @Published var pick = ""
  @Published var place: CGFloat = 0
  @Published var texts: [String: String] = [:]
  /// The text fields in the order in which `state` tells them; empty where a scene has none.
  var fields: [String] = []
  /// What `state` tells instead of the fields, looked up when it is asked: the rows in view.
  var seen: (() -> String)?
  /// The item "Count up" of the menu "Tools", in the two scenes that have it.
  var tool: (key: String, act: () -> Void)?
  /// The menu "File", in the two scenes that have it.
  var file: [NSMenuItem] = []
  @Published var amount = 0.0
  @Published var date = Date()
  @Published var marks: Set<String> = []
  /// What each event told last, and before the first one what the control has at the start.
  var known: [String: String] = [:]
  /// AppKit holds targets and delegates weakly.
  var keep: [AnyObject] = []
  /// Runs once after the first layout, just before `ready`.
  var laidOut: (() -> Void)?
  /// Other windows and the menu-bar icon of the scene; `leave` takes them away.
  var others: [NSWindow] = []
  var icon: NSStatusItem?
  /// Runs once all windows of the scene are on the screen.
  var opens: (() -> Void)?
  /// False while something of the scene is still on its way: `ready` waits for it.
  var stands: () -> Bool = { true }

  private var start: TimeInterval?
  private var over = false
  private var waiting: [() -> Void] = []
  private var timers: [Timer] = []

  init(id: String, window: NSWindow) { (self.id, self.window) = (id, window) }

  var holds: String? { seen?() ?? (fields.isEmpty ? nil : fields.map { texts[$0] ?? "" }.joined(separator: "|")) }
  var ms: Int { start.map { Int((ProcessInfo.processInfo.systemUptime - $0) * 1000) } ?? 0 }

  func say(_ event: String, _ value: String? = nil) {
    guard start != nil, !over else { return }
    var line: [String: Any] = ["event": event, "ms": ms]
    line["value"] = value
    Journal.write(line)
  }

  /// Only when the control has another state than before: an action also comes without one.
  func changed(_ event: String, _ now: String) {
    if known.updateValue(now, forKey: event) != now { say(event, now) }
  }

  /// Writes down what is marked in the text area of this window, whoever marks it. A caret marks nothing and is no event.
  func watchMarks(_ told: @escaping (String) -> String = { $0 }) {
    keep.append(NotificationCenter.default.addObserver(forName: NSTextView.didChangeSelectionNotification, object: nil, queue: nil) { [weak self] note in
      MainActor.assumeIsolated {
        guard let self, let text = note.object as? NSTextView, text.window === self.window, !text.isFieldEditor else { return }
        let mark = told((text.string as NSString).substring(with: text.selectedRange()))
        if mark.isEmpty { self.known["marked"] = nil } else { self.changed("marked", mark) }
      }
    })
  }

  /// From now, or from `ready` when the scene is still being built.
  func after(_ ms: Int, _ act: @escaping () -> Void) {
    guard start != nil else { return waiting.append { [weak self] in self?.after(ms, act) } }
    timers.append(timer(ms, act))
  }

  func every(_ ms: Int, _ act: @escaping () -> Void) {
    guard start != nil else { return waiting.append { [weak self] in self?.every(ms, act) } }
    timers.append(timer(ms, repeats: true, act))
  }

  /// 200 points in 1000 ms. Moved step by step: a Core Animation would name the last place to Accessibility at once.
  func slide(_ act: @escaping (CGFloat) -> Void) {
    every(16) { [unowned self] in act(200 * min(1, CGFloat(ms) / 1000)) }
  }

  func begin() {
    start = ProcessInfo.processInfo.systemUptime
    waiting.forEach { $0() }
    waiting = []
  }

  func end() {
    over = true
    timers.forEach { $0.invalidate() }
  }

  /// After `end`, once no menu and no alert is open any more. A minimised window is not visible, so it is closed from here.
  func leave() {
    for window in others {
      window.delegate = nil
      window.sheets.forEach { window.endSheet($0) }
      window.contentView = nil
      window.close()
    }
    others = []
    icon.map { NSStatusBar.system.removeStatusItem($0) }
    icon = nil
  }

  func press() { say("pressed"); count += 1 }
  func closeWindow() { say("pressed"); window.close() }
  func growWindow() {
    say("pressed")
    var frame = window.frame
    frame.size.width += 80
    window.setFrame(frame, display: true)
  }
  /// The main thread is busy inside the press, as in a program that works without a second thread.
  func work() { say("pressed"); Thread.sleep(forTimeInterval: 3); shown = true }
  private var single: Timer?
  /// One click from two, by the click that is being handled: one is only told once no second one followed. An Accessibility
  /// press comes without a click and is told at once. `told` gets the line that the scene then shows.
  func clicked(_ told: @escaping (String) -> Void = { _ in }) {
    let tell = { [unowned self] (value: String, words: String) in say("pressed", value); note = words; told(words) }
    single?.invalidate()
    guard let event = NSApp.currentEvent, event.type == .leftMouseUp, ProcessInfo.processInfo.systemUptime - event.timestamp < 0.5 else { return tell("single", "Chosen") }
    // Clicks in a row are counted on: the fourth is the second of the next pair.
    if event.clickCount.isMultiple(of: 2) { return tell("double", "Opened") }
    let wait = timer(Int(NSEvent.doubleClickInterval * 1000)) { tell("single", "Chosen") }
    timers.append(wait) // ends with the scene
    single = wait
  }

  /// Where the pointer is; `--check` puts another place here, the pointer itself is never moved.
  static var pointer: () -> NSPoint = { NSEvent.mouseLocation }
  /// Down into the other half when the pointer lies in the upper one: a card that comes under a resting pointer is never entered.
  func avoidPointer() {
    let content = window.contentRect(forFrameRect: window.frame), at = Stage.pointer()
    place = content.contains(at) && at.y >= content.midY ? content.height / 2 : 0
  }

  private var lastPlace: CGFloat = 0
  /// Held inside the content, so that the bounce at an end is no new place.
  private func scrolled(_ clip: NSClipView) {
    let next = min(max(0, clip.bounds.minY), max(0, (clip.documentView?.frame.height ?? 0) - clip.bounds.height)).rounded()
    if next != lastPlace { say("scrolled", "moved") }
    lastPlace = next
  }
  func watch(_ clip: NSClipView) {
    clip.postsBoundsChangedNotifications = true
    keep.append(NotificationCenter.default.addObserver(forName: NSView.boundsDidChangeNotification, object: clip, queue: nil) { [weak self, weak clip] _ in
      MainActor.assumeIsolated { if let clip { self?.scrolled(clip) } }
    })
  }
}

@MainActor final class Sweep: NSObject, NSApplicationDelegate, WKScriptMessageHandler, WKNavigationDelegate, WKUIDelegate {
  static let size = NSSize(width: 640, height: 520), margin: CGFloat = 40, pageLimit = 10_000, frontLimit = 3_000
  static let standLimit: TimeInterval = 4
  static let pageKeys: Set = ["key-repeat", "key-hold"]
  let page: URL?
  private(set) var stage: Stage?
  private(set) var web: WKWebView?
  private(set) var menus: [NSMenu] = []
  private var lines: [String] = [], busy = false
  private var pageReady: (() -> Void)?
  private var before: NSRunningApplication?
  private var frontWait: (want: Bool, limit: Timer)?
  private let activity = ProcessInfo.processInfo.beginActivity(options: [.userInitiatedAllowingIdleSystemSleep, .latencyCritical], reason: "exact timers behind other windows")
  var launched: (() -> Void)?

  init(page: URL?) { self.page = page }

  func applicationDidFinishLaunching(_ note: Notification) {
    NSWindow.allowsAutomaticWindowTabbing = false
    let center = NotificationCenter.default
    center.addObserver(self, selector: #selector(menuOpened), name: NSMenu.didBeginTrackingNotification, object: nil)
    center.addObserver(self, selector: #selector(menuClosed), name: NSMenu.didEndTrackingNotification, object: nil)
    NSApp.mainMenu = mainMenu(nil)
    launched?()
  }
  @objc private func menuOpened(_ note: Notification) { (note.object as? NSMenu).map { menus.append($0) } }
  @objc private func menuClosed(_ note: Notification) { menus.removeAll { $0 === note.object as? NSMenu } }
  func applicationShouldTerminateAfterLastWindowClosed(_ app: NSApplication) -> Bool { false }
  func applicationSupportsSecureRestorableState(_ app: NSApplication) -> Bool { true }

  // MARK: the commands, one after the other

  func take(_ line: String) { lines.append(line); next() }
  private func next() {
    while !busy, !lines.isEmpty { handle(lines.removeFirst()) }
  }
  private func done(_ answer: [String: Any]) {
    Journal.write(answer)
    guard busy else { return }
    busy = false
    onLoop { self.next() }
  }
  private func fail(_ why: String) { done(["error": why]) }

  private func handle(_ line: String) {
    guard !line.allSatisfy(\.isWhitespace) else { return fail("empty line") }
    guard let ask = (try? JSONSerialization.jsonObject(with: Data(line.utf8))) as? [String: Any] else { return fail("not a JSON object") }
    if let cmd = ask["cmd"] as? String {
      switch cmd {
      case "state": state()
      case "front": front()
      case "back": back()
      case "quit": exit(0)
      default: fail("unknown command \(cmd.prefix(80))")
      }
    } else if let id = ask["scene"] as? String {
      scene(id, ask["kit"] as? String ?? "")
    } else {
      fail("neither scene nor cmd")
    }
  }

  private func state() {
    guard let web else { return done(["holds": stage?.holds ?? NSNull()]) }
    busy = true
    web.evaluateJavaScript("window.sweepHolds()") { [self] value, error in
      if let error { fail("page: \(error.localizedDescription)") } else { done(["holds": value as? String ?? NSNull()]) }
    }
  }

  // MARK: a scene

  private func scene(_ id: String, _ kit: String) {
    guard appKitScenes[id] != nil || swiftUIScenes[id] != nil || page.map({ pageKits($0)[id] != nil }) == true else { return fail("unknown scene \(id.prefix(80))") }
    let make: Maker?
    switch kit {
    case "appkit": make = appKitScenes[id]
    case "swiftui": make = swiftUIScenes[id]
    case "webkit":
      guard let page else { return fail("no page") }
      if pageKits(page)[id]?.contains(kit) == false { make = nil } else { make = { self.open(page, $0) } }
    default: return fail("unknown kit \(kit.prefix(80))")
    }
    guard let make else { return fail("scene \(id) has no kit \(kit)") }
    busy = true
    clear { [self] in
      if id.hasPrefix("panel-") { do { try Files.fill() } catch { return fail("files: \(error.localizedDescription)") } }
      show(id, kit, make)
    }
  }

  /// Which kits a scene has, from the list beside the page.
  private func pageKits(_ page: URL) -> [String: [String]] {
    let list = page.deletingLastPathComponent().appendingPathComponent("scenes.json")
    let scenes = (try? Data(contentsOf: list)).flatMap { try? JSONSerialization.jsonObject(with: $0) as? [String: Any] }?["scenes"] as? [[String: Any]] ?? []
    return Dictionary(scenes.map { ($0["id"] as? String ?? "", $0["kits"] as? [String] ?? []) }, uniquingKeysWith: { $1 })
  }

  /// Ends what the old scene still has open. Menus and modal alerts have a loop of their own that must return first.
  private func clear(_ then: @escaping () -> Void) {
    stage?.end()
    let panels = openPanels
    if menus.isEmpty, NSApp.modalWindow == nil, panels.isEmpty {
      stage?.leave()
      return then()
    }
    menus.last?.cancelTrackingWithoutAnimation()
    // Sent by the loop and not from here: abortModal raises, and no Swift frame may lie in between.
    if NSApp.modalWindow != nil { NSApp.perform(#selector(NSApplication.abortModal), with: nil, afterDelay: 0, inModes: [.common]) }
    panels.forEach { panel in
      panel.sheets.forEach { panel.endSheet($0) } // the question whether to replace a file
      panel.cancel(nil)
    }
    timer(20) { self.clear(then) }
  }

  private func show(_ id: String, _ kit: String, _ make: Maker) {
    let old = stage?.window
    let window = NSWindow(contentRect: .zero, styleMask: [.titled, .closable, .miniaturizable, .resizable], backing: .buffered, defer: false)
    window.title = "Sweep Test"
    window.isReleasedWhenClosed = false
    window.isRestorable = false
    window.animationBehavior = .none
    window.autorecalculatesKeyViewLoop = true
    let screen = NSScreen.screens.first?.visibleFrame ?? .zero
    window.setFrame(NSRect(x: screen.minX + Self.margin, y: screen.maxY - Self.margin - Self.size.height, width: Self.size.width, height: Self.size.height), display: false)

    let stage = Stage(id: id, window: window)
    web?.configuration.userContentController.removeAllScriptMessageHandlers()
    (self.stage, web, pageReady) = (stage, nil, nil)
    window.contentView = make(stage)
    NSApp.mainMenu = mainMenu(stage.tool, stage.file)

    // The new window takes the old one's place between the windows of other programs.
    if let old, old.isVisible { window.order(.below, relativeTo: old.windowNumber) } else { window.orderFront(nil) }
    if let old {
      old.sheets.forEach { old.endSheet($0) }
      old.contentView = nil
    }
    for other in NSApp.windows where other !== window && other.isVisible { other.close() }
    // As every program does for a window it opens, active or not. Behind without the ordering, which would put it over other programs.
    if NSApp.isActive { window.makeKeyAndOrderFront(nil) } else { window.makeKey() }
    stage.others.forEach { $0.order(.below, relativeTo: window.windowNumber) }
    stage.opens?()
    drawn(stage) { [self] in
      let ready = { [self] in
        stage.laidOut?()
        window.displayIfNeeded()
        CATransaction.flush()
        done(["ready": id, "kit": kit])
        stage.begin()
      }
      guard web != nil else { return ready() }
      if pageIsReady { return ready() }
      let limit = timer(Self.pageLimit) { [self] in pageReady = nil; fail("page: scene \(id) did not say ready") }
      pageReady = { limit.invalidate(); ready() }
    }
  }

  /// Calls back once the window stands still for some turns of the loop: SwiftUI draws in the turn after its first layout,
  /// and an alert that the scene starts with slides in.
  private func drawn(_ stage: Stage, _ then: @escaping () -> Void) {
    let alert = stage.id == "alert-button"
    var still = 0
    let start = ProcessInfo.processInfo.systemUptime
    func look() {
      for window in [stage.window] + stage.others {
        window.layoutIfNeeded()
        window.displayIfNeeded()
      }
      CATransaction.flush()
      still = stage.stands() && (!alert || stage.window.attachedSheet?.isVisible == true) ? still + 1 : 0
      if still > (alert ? 25 : 3) { return then() }
      // Said in time, or every scene after it would wait too.
      if !stage.stands(), ProcessInfo.processInfo.systemUptime - start > Self.standLimit { return fail("scene \(stage.id) does not stand") }
      timer(15) { look() }
    }
    look()
  }

  // MARK: the page

  private var pageIsReady = false
  private func open(_ page: URL, _ stage: Stage) -> NSView {
    let config = WKWebViewConfiguration()
    config.websiteDataStore = .nonPersistent()
    config.userContentController.add(self, name: "journal")
    let view = WKWebView(frame: .zero, configuration: config)
    (view.navigationDelegate, view.uiDelegate) = (self, self)
    pageIsReady = false
    // The page can only give the keyboard to a part of itself once the window gave it to the page, as after a click there.
    if Self.pageKeys.contains(stage.id) { stage.laidOut = { [unowned stage, unowned view] in stage.window.makeFirstResponder(view) } }
    web = view
    var parts = URLComponents(url: page, resolvingAgainstBaseURL: false)!
    parts.queryItems = [URLQueryItem(name: "scene", value: stage.id)]
    view.loadFileURL(parts.url!, allowingReadAccessTo: page.deletingLastPathComponent())
    return view
  }

  func userContentController(_ controller: WKUserContentController, didReceive message: WKScriptMessage) {
    guard message.webView === web, let body = message.body as? [String: Any] else { return }
    if body["ready"] as? Bool == true {
      pageIsReady = true
      pageReady?()
      pageReady = nil
    } else if let event = body["event"] as? String {
      stage?.say(event, body["value"].flatMap { $0 is NSNull ? nil : "\($0)" })
    }
  }

  /// The page gets the file from here, as from every browser: WebKit shows no panel of its own.
  func webView(_ view: WKWebView, runOpenPanelWith parameters: WKOpenPanelParameters, initiatedByFrame frame: WKFrameInfo, completionHandler: @escaping @MainActor @Sendable ([URL]?) -> Void) {
    let panel = openPanel()
    panel.begin { answer in completionHandler(answer == .OK ? panel.urls : nil) }
  }

  func webView(_ view: WKWebView, didFailProvisionalNavigation navigation: WKNavigation!, withError error: Error) {
    guard view === web, busy else { return }
    pageReady = nil
    web = nil
    fail("page: \(error.localizedDescription)")
  }

  // MARK: the front

  private func front() {
    if NSApp.isActive { return done(["front": true]) }
    before = NSWorkspace.shared.frontmostApplication
    wait(for: true)
    NSApp.activate(ignoringOtherApps: true)
  }

  private func back() {
    if !NSApp.isActive { return done(["front": false]) }
    guard let before, !before.isTerminated else { return fail("no program to give the front back to") }
    wait(for: false)
    NSApp.yieldActivation(to: before)
    before.activate(from: .current)
  }

  private func wait(for want: Bool) {
    busy = true
    frontWait = (want, timer(Self.frontLimit) { [self] in frontWait = nil; fail("macOS did not \(want ? "give" : "take") the front") })
  }
  private func fronted(_ now: Bool) {
    guard let wait = frontWait, wait.want == now else { return }
    wait.limit.invalidate()
    frontWait = nil
    done(["front": now])
  }
  func applicationDidBecomeActive(_ note: Notification) {
    if let stage { stage.say("active") }
    if let window = stage?.window, window.isVisible, NSApp.modalWindow == nil { window.makeKeyAndOrderFront(nil) }
    fronted(true)
  }
  func applicationDidResignActive(_ note: Notification) { fronted(false) }

  // MARK: the menu bar

  private func mainMenu(_ tool: (key: String, act: () -> Void)?, _ file: [NSMenuItem] = []) -> NSMenu {
    let bar = NSMenu()
    func add(_ title: String, _ items: [NSMenuItem]) {
      let menu = NSMenu(title: title), item = NSMenuItem(title: title, action: nil, keyEquivalent: "")
      menu.items = items
      item.submenu = menu
      bar.addItem(item)
    }
    func item(_ title: String, _ action: String, _ key: String) -> NSMenuItem { NSMenuItem(title: title, action: Selector((action)), keyEquivalent: key) }
    add("Sweep Test", [item("About Sweep Test", "orderFrontStandardAboutPanel:", ""), .separator(), item("Quit Sweep Test", "terminate:", "q")])
    if !file.isEmpty { add("File", file) }
    add("Edit", [item("Undo", "undo:", "z"), item("Redo", "redo:", "Z"), .separator(), item("Cut", "cut:", "x"), item("Copy", "copy:", "c"), item("Paste", "paste:", "v"), item("Select All", "selectAll:", "a")])
    if let tool {
      let target = Act(tool.act), up = NSMenuItem(title: "Count up", action: #selector(Act.fire), keyEquivalent: tool.key)
      up.target = target
      up.representedObject = target // the item holds its target weakly
      up.keyEquivalentModifierMask = [.command, .shift]
      add("Tools", [up])
    }
    return bar
  }
}

/// Reads stdin on its own thread: the main one may be busy or inside a modal alert.
func readLines(_ sweep: Sweep) {
  Thread.detachNewThread {
    while let line = readLine() { onLoop { sweep.take(line) } }
    onLoop { exit(0) }
    Thread.sleep(forTimeInterval: 0.5)
    _exit(0) // the main thread is busy
  }
}

func argument(_ name: String) -> URL? {
  let all = CommandLine.arguments
  return all.firstIndex(of: name).flatMap { $0 + 1 < all.count ? URL(fileURLWithPath: all[$0 + 1]) : nil }
}

MainActor.assumeIsolated {
  let sweep = Sweep(page: argument("--page")), app = NSApplication.shared
  sweep.launched = argument("--check").map { list in { Check(sweep, list).start() } } ?? { readLines(sweep) }
  app.setActivationPolicy(.regular)
  app.delegate = sweep
  withExtendedLifetime(sweep) { app.run() }
}
