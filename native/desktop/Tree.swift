// Reading the screen through macOS Accessibility: single elements, windows, displays and password fields.
import AppKit

// MARK: one element

/// How often a program, or macOS itself, did not answer in time, counted for each thread: another one that reads something else changes nothing here.
enum Late {
  private static let key = "claude-manager.late"
  static var count: Int { Thread.current.threadDictionary[key] as? Int ?? 0 }
  static func note(_ e: AXError) { if e == .cannotComplete { Thread.current.threadDictionary[key] = count + 1 } }
  /// In a reading of many attributes, the error of one stands where its value would be.
  static func note(_ v: AnyObject) {
    var e = AXError.success
    if CFGetTypeID(v) == AXValueGetTypeID(), AXValueGetValue(v as! AXValue, .axError, &e) { note(e) }
  }
}

#if CM_TRIAL
/// A made-up screen, for the trial of the places of macOS: every question about an element, a point, a window or a display goes to it.
struct MadeUpScreen {
  var value: (AXUIElement, _ attribute: String) -> AnyObject?, pid: (AXUIElement) -> pid_t, hit: (CGPoint) -> AXUIElement?
  var windows: () -> [Win], displays: [Display]
  var bundleId: (pid_t) -> String? = { _ in nil }, actions: (AXUIElement) -> [String] = { _ in [] }
}
var madeUp: MadeUpScreen?
/// The picture a look at it has, for steps that name a pixel.
var picturedAs: Shot?
#endif

func axValue(_ el: AXUIElement, _ name: String) -> AnyObject? {
  #if CM_TRIAL
  if let madeUp { return madeUp.value(el, name) }
  #endif
  var v: CFTypeRef?
  let e = AXUIElementCopyAttributeValue(el, name as CFString, &v)
  Late.note(e)
  return e == .success ? v : nil
}
/// Several in one call to the program; an error stands in the place of a value.
private func axValues(_ el: AXUIElement, _ names: [String]) -> [AnyObject]? {
  #if CM_TRIAL
  if let madeUp { return names.map { madeUp.value(el, $0) ?? kCFNull } }
  #endif
  var out: CFArray?
  let e = AXUIElementCopyMultipleAttributeValues(el, names as CFArray, [], &out)
  Late.note(e)
  guard e == .success, let v = out as? [AnyObject], v.count == names.count else { return nil }
  return v
}
let noAnswer = Refused(.helper, "The program did not answer in time.")
/// What a comparison found, when all of it was answered: what did not answer may have been the right one.
func answered<T>(_ compare: () throws -> T) throws -> T {
  let late = Late.count, out = try compare()
  guard Late.count == late else { throw noAnswer }
  return out
}
func axElement(_ v: AnyObject?) -> AXUIElement? { v.flatMap { CFGetTypeID($0) == AXUIElementGetTypeID() ? ($0 as! AXUIElement) : nil } }
func axPid(_ el: AXUIElement) -> pid_t {
  #if CM_TRIAL
  if let madeUp { return madeUp.pid(el) }
  #endif
  var p: pid_t = 0
  return AXUIElementGetPid(el, &p) == .success ? p : 0
}
func axElements(_ v: AnyObject?) -> [AXUIElement] { (v as? [AnyObject])?.compactMap { axElement($0) } ?? [] }
private func axBox(_ position: AnyObject?, _ size: AnyObject?) -> CGRect? {
  var p = CGPoint.zero, s = CGSize.zero
  guard let position, let size, CFGetTypeID(position) == AXValueGetTypeID(), CFGetTypeID(size) == AXValueGetTypeID(),
        AXValueGetValue(position as! AXValue, .cgPoint, &p), AXValueGetValue(size as! AXValue, .cgSize, &s) else { return nil }
  return CGRect(origin: p, size: s)
}
func axFrame(_ el: AXUIElement) -> CGRect? { axBox(axValue(el, kAXPositionAttribute), axValue(el, kAXSizeAttribute)) }

private let windowButtons = [kAXCloseButtonSubrole: "Close", kAXMinimizeButtonSubrole: "Minimise", kAXZoomButtonSubrole: "Zoom", "AXFullScreenButton": "Zoom"]
private let trashNames: Set<String> = ["trash", "bin", "tong sampah", "sampah"]

