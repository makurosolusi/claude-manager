// Answers an Open or Save window with a file: its folder sheet, the name, and its default button once. The path is in no error and no log line,
// and nobody looks on the disk whether the file is there.
import AppKit

private let pathMax = 1_024 // FILE_PATH_MAX in src/desktop/desktop.gate.ts: Unicode code points

/// `badFile` in the same file, with its sentence. `~/` stays as it came: the panel knows it.
func filePath(_ v: Any?) throws -> String {
  let ends: Set<Unicode.GeneralCategory> = [.control, .lineSeparator, .paragraphSeparator]
  guard let path = v as? String, path.hasPrefix("/") || path.hasPrefix("~/"), path.unicodeScalars.count <= pathMax,
        path.drop(while: { $0 == "~" }).dropFirst().contains(where: { $0 != "/" && !$0.isWhitespace }), !path.unicodeScalars.contains(where: { ends.contains($0.properties.generalCategory) })
  else { throw bad("file takes a whole path, from / or ~/: file \"~/Pictures/a.png\"") }
  return path
}
/// "/a/b.txt" lies in "/a/" and is called "b.txt".
func folderAndName(_ path: String) -> (folder: String, name: String) {
  var whole = path[...]
  while whole.count > 1, whole.last == "/" { whole.removeLast() }
  let cut = whole.lastIndex(of: "/").map(whole.index(after:)) ?? whole.startIndex
  return (String(whole[..<cut]), String(whole[cut...]))
}

/// The window of macOS that asks for a file, by the identifiers macOS gives it: a sheet of a window, or the window itself.
struct FilePanel {
  enum Kind: String { case open, save }
  let kind: Kind, el: AXUIElement

  init?(in window: AXUIElement, _ calls: PlaceCalls) {
    for el in [window] + sheets(of: window, calls) {
      switch calls.value(el, kAXIdentifierAttribute) as? String {
      case "open-panel": kind = .open
      case "save-panel": kind = .save
      default: continue
      }
      self.el = el
      return
    }
    return nil
  }
  func button(_ calls: PlaceCalls) -> AXUIElement? { axElement(calls.value(el, kAXDefaultButtonAttribute)) }
  /// `Probe.panel`.
  func json(_ calls: PlaceCalls) -> Json { ["kind": kind.rawValue, "button": clean(button(calls).flatMap { calls.value($0, kAXTitleAttribute) } as? String ?? "")] }
}

private let sheetNs: UInt64 = 3_000_000_000, leavesNs: UInt64 = 2_000_000_000, closesNs: UInt64 = 3_000_000_000
private let readsNs: UInt64 = 300_000_000, typedNs: UInt64 = 1_000_000_000
/// The files of a folder come in after the sheet has gone, so the button must have stood as it is for this long.
private let standsNs: UInt64 = 300_000_000

final class PanelStep {
  /// Sends keys (`verb` is key or type) to the program in front. The last one looks right before each of them.
  typealias Send = (_ verb: String, _ what: String, _ still: @escaping () throws -> Void) throws -> Void
  private let panel: FilePanel, window: AXUIElement, id: CGWindowID, pid: pid_t, calls: PlaceCalls, send: Send, still: () throws -> Void, check: () throws -> Void
  /// Something went out to the program; the default button was among it.
  private(set) var began = false, pressed = false

  /// `still`: the quick look right before the default button. `check` asks the brake.
  init(_ window: AXUIElement, id: CGWindowID, pid: pid_t, _ calls: PlaceCalls, send: @escaping Send, still: @escaping () throws -> Void, check: @escaping () throws -> Void) throws {
    guard let panel = FilePanel(in: window, calls) else { throw bad("No Open or Save window is in front.") }
    self.panel = panel; self.window = window; self.id = id; self.pid = pid; self.calls = calls; self.send = send; self.still = still; self.check = check
  }

