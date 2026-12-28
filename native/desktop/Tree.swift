// Reading the screen through macOS Accessibility: single elements, windows, displays and password fields.
import AppKit

// MARK: one element

/// How often a program did not answer in time, counted for each thread: another one that reads something else changes nothing here.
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

func axValue(_ el: AXUIElement, _ name: String) -> AnyObject? {
  var v: CFTypeRef?
  let e = AXUIElementCopyAttributeValue(el, name as CFString, &v)
  Late.note(e)
  return e == .success ? v : nil
}
func axElement(_ v: AnyObject?) -> AXUIElement? { v.flatMap { CFGetTypeID($0) == AXUIElementGetTypeID() ? ($0 as! AXUIElement) : nil } }
func axPid(_ el: AXUIElement) -> pid_t { var p: pid_t = 0; return AXUIElementGetPid(el, &p) == .success ? p : 0 }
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
  let el: AXUIElement, role: String, subrole: String, title: String, about: String, help: String, hint: String, frame: CGRect?, kids: [AXUIElement], trash: Bool, enabled: Bool

  init?(_ el: AXUIElement) {
    let names = [kAXRoleAttribute, kAXSubroleAttribute, kAXTitleAttribute, kAXDescriptionAttribute, kAXHelpAttribute, kAXPlaceholderValueAttribute,
                 kAXPositionAttribute, kAXSizeAttribute, kAXChildrenAttribute, kAXURLAttribute, kAXEnabledAttribute]
    var out: CFArray?
    let e = AXUIElementCopyMultipleAttributeValues(el, names as CFArray, [], &out)
    Late.note(e)
    guard e == .success, let v = out as? [AnyObject], v.count == names.count else { return nil }
    v.prefix(9).forEach(Late.note) // up to the children: what tells which element it is and what lies in it
    guard let role = v[0] as? String else { return nil }
    func text(_ i: Int) -> String { clean(v[i] as? String ?? "") }
    self.el = el; self.role = role; subrole = text(1); title = text(2); about = text(3); help = text(4); hint = text(5)
    frame = axBox(v[6], v[7]); kids = axElements(v[8])
    let path = (v[9] as? URL)?.path ?? ""
    trash = subrole == "AXTrashDockItem" || path.hasSuffix("/.Trash") || path.hasSuffix("/.Trashes") || trashNames.contains((title.isEmpty ? about : title).lowercased())
    // Only what can be pressed or filled counts as off: programs say it of plain texts and groups too, and it means nothing there.
    enabled = boolean(v[10]) != false || !(pressable.contains(role) || fieldRoles.contains(role))
  }
  var secure: Bool { subrole == (kAXSecureTextFieldSubrole as String) }
  var isText: Bool { role == kAXStaticTextRole }
  /// A checkbox, switch or radio button: true, false, or NSNull when mixed. Nil for anything else.
  var on: Any? {
    guard [kAXCheckBoxRole, "AXSwitch", kAXRadioButtonRole].contains(role), let v = axValue(el, kAXValueAttribute) as? NSNumber else { return nil }
    return [0: false, 1: true][v.intValue] ?? NSNull()
  }
  /// The text of a label; nothing for any other element.
  var label: String { isText ? clean(axValue(el, kAXValueAttribute) as? String ?? "") : "" }

  /// The name a person would use: its title, else its description, label, hint, or the text drawn on it.
  func name() -> String {
    for s in [title, about] where !s.isEmpty { return s } // without asking the program once more
    for s in [label, windowButtons[subrole] ?? ""] where !s.isEmpty { return s }
    if let t = axElement(axValue(el, kAXTitleUIElementAttribute)).flatMap(Element.init) { let s = t.isText ? t.label : t.title; if !s.isEmpty { return s } }
    if !hint.isEmpty { return hint }
    guard pressable.contains(role) || role == "AXCell" || role == kAXRowRole else { return "" }
    var words: [String] = []
    walk([el], limit: 20, ms: 100) { if $0.isText { words.append($0.label) } else if $0.el != el { words.append($0.title.isEmpty ? $0.about : $0.title) }; return words.count < 6 }
    return clean(words.filter { !$0.isEmpty }.joined(separator: " "))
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
                              kAXDisclosureTriangleRole, kAXComboBoxRole, kAXIncrementorRole, kAXSliderRole, "AXSwitch", "AXTab", kAXColorWellRole]

/// Visits elements level by level; `visit` returns false to end. True when nothing was left out.
@discardableResult
func walk(_ roots: [AXUIElement], limit: Int, ms: UInt64, within: CGRect? = nil, _ visit: (Element) -> Bool) -> Bool {
  var queue = roots, at = 0
  let end = nowNs() + ms * 1_000_000
  while at < queue.count {
    if at >= limit || nowNs() > end { return false }
    let next = queue[at]; at += 1
    guard let e = Element(next) else { continue }
    // Rows that are scrolled away are not on the screen; menus hang out of their window.
    if let within, let f = e.frame, f.width > 0, f.height > 0, !f.intersects(within), e.role != kAXMenuRole { continue }
    if !visit(e) { return false }
    queue += e.kids
  }
  return true
}