/// What we read of an element, in one call to its app. A password field's value is never asked for.
struct Element {
  let el: AXUIElement, role: String, subrole: String
  var title: String
  let about: String, help: String, hint: String, frame: CGRect?
  var kids: [AXUIElement]
  let trash: Bool, enabled: Bool
  /// What this text says it is the title of.
  var serves: [AXUIElement] = []
  /// The name of a file, drawn as a text field that nobody types in: a row, titled after the file. Finder's columns and the Open and Save windows have them.
  var isFile = false
  var hasKeys = false

  init?(_ el: AXUIElement) {
    let names = [kAXRoleAttribute, kAXSubroleAttribute, kAXTitleAttribute, kAXDescriptionAttribute, kAXHelpAttribute, kAXPlaceholderValueAttribute,
                 kAXPositionAttribute, kAXSizeAttribute, kAXChildrenAttribute, kAXURLAttribute, kAXEnabledAttribute, kAXServesAsTitleForUIElementsAttribute,
                 kAXFocusedAttribute, "AXFilename"]
    guard let v = axValues(el, names) else { return nil }
    v.prefix(9).forEach(Late.note) // up to the children: what tells which element it is and what lies in it
    guard var role = v[0] as? String else { return nil }
    func text(_ i: Int) -> String { clean(v[i] as? String ?? "") }
    subrole = text(1); title = text(2); about = text(3); help = text(4); hint = text(5)
    hasKeys = boolean(v[12]) == true
    let file = text(13)
    if role == kAXTextFieldRole, subrole != kAXSecureTextFieldSubrole, !hasKeys, !file.isEmpty || (v[9] as? URL)?.isFileURL == true {
      isFile = true; role = kAXRowRole
      let shown = file.isEmpty ? clean(axValue(el, kAXValueAttribute) as? String ?? "") : file
      if !shown.isEmpty { title = shown }
    }
    self.el = el; self.role = role
    frame = axBox(v[6], v[7]); kids = axElements(v[8]); serves = axElements(v[11])
    let path = (v[9] as? URL)?.path ?? ""
    trash = subrole == "AXTrashDockItem" || path.hasSuffix("/.Trash") || path.hasSuffix("/.Trashes") || trashNames.contains((title.isEmpty ? about : title).lowercased())
    // Only what can be pressed or filled counts as off: programs say it of plain texts and groups too, and it means nothing there.
    enabled = boolean(v[10]) != false || !isControl(role)
  }
  var secure: Bool { subrole == (kAXSecureTextFieldSubrole as String) }
  var isText: Bool { role == kAXStaticTextRole || isFile }
  /// A field with the keyboard that hangs on its program instead of a window, as the box in which Finder renames a file.
  func isLoose(_ calls: ListingCalls = .macOS) -> Bool {
    hasKeys && !secure && fieldRoles.contains(role) && axElement(calls.value(el, kAXParentAttribute)).map { CFEqual($0, AXUIElementCreateApplication(axPid(el))) } == true
  }
  /// A checkbox, switch or radio button: true, false, or NSNull when mixed. Nil for anything else.
  var on: Any? {
    guard [kAXCheckBoxRole, "AXSwitch", kAXRadioButtonRole].contains(role), let v = axValue(el, kAXValueAttribute) as? NSNumber else { return nil }
    return [0: false, 1: true][v.intValue] ?? NSNull()
  }
  /// The text of a label; nothing for any other element.
  var label: String { label(by: .macOS) }
  private func label(by calls: ListingCalls) -> String { isText ? clean(calls.value(el, kAXValueAttribute) as? String ?? "") : "" }
  /// Its title, else its description or the text of a label.
  func says(_ calls: ListingCalls) -> String { [title, about].first { !$0.isEmpty } ?? label(by: calls) } // the first two without asking the program once more