  func run(_ path: String) throws -> WindowResult {
    guard sheets(of: panel.el, calls).isEmpty else { throw Refused(.helper, "The Open or Save window is asking something. Answer that first.") }
    let (folder, name) = folderAndName(path), saves = panel.kind == .save
    // A file that is saved need not be there yet, so only its folder is gone to.
    try go(to: saves ? folder : path)
    if saves { try put(name, in: try nameField(), until: isOn) }
    guard try stands(isOn) else { throw cannot }
    return try press()
  }
  private var cannot: Refused { Refused(.helper, panel.kind == .open ? "This file cannot be chosen here." : "This file cannot be saved here.") }

  // MARK: the folder sheet

  private struct PathSheet { let el: AXUIElement, field: AXUIElement }

  private func go(to path: String) throws {
    var sheet: PathSheet?
    do {
      try keys("key", "cmd+shift+g") { [self] in guard isThere() != false else { throw changed } }
      guard try comes(sheetNs, { sheet = pathSheet(); return sheet != nil }), let sheet else { throw Refused(.helper, "The Open or Save window did not ask for a folder.") }
      try put(path, in: sheet.field)
      try keys("key", "enter") { [self] in guard hasKeys(sheet.field), reads(sheet.field, path) else { throw changed } }
      guard try comes(leavesNs, { !isOpen(sheet) }) else { throw cannot }
    } catch {
      // It may be on its way still.
      if began { let end = nowNs() + readsNs; while sheet == nil, nowNs() < end { sheet = pathSheet(); usleep(20_000) } }
      if let sheet { close(sheet) }
      throw error
    }
  }
  /// The sheet on the panel whose text field has the keyboard. There was none before.
  private func pathSheet() -> PathSheet? {
    guard let field = focus(), isField(field) else { return nil }
    let new = sheets(of: panel.el, calls)
    var up: AXUIElement? = field
    for _ in 0..<12 {
      guard let el = up else { return nil }
      if new.contains(where: { CFEqual($0, el) }) { return PathSheet(el: el, field: field) }
      up = axElement(calls.value(el, kAXParentAttribute))
    }
    return nil
  }
  /// No answer is no proof that it has gone.
  private func isOpen(_ sheet: PathSheet) -> Bool { children(panel.el)?.contains { CFEqual($0, sheet.el) } ?? true }
  /// Only the sheet that we opened. After a Stop no key may go out, so its program is asked to close it.
  private func close(_ sheet: PathSheet) {
    func gone() -> Bool { let end = nowNs() + readsNs; while isOpen(sheet) { guard nowNs() < end else { return false }; usleep(20_000) }; return true }
    guard isOpen(sheet) else { return }
    if (try? send("key", "esc") { [self] in guard hasKeys(sheet.field), isOpen(sheet) else { throw changed } }) != nil, gone() { return }
    guard isOpen(sheet) else { return }
    if let button = axElement(calls.value(sheet.el, kAXCancelButtonAttribute)) { _ = calls.press(button, kAXPressAction) } else { _ = calls.press(sheet.el, kAXCancelAction) }
  }

  // MARK: text