/// The element and what it lies in, innermost first.
func ancestors(_ el: AXUIElement, max: Int = 40) -> [AXUIElement] {
  var out = [el]
  while out.count < max, let p = axElement(axValue(out.last!, kAXParentAttribute)) { out.append(p) }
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
func windows() -> [Win] { (CGWindowListCopyWindowInfo([.optionOnScreenOnly, .excludeDesktopElements], kCGNullWindowID) as? [Json] ?? []).compactMap(Win.init) }

private let neverPrograms: Set<String> = ["usernotificationcenter", "universalaccessauthwarn", "securityagent", "coreservicesuiagent"]
/// Their windows are titled after files and folders, so a title there says nothing about our page. The dashboard asks the owner for each action in them.
private let titleMeansNothing: Set<String> = ["com.apple.terminal", "com.googlecode.iterm2", "dev.warp.warp-stable", "net.kovidgoyal.kitty", "com.mitchellh.ghostty",
  "org.alacritty", "com.github.wez.wezterm", "com.microsoft.vscode", "com.todesktop.230313mzl4w4u92", "dev.zed.zed"]

/// Rule 1: our own windows, macOS's permission windows and the page "Mouse & keyboard" (Indonesian "Mouse dan keyboard"). No agent may touch them, in no picture are they shown.
func isNever(pid: pid_t, owner: String, title: String) -> Bool {
  if pid == getpid() || neverPrograms.contains(owner.lowercased()) { return true }
  let app = NSRunningApplication(processIdentifier: pid)
  // The shown name can be translated; the program file's name cannot.
  if let file = app?.executableURL?.lastPathComponent.lowercased(), neverPrograms.contains(file) { return true }
  let t = title.lowercased(), id = app?.bundleIdentifier?.lowercased() ?? ""
  if id == "com.makuro.claude-manager.desktop" { return true }
  return ["mouse", "keyboard", "claude-manager"].allSatisfy(t.contains) && !titleMeansNothing.contains(id)
}

struct Display: Equatable {
  let id: CGDirectDisplayID, frame: CGRect, pxW: Int, pxH: Int
  var json: Json { rect(frame).merging(["id": Int(id), "pxW": pxW, "pxH": pxH]) { $1 } }
  static func all() -> [Display] {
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

/// The program in front now; nil when macOS names none, or not in time. The only place that asks for it, and never on the main thread.
/// AppKit keeps its last answer until the main run loop goes round once more, and asking does not wake that loop: ours sleeps most of the
/// time, so an answer could be minutes old. We let it go round first; an observer with the last place in the row sees when that is done.
func frontApp() -> NSRunningApplication? {
  let main = CFRunLoopGetMain(), round = DispatchSemaphore(value: 0)
  let last = CFRunLoopObserverCreateWithHandler(nil, CFRunLoopActivity.beforeTimers.rawValue, false, .max) { _, _ in round.signal() }
  CFRunLoopAddObserver(main, last, .commonModes)
  CFRunLoopWakeUp(main)
  guard round.wait(timeout: .now() + 0.5) == .success else { CFRunLoopObserverInvalidate(last); return nil } // an old answer is worse than none
  return NSWorkspace.shared.frontmostApplication
}

/// The window that gets the keyboard now.
struct Front {
  let pid: pid_t, app: String, bundleId: String, root: AXUIElement, window: AXUIElement, title: String, id: CGWindowID, frame: CGRect

  init() throws {
    guard let a = frontApp() else { throw Refused(.changed, "No app is in front.") }
    pid = a.processIdentifier; app = a.localizedName ?? ""; bundleId = a.bundleIdentifier ?? ""
    root = AXUIElementCreateApplication(pid)
    guard !isNever(pid: pid, owner: app, title: "") else { throw Refused(.never, "Agents may not touch this window.") }
    guard let w = axElement(axValue(root, kAXFocusedWindowAttribute)) ?? axElement(axValue(root, kAXMainWindowAttribute)), let f = axFrame(w) else {
      throw Refused(.changed, "The app in front has no open window.")
    }
    window = w; frame = f; title = clean(axValue(w, kAXTitleAttribute) as? String ?? "")
    guard !isNever(pid: pid, owner: app, title: axValue(w, kAXTitleAttribute) as? String ?? "") else { throw Refused(.never, "Agents may not touch this window.") }
    let owner = pid
    guard let shown = windows().first(where: { $0.pid == owner && near($0.frame, f) }) else { throw Refused(.changed, "The window in front is not on the screen.") }
    id = shown.id
  }
}

// MARK: password fields

/// The element that gets the keyboard, whichever program it belongs to.
func focused() -> AXUIElement? { axElement(axValue(AXUIElementCreateSystemWide(), kAXFocusedUIElementAttribute)) }

/// The password fields on the screen. The search is slow, so for the same programs and no larger an area it runs at most once a second;
/// where the fields are is read anew each time.
final class SecureFields {
  private var fields: [AXUIElement] = [], at: UInt64 = 0, of: [pid_t] = [], over = CGRect.null
  func isDue(_ pids: [pid_t], within: CGRect) -> Bool { at == 0 || pids != of || !over.contains(within) || nowNs() - at > 1_000_000_000 }
  func search(_ pids: [pid_t], within: CGRect) {
    guard isDue(pids, within: within) else { return }
    var found: [AXUIElement] = []
    let end = nowNs() + 900_000_000
    for pid in pids where nowNs() < end {
      let roots = axValue(AXUIElementCreateApplication(pid), kAXWindowsAttribute) as? [AnyObject] ?? []
      walk(roots.compactMap { axElement($0) }, limit: 2500, ms: (end - min(end, nowNs())) / 1_000_000, within: within) { if $0.secure { found.append($0.el) }; return true }
    }
    fields = found; of = pids; over = within; at = nowNs()
  }
  /// Where they are now. Nil: a password is being typed somewhere we cannot find, so the whole picture must be black.
  func frames(secureInput: Bool) -> [CGRect]? {
    let focus = focused().flatMap(Element.init), out = fields.compactMap { axFrame($0) }
    guard secureInput || focus?.secure == true else { return out }
    guard let f = focus?.frame, f.width > 0, f.height > 0 else { return nil }
    return out + [f]
  }
}