  /// The name a person would use: its title, else its description, label, hint, or the text drawn on it.
  func name() -> String { called().name }
  /// The same, and what else it answers to.
  func called(_ calls: ListingCalls = .macOS) -> Called {
    for s in [says(calls), windowButtons[subrole] ?? ""] where !s.isEmpty { return Called(name: s) }
    if let t = axElement(calls.value(el, kAXTitleUIElementAttribute)).flatMap(calls.read) { let s = t.isText ? t.label(by: calls) : t.title; if !s.isEmpty { return Called(name: s) } }
    if !hint.isEmpty { return Called(name: hint, isHint: true) }
    if isLoose(calls) { return Called(name: "Name") }
    if role == "AXCell" || role == kAXRowRole {
      let names = rowNames(rowTexts(calls)).map { clean($0) }
      return Called(name: names.first ?? "", also: Array(names.dropFirst()))
    }
    guard pressable.contains(role) else { return Called() }
    var words: [String] = []
    walk([el], limit: 20, ms: 100, listing: Listing(.named([]), calls)) { if $0.isText { words.append($0.label(by: calls)) } else if $0.el != el { words.append($0.title.isEmpty ? $0.about : $0.title) }; return words.count < 6 }
    return Called(name: clean(words.filter { !$0.isEmpty }.joined(separator: " ")))
  }
  private func rowTexts(_ calls: ListingCalls) -> [RowWords] {
    let end = nowNs() + 100_000_000
    return rowWords(el, while: { $0.count < rowWordsMax && nowNs() < end }) { part in
      guard let e = CFEqual(part, el) ? self : calls.read(part) else { return ("", .holds([])) }
      if e.isText || (e.role == kAXTextFieldRole && !e.secure) {
        let s = clean(calls.value(part, kAXValueAttribute) as? String ?? "")
        if !s.isEmpty { return (e.role, .says(s, attribute: kAXValueAttribute)) }
      }
      let s = e.title.isEmpty ? e.about : e.title
      return (e.role, s.isEmpty ? .holds(e.kids) : .says(s, attribute: kAXTitleAttribute))
    }
  }
}

/// One line without control characters or the marks that turn text around.
func clean(_ s: String, max: Int = 200) -> String {
  let turned: Set<UInt32> = [0x200E, 0x200F, 0x061C, 0x202A, 0x202B, 0x202C, 0x202D, 0x202E, 0x2066, 0x2067, 0x2068, 0x2069, 0x2028, 0x2029]
  let plain = String(String.UnicodeScalarView(s.unicodeScalars.prefix(4000).map { $0.value < 0x20 || (0x7F...0x9F).contains($0.value) || turned.contains($0.value) ? " " : $0 }))
  return String(plain.trimmingCharacters(in: .whitespaces).prefix(max))
}

let fieldRoles: Set<String> = [kAXTextFieldRole, kAXTextAreaRole, kAXComboBoxRole]
let pressable: Set<String> = [kAXButtonRole, "AXLink", kAXCheckBoxRole, kAXRadioButtonRole, kAXPopUpButtonRole, kAXMenuButtonRole, kAXMenuItemRole, kAXMenuBarItemRole,
                              kAXDisclosureTriangleRole, kAXComboBoxRole, kAXIncrementorRole, kAXSliderRole, "AXSwitch", "AXTab", kAXColorWellRole, dockItemRole]

/// Visits elements level by level; `visit` returns false to end. True when nothing was left out. `listing` says what to read in long lists and pages.
/// `inScrolls`: also leaves out what is scrolled away in a scroll area. Not for password fields: one blackened too many does no harm.
@discardableResult
func walk(_ roots: [AXUIElement], limit: Int, ms: UInt64, within: CGRect? = nil, listing: Listing? = nil, inScrolls: Bool = false, past: (Element) -> Bool = { _ in false }, _ visit: (Element) -> Bool) -> Bool {
  var queue = roots.map { (el: $0, clip: within) }, at = 0
  let end = nowNs() + ms * 1_000_000
  while at < queue.count {
    if at >= limit || nowNs() > end { return false }
    var (next, clip) = queue[at]; at += 1
    guard let e = listing == nil ? Element(next) : listing!.calls.read(next) else { continue }
    // Rows that are scrolled away are not on the screen; menus hang out of their window.
    let away = clip.flatMap { area in e.frame.map { $0.width > 0 && $0.height > 0 && !$0.intersects(area) && e.role != kAXMenuRole } } == true
    if away && listing?.holds(next) != true || past(e) { continue }
    if !away && !visit(e) { return false }
    if e.role == kAXMenuRole { clip = within } else if inScrolls, e.role == kAXScrollAreaRole, let f = e.frame, f.width > 0, f.height > 0 { clip = clip?.intersection(f) }
    queue += (listing?.kids(e, within: clip ?? .infinite) ?? e.kids).map { ($0, clip) }
  }
  return listing?.cut != true
}