  /// `until`: what the panel must have made of it too. A field that is written may not tell its panel; one that is typed into does.
  private func put(_ text: String, in field: AXUIElement, until: () -> Bool = { true }) throws {
    try check(); began = true
    _ = calls.set(field, kAXValueAttribute, text as CFString)
    if try comes(readsNs, { reads(field, text) && until() }) { return }
    if !hasKeys(field) { try check(); _ = calls.set(field, kAXFocusedAttribute, kCFBooleanTrue) }
    guard try comes(readsNs, { hasKeys(field) }) else { throw changed }
    let still = { [self] in guard hasKeys(field) else { throw changed } }
    try keys("key", "cmd+a", still)
    try keys("type", text, still)
    guard try comes(typedNs, { reads(field, text) }) else { throw Refused(.helper, "The Open or Save window did not take the text.") }
  }
  private func reads(_ field: AXUIElement, _ text: String) -> Bool {
    (calls.value(field, kAXValueAttribute) as? String)?.precomposedStringWithCanonicalMapping == text.precomposedStringWithCanonicalMapping
  }
  /// The field for the name has an identifier; without it, the one text field that is not for searching.
  private func nameField() throws -> AXUIElement {
    var named: AXUIElement?, others: [AXUIElement] = []
    let late = Late.count
    let whole = walk([panel.el], limit: 1_000, ms: 800, listing: Listing(.inView, calls.tree)) { e in
      guard isField(e.el) else { return true }
      if calls.value(e.el, kAXIdentifierAttribute) as? String == "saveAsNameTextField" { named = e.el; return false }
      others.append(e.el)
      return true
    }
    if let named { return named }
    guard whole, Late.count == late, others.count == 1 else { throw Refused(.helper, "The Save window has no field for the name.") }
    return others[0]
  }
  private func isField(_ el: AXUIElement) -> Bool {
    [kAXTextFieldRole, kAXComboBoxRole].contains(calls.value(el, kAXRoleAttribute) as? String ?? "") && ![kAXSearchFieldSubrole, kAXSecureTextFieldSubrole].contains(calls.value(el, kAXSubroleAttribute) as? String ?? "")
  }
  private func focus() -> AXUIElement? { axElement(calls.value(AXUIElementCreateApplication(pid), kAXFocusedUIElementAttribute)) }
  private func hasKeys(_ field: AXUIElement) -> Bool { focus().map { CFEqual($0, field) } == true }
  private func keys(_ verb: String, _ what: String, _ still: @escaping () throws -> Void) throws {
    try send(verb, what) { [self] in try still(); began = true }
  }

  // MARK: the default button

  private func isOn() -> Bool { panel.button(calls).map { boolean(calls.value($0, kAXEnabledAttribute)) == true } == true }

  private func press() throws -> WindowResult {
    guard let button = panel.button(calls), isThere() == true else { throw changed }
    let before = questions()
    var old = Witness(), now = Witness()
    old.windowThere = true
    try still(); try check(); began = true; pressed = true
    _ = calls.press(button, kAXPressAction) // once: whatever it answers, what came of it is read
    let end = nowNs() + closesNs
    while true {
      if let asks = questions().lazy.filter({ q in !before.contains { CFEqual($0, q) } }).compactMap({ [self] in asked($0, pid, calls) }).first { return WindowResult(verdict: .sent, asks: asks) }
      now.windowThere = isThere()
      let verdict = judge(.press, old, now, left: true, proven: { _ in false })
      guard verdict == .sent, nowNs() < end else { return WindowResult(verdict: verdict) }
      try pause(50, check)
    }
  }
  private func questions() -> [AXUIElement] { questionsOf(window, pid, calls) + (CFEqual(window, panel.el) ? [] : sheets(of: panel.el, calls)) }

  /// Nil while nobody says.
  private func isThere() -> Bool? {
    let drawn = calls.drawn()
    guard !drawn.isEmpty else { return nil }
    guard drawn.contains(where: { $0.id == id && $0.pid == pid }) else { return false }
    return CFEqual(window, panel.el) ? true : children(window)?.contains { CFEqual($0, panel.el) }
  }

  // MARK: waiting

  private func children(_ el: AXUIElement) -> [AXUIElement]? { calls.value(el, kAXChildrenAttribute).map(axElements) }
  private func comes(_ ns: UInt64, _ there: () -> Bool) throws -> Bool {
    let end = nowNs() + ns
    while !there() { guard nowNs() < end else { return false }; try pause(20, check) }
    return true
  }
  /// True once it was so for a while without a break.
  private func stands(_ so: () -> Bool) throws -> Bool {
    let end = nowNs() + leavesNs
    var since: UInt64?
    while true {
      let now = nowNs()
      since = so() ? since ?? now : nil
      if let since, now - since >= standsNs { return true }
      guard now < end || since != nil else { return false }
      try pause(20, check)
    }
  }
}