/// The element and what it lies in, innermost first.
func ancestors(_ el: AXUIElement, max: Int = 40, while go: () -> Bool = { true }) -> [AXUIElement] {
  var out = [el]
  while out.count < max, go(), let p = axElement(axValue(out.last!, kAXParentAttribute)) { out.append(p) }
  return out
}

/// The same with the role of each, as far as the program: a web page can be very deep.
func rolesUp(_ el: AXUIElement) -> [(el: AXUIElement, role: String)] { ancestors(el, max: 200).map { ($0, axValue($0, kAXRoleAttribute) as? String ?? "") } }

// MARK: windows and displays

struct Win {
  let id: CGWindowID, pid: pid_t, layer: Int, frame: CGRect, title: String, owner: String
  init?(_ d: Json) {
    guard let id = d[kCGWindowNumber as String] as? NSNumber, let pid = d[kCGWindowOwnerPID as String] as? NSNumber,
          let box = d[kCGWindowBounds as String] as? NSDictionary, let frame = CGRect(dictionaryRepresentation: box),
          (d[kCGWindowAlpha as String] as? NSNumber)?.doubleValue ?? 1 > 0 else { return nil }
    self.id = id.uint32Value; self.pid = pid.int32Value; self.frame = frame
    layer = (d[kCGWindowLayer as String] as? NSNumber)?.intValue ?? 0
    title = d[kCGWindowName as String] as? String ?? ""; owner = d[kCGWindowOwnerName as String] as? String ?? ""
  }
}
/// Visible windows, front to back.
func windows() -> [Win] { listed(.optionOnScreenOnly) }
/// Also those that are not drawn, and those a program closed but keeps.
func allWindows() -> [Win] { listed(.optionAll) }
private func listed(_ which: CGWindowListOption) -> [Win] {
  #if CM_TRIAL
  if let madeUp { return madeUp.windows() }
  #endif
  return (CGWindowListCopyWindowInfo([which, .excludeDesktopElements], kCGNullWindowID) as? [Json] ?? []).compactMap(Win.init)
}

/// Also what belongs to it, as `isOf` in src/desktop/desktop.programs.ts: com.jetbrains.pycharm.
private func isOf(_ id: String, _ known: [String]) -> Bool { known.contains { id == $0 || id.hasPrefix($0 + ".") } }

/// NEVER_IDS and NEVER_APPS of the same file: macOS's permission windows, our own card and password managers. A test compares the lists.
private let neverIds = [
  "com.makuro.claude-manager.desktop", "com.apple.usernotificationcenter", "com.apple.accessibility.universalaccessauthwarn", "com.apple.securityagent", "com.apple.coreservices.uiagent",
  "com.apple.corelocationagent", "com.apple.localauthentication",
  "com.1password", "com.agilebits", "com.bitwarden", "com.apple.passwords", "com.apple.keychainaccess", "org.keepassxc", "com.lastpass", "com.dashlane", "me.proton.pass", "in.sinew",
  "com.nordpass", "com.nordsec.nordpass", "com.markmcguill", "com.hicknhacksoftware.macpass",
]
private let neverNames: Set<String> = [
  "usernotificationcenter", "universalaccessauthwarn", "securityagent", "coreservicesuiagent",
  "1password", "1password 7", "1password 8", "bitwarden", "passwords", "keychain access", "keepassxc", "lastpass", "dashlane", "proton pass", "enpass", "nordpass", "strongbox", "macpass",
]
/// The terminals and editors of PROTECTED_IDS. Their windows are titled after files and folders, so a title there says nothing about our page. The dashboard asks the owner for each action in them.
private let titleMeansNothing = [
  "com.apple.terminal", "com.googlecode.iterm2", "dev.warp.warp-stable", "net.kovidgoyal.kitty", "com.mitchellh.ghostty",
  "org.alacritty", "io.alacritty", "com.github.wez.wezterm", "co.zeit.hyper", "org.tabby",
  "com.microsoft.vscode", "com.microsoft.vscodeinsiders", "com.vscodium", "com.todesktop.230313mzl4w4u92", "com.exafunction.windsurf", "dev.zed.zed", "dev.zed.zed-preview", "com.sublimetext", "com.apple.dt.xcode", "com.jetbrains", "com.google.android.studio",
]

/// Rule 1: our own windows, macOS's permission windows, password managers and the page "Mouse & keyboard" (Indonesian "Mouse dan keyboard"). No agent may touch them, in no picture are they shown.
/// A title never tells a program: a document may be called "1Password notes".
func isNever(pid: pid_t, owner: String, title: String) -> Bool {
  if pid == getpid() || isNeverProgram([owner], id: "") { return true }
  let app = NSRunningApplication(processIdentifier: pid)
  var id = app?.bundleIdentifier?.lowercased() ?? ""
  #if CM_TRIAL
  if let made = madeUp?.bundleId(pid) { id = made.lowercased() }
  #endif
  // The shown name can be translated; the program file's name cannot.
  if isNeverProgram([app?.executableURL?.lastPathComponent ?? ""], id: id) { return true }
  let t = title.lowercased()
  return ["mouse", "keyboard", "claude-manager"].allSatisfy(t.contains) && !isOf(id, titleMeansNothing)
}
/// The same for one that need not run: by the names it and its program file have, and its id.
func isNeverProgram(_ names: [String], id: String) -> Bool {
  names.contains { neverNames.contains(tidy($0).lowercased()) } || isOf(id.lowercased(), neverIds) || id.lowercased() == Bundle.main.bundleIdentifier?.lowercased()
}
/// The title macOS draws and the one the program tells can differ: either is enough.
func isNever(pid: pid_t, owner: String, titles: [String]) -> Bool { titles.contains { isNever(pid: pid, owner: owner, title: $0) } }

struct Display: Equatable {
  let id: CGDirectDisplayID, frame: CGRect, pxW: Int, pxH: Int
  var json: Json { rect(frame).merging(["id": Int(id), "pxW": pxW, "pxH": pxH]) { $1 } }
  static func all() -> [Display] {
    #if CM_TRIAL
    if let madeUp { return madeUp.displays }
    #endif
    var ids = [CGDirectDisplayID](repeating: 0, count: 16), n: UInt32 = 0
    guard CGGetActiveDisplayList(16, &ids, &n) == .success else { return [] }
    return ids.prefix(Int(n)).map { id in
      let f = CGDisplayBounds(id), mode = CGDisplayCopyDisplayMode(id)
      return Display(id: id, frame: f, pxW: mode?.pixelWidth ?? Int(f.width), pxH: mode?.pixelHeight ?? Int(f.height))
    }
  }
  /// The display that shows most of this frame.
  static func of(_ f: CGRect, in all: [Display]) -> Display? {
    func area(_ d: Display) -> CGFloat { let r = d.frame.intersection(f); return r.isNull ? 0 : r.width * r.height }
    return all.max { area($0) < area($1) }
  }
}
func rect(_ r: CGRect) -> Json { ["x": r.minX, "y": r.minY, "w": r.width, "h": r.height] }
func near(_ a: CGRect, _ b: CGRect) -> Bool { [a.minX - b.minX, a.minY - b.minY, a.width - b.width, a.height - b.height].allSatisfy { abs($0) <= 1 } }

let neverTouch = Refused(.never, "Agents may not touch this window.")

/// AppKit keeps its last answer until the main run loop goes round once more, and asking does not wake that loop: ours sleeps most of the
/// time, so an answer could be minutes old. We let it go round first; an observer with the last place in the row sees when that is done.
/// Never on the main thread. False when it did not go round in time: an old answer is worse than none.
private func mainLoopWentRound(within seconds: Double = 0.5) -> Bool {
  let main = CFRunLoopGetMain(), round = DispatchSemaphore(value: 0)
  let last = CFRunLoopObserverCreateWithHandler(nil, CFRunLoopActivity.beforeTimers.rawValue, false, .max) { _, _ in round.signal() }
  CFRunLoopAddObserver(main, last, .commonModes)
  CFRunLoopWakeUp(main)
  guard round.wait(timeout: .now() + seconds) == .success else { CFRunLoopObserverInvalidate(last); Late.note(.cannotComplete); return false }
  return true
}
/// The program in front now; nil when macOS names none, or not in time. The only place that asks for it.
func frontApp(within seconds: Double = 0.5) -> NSRunningApplication? { mainLoopWentRound(within: seconds) ? NSWorkspace.shared.frontmostApplication : nil }
/// The programs that run now; none when macOS did not say it in time.
func runningApps() -> [NSRunningApplication] { mainLoopWentRound() ? NSWorkspace.shared.runningApplications : [] }

/// The window that gets the keyboard now, or the pinned one wherever it lies. `on`: the place that was asked for, which it must still be.
struct Front {
  /// Of the program in front, also while a panel of another one has the keys.
  let pid: pid_t, app: String, bundleId: String, root: AXUIElement
  let window: AXUIElement, title: String, id: CGWindowID, frame: CGRect
  /// The program of that panel, as Spotlight.
  let owner: Running?
  /// The program that the window belongs to.
  var host: pid_t { owner?.pid ?? pid }
  /// The program to ask who has the keys; nil: macOS itself knows it.
  let keysOf: pid_t?
  /// It stands for a place of macOS, whichever program is in front. `window` is all of that program then, and `frame` all displays.
  let zone: Zone?

  init(_ pin: Pin? = nil, _ on: On? = nil, _ calls: PlaceCalls = world.places) throws {
    zone = on?.zone
    if let on, let zone {
      guard pin == nil else { throw frontOnly }
      let a = try zone.program(on, calls)
      (pid, app, bundleId, title, id, owner, keysOf) = (a.pid, a.app, a.bundleId, "", on.windowId, nil, nil)
      root = AXUIElementCreateApplication(a.pid); window = root
      frame = calls.displays().map(\.frame).reduce(.null) { $0.union($1) }
      return
    }
    guard let a = pin.map({ calls.program($0.pid) }) ?? calls.front() else { throw Refused(.changed, pin == nil ? "No app is in front." : "The program is not running any more.") }
    pid = a.pid; app = a.app; bundleId = a.bundleId
    let program = AXUIElementCreateApplication(pid)
    root = program
    guard !calls.never(pid, app, [""]) else { throw neverTouch }
    var titles: [String] = []
    if let pin {
      let gone = Refused(.changed, "The window is not on the screen any more.")
      guard let drawn = calls.drawn().first(where: { $0.id == pin.windowId && $0.pid == pin.pid }) else { throw isPutAway(pin, all: calls.all(), hasDesktop: calls.keeps) ? putAway(app) : gone }
      guard let (w, f) = try answered({ Self.find(drawn, program, calls) }) else { throw gone }
      window = w; frame = f; id = pin.windowId; titles = [drawn.title]; owner = nil
    } else {
      let own = (axElement(calls.value(root, kAXFocusedWindowAttribute)) ?? axElement(calls.value(root, kAXMainWindowAttribute))).flatMap { w in calls.frame(w).map { (w, $0) } }
      let drawn = calls.drawn(), owned = own.flatMap { own in drawn.first { $0.pid == a.pid && near($0.frame, own.1) } }
      if let own { titles = [calls.value(own.0, kAXTitleAttribute) as? String ?? ""] }
      if let panel = try panel(over: owned?.id, of: pid, drawn, calls) {
        window = panel.el; frame = panel.win.frame; id = panel.win.id; owner = panel.app
      } else {
        guard let own else { throw Refused(.changed, "The app in front has no open window.") }
        window = own.0; frame = own.1; id = owned?.id ?? kCGNullWindowID; owner = nil
      }
    }
    keysOf = pin?.pid ?? owner?.pid
    title = clean(calls.value(window, kAXTitleAttribute) as? String ?? "")
    titles.append(calls.value(window, kAXTitleAttribute) as? String ?? "")
    guard !calls.never(pid, app, titles) else { throw neverTouch }
    guard id != kCGNullWindowID else { throw Refused(.changed, "The window in front is not on the screen.") }
    if let on { guard on.pid == pid, on.windowId == id else { throw changed } }
  }

  /// The pinned window as Accessibility has it. Two can lie on the same place: then the title tells, and else nothing does.
  private static func find(_ drawn: Win, _ root: AXUIElement, _ calls: PlaceCalls) -> (AXUIElement, CGRect)? {
    let there = axElements(calls.value(root, kAXWindowsAttribute)).compactMap { w in calls.frame(w).map { (w, $0) } }.filter { near($0.1, drawn.frame) }
    return there.count < 2 ? there.first : only(there) { calls.value($0.0, kAXTitleAttribute) as? String == drawn.title }
  }
}

/// The only one that fits; nil when none or several do.
func only<T>(_ all: [T], where fits: (T) -> Bool) -> T? { let hits = all.filter(fits); return hits.count == 1 ? hits[0] : nil }

// MARK: the keyboard

/// The element that gets the keyboard, whichever program it belongs to; with `pid` the one of that program, also behind others.
func focused(_ pid: pid_t? = nil) -> AXUIElement? { axElement(axValue(pid.map(AXUIElementCreateApplication) ?? AXUIElementCreateSystemWide(), kAXFocusedUIElementAttribute)) }

extension Front {
  /// The field with the keyboard that is drawn in this window but in no window's tree. Only the window that has the keyboard can have one.
  func looseField() -> AXUIElement? {
    guard let el = focused(host), let e = Element(el), let f = e.frame, f.width > 1, f.height > 1, frame.contains(CGPoint(x: f.midX, y: f.midY)), e.isLoose(),
          axElement(axValue(AXUIElementCreateApplication(host), kAXFocusedWindowAttribute)).map({ CFEqual($0, window) }) == true else { return nil }
    return el
  }
}

/// Who gets the keys of a program, for one window. `page`: something in its web page; WebKit does not name it. `nobody`: the program says that there
/// is none, or it is in another window. `unknown`: it did not say.
enum Keys { case element(AXUIElement), page, nobody, unknown }

/// `go`: asked between the reads; once it says no, nothing more is read.
func whoGetsKeys(of pid: pid_t, in window: AXUIElement, while go: () -> Bool = { true }) -> Keys {
  let app = AXUIElementCreateApplication(pid)
  func ask(_ attribute: String) -> (AXError, AXUIElement?) {
    guard go() else { return (.cannotComplete, nil) }
    #if CM_TRIAL
    if let madeUp { let v = axElement(madeUp.value(app, attribute)); return (v == nil ? .noValue : .success, v) }
    #endif
    var v: CFTypeRef?
    let e = AXUIElementCopyAttributeValue(app, attribute as CFString, &v)
    Late.note(e)
    return (e, axElement(v))
  }
  return whoGetsKeys(in: window, of: app, named: { ask(kAXFocusedUIElementAttribute) }, active: { ask(kAXFocusedWindowAttribute) }, around: { ancestors($0, max: 200, while: go) })
}
/// `named`: what the program says has the keyboard. Asked twice: what lies between can be slow, and the keyboard may have moved on meanwhile.
/// `around` goes up to the program itself; one that breaks off before says nothing.
func whoGetsKeys(in window: AXUIElement, of app: AXUIElement, named: () -> (AXError, AXUIElement?), active: () -> (AXError, AXUIElement?), around: (AXUIElement) -> [AXUIElement]) -> Keys {
  let (e, el) = named()
  if e == .noValue {
    let (told, front) = active()
    guard let front else { return told == .noValue ? .nobody : .unknown }
    guard CFEqual(front, window) else { return .nobody }
    return named().0 == .noValue ? .page : .unknown
  }
  guard let el else { return .unknown }
  let up = around(el)
  guard up.contains(where: { CFEqual($0, window) }) else { return up.last.map { CFEqual($0, app) } == true ? .nobody : .unknown }
  return named().1.map { CFEqual($0, el) } == true ? .element(el) : .unknown
}

/// The element that was judged to get the keys. `inPage`: the program did not name it.
struct Keyed {
  let el: AXUIElement, inPage: Bool
  /// `entered`: the field our engine went into last. `says`: whether an element itself says that it has the keyboard; alone that proves nothing.
  init?(_ keys: Keys, entered: AXUIElement?, says: (AXUIElement) -> Bool, search: () -> AXUIElement?) {
    switch keys {
    case let .element(el): self.el = el; inPage = false
    case .page:
      guard let el = entered.flatMap({ says($0) ? $0 : nil }) ?? search() else { return nil }
      self.el = el; inPage = true
    case .nobody, .unknown: return nil
    }
  }
  /// Without a search.
  func stands(_ now: Keys, says: (AXUIElement) -> Bool) -> Bool {
    switch now {
    case let .element(e): return !inPage && CFEqual(e, el)
    case .page: return inPage && says(el)
    case .nobody, .unknown: return false
    }
  }
}
func saysFocused(_ el: AXUIElement) -> Bool { boolean(axValue(el, kAXFocusedAttribute)) == true }

/// Who gets a key that is pressed again: any part of the same window. Nil: nobody in it has the keyboard. One that cannot be named may be a
/// password field, so there it ends, unless it could not be named for the first press either.
func keyAgain(_ keys: Keys, was: Keyed?, isIn: (AXUIElement) -> Bool, isKeyWindow: () -> Bool, says: (AXUIElement) -> Bool, inPage: () -> AXUIElement?) throws -> AXUIElement? {
  switch keys {
  case let .element(el): if isIn(el) { return el }
  case .page:
    if let was, was.stands(keys, says: says) { return was.el }
    if let el = inPage() { return el }
    if was == nil { return nil }
  case .nobody: if isKeyWindow() { return nil }
  case .unknown: break
  }
  throw Refused(.changed, "The keyboard went elsewhere, so the key was not pressed again.")
}

typealias PagePart = (role: String, focused: Bool, kids: [AXUIElement])
/// The innermost element of the window's web page that says it has the keyboard. Nil when there is none, when two are not one inside the other,
/// when something did not answer, and when the time was over before all in it was seen.
func focusedInPage(_ window: AXUIElement, limit: Int = 4000, ms: UInt64 = 400, read: (AXUIElement) -> PagePart? = pagePart) -> AXUIElement? {
  let end = nowNs() + ms * 1_000_000, late = Late.count
  var left = [(el: window, inPage: false, inHit: false)], hit: AXUIElement?, seen = 0
  while let next = left.popLast() { // what lies in an element comes before what follows it
    guard seen < limit, nowNs() < end else { return next.inHit ? nil : hit }
    seen += 1
    let part = read(next.el)
    guard Late.count == late else { return nil }
    guard let part else { continue }
    let inPage = next.inPage || part.role == "AXWebArea", hits = inPage && part.focused
    if hits {
      guard hit == nil || next.inHit else { return nil }
      hit = next.el
      for i in left.indices { left[i].inHit = false }
    }
    left += part.kids.reversed().map { ($0, inPage, hits || next.inHit) }
  }
  return hit
}
func pagePart(_ el: AXUIElement) -> PagePart? {
  var out: CFArray?
  let e = AXUIElementCopyMultipleAttributeValues(el, [kAXRoleAttribute, kAXFocusedAttribute, kAXChildrenAttribute] as CFArray, [], &out)
  Late.note(e)
  guard e == .success, let v = out as? [AnyObject], v.count == 3 else { return nil }
  v.forEach(Late.note)
  return (v[0] as? String ?? "", boolean(v[1]) == true, axElements(v[2]))
}

// MARK: password fields

/// The password fields on the screen. The search is slow, so for the same programs and no larger an area it runs at most once a second;
/// where the fields are is read anew each time.
final class SecureFields {
  private let calls: ListingCalls, focus: (pid_t?) -> Element?
  private var fields: [AXUIElement] = [], at: UInt64 = 0, of: [pid_t] = [], over = CGRect.null, unread = false
  init(calls: ListingCalls = .macOS, focus: @escaping (pid_t?) -> Element? = { focused($0).flatMap(Element.init) }) { self.calls = calls; self.focus = focus }
  func isDue(_ pids: [pid_t], within: CGRect) -> Bool { at == 0 || pids != of || !over.contains(within) || nowNs() - at > 1_000_000_000 }
  func search(_ pids: [pid_t], within: CGRect) {
    guard isDue(pids, within: within) else { return }
    var found: [AXUIElement] = [], cut = false
    let end = nowNs() + 900_000_000
    for pid in pids where nowNs() < end {
      let roots = axElements(calls.value(AXUIElementCreateApplication(pid), kAXWindowsAttribute))
      let whole = walk(roots, limit: 2500, ms: (end - min(end, nowNs())) / 1_000_000, within: within, listing: Listing(.fields, calls)) { if $0.secure { found.append($0.el) }; return true }
      if !whole && pid == pids[0] { cut = true } // the others lie behind the first one
    }
    fields = found; of = pids; over = within; at = nowNs(); unread = cut
  }
  /// Where they are now. Nil: a password is being typed somewhere we cannot find, so the whole picture must be black.
  /// `pid`: the program looked at when it need not be in front.
  func frames(secureInput: Bool, of pid: pid_t? = nil) -> [CGRect]? {
    let focus = focus(pid), out = fields.compactMap { calls.frame($0) }
    // It may be typed in the part that was not searched, so a focus that is no password field does not tell where.
    if unread && secureInput && focus?.secure != true { return nil }
    guard secureInput || focus?.secure == true else { return out }
    guard let f = focus?.frame, f.width > 0, f.height > 0 else { return nil }
    return out + [f]
  }
}
