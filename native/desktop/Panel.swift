// Answers an Open or Save window with a file: its folder sheet, the name, and its default button once. The path is in no error and no log line,
// and nobody looks on the disk whether the file is there. The disk is asked only whether another path or name that the window has for it is the same
// file, and whether it is a folder once the window has nothing chosen any more.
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
  /// The same, also while the window at work is a sheet that hangs on it, such as its folder sheet.
  init?(around window: AXUIElement, _ calls: PlaceCalls) {
    var up = window
    for _ in 0...sheetsDeep {
      if let panel = FilePanel(in: up, calls) { self = panel; return }
      guard calls.value(up, kAXRoleAttribute) as? String == kAXSheetRole, let parent = axElement(calls.value(up, kAXParentAttribute)) else { return nil }
      up = parent
    }
    return nil
  }
  func button(_ calls: PlaceCalls) -> AXUIElement? { ownButton(of: el, kAXDefaultButtonAttribute, "OKButton", calls) }
  /// `Probe.panel`. `e`: what the step presses.
  func json(on e: Element? = nil, _ calls: PlaceCalls) -> Json {
    let own = button(calls), said: Json = ["kind": kind.rawValue, "button": clean(own.flatMap { calls.value($0, kAXTitleAttribute) } as? String ?? "")]
    return own.map { own in e.map { CFEqual(own, $0.el) } == true } == true ? said.merging(["own": true]) { $1 } : said
  }
  /// What this step chooses or gives the program: of a press on a thing that thing, of a key or the panel's own button what is chosen by then. `opens` for
  /// one thing that is known only, `folders` what `Probe.panel` says of a Save window's. Of any other step nothing, so that it costs nothing.
  func aims(_ act: Act, on e: Element?, mayBeOwn: Bool, focus: AXUIElement?, _ calls: PlaceCalls) throws -> (opens: Json?, paths: [String], folders: Json) {
    let isPress = act.verb == .click && act.button == .left && !act.opensMenu
    if isPress, !mayBeOwn {
      guard let url = e.flatMap({ itemURL($0.el, calls) }), url.isFileURL else { return (nil, [], [:]) }
      return (act.count > 1 ? try opens(url, calls) : nil, [url.path], [:])
    }
    guard isPress || act.pressesEnter || act.opensByKey else { return (nil, [], [:]) }
    let found = selection(in: [el], focus: [focus].compactMap { $0 }, calls), only = found.whole && found.urls.count == 1 ? found.urls.first : nil
    return (try only.map { try opens($0, calls) }, found.urls.map(\.path).sorted(), kind == .save ? popUps(calls) : [:])
  }
  /// The values of its pop-ups. One is "Where", the folder it saves into; macOS gives that one no identifier we know, so a file format comes along.
  /// `foldersCut`: not all of the window was read, so "Where" can be missing.
  private func popUps(_ calls: PlaceCalls) -> Json {
    var values: [String] = []
    let isWhole = walk([el], limit: 1_000, ms: 800, listing: Listing(.inView, calls.tree)) { e in
      if e.role == kAXPopUpButtonRole, let value = calls.value(e.el, kAXValueAttribute) as? String { values.append(clean(value)) }
      return true
    }
    return (values.isEmpty ? [:] : ["folders": values]).merging(isWhole ? [:] : ["foldersCut": true]) { $1 }
  }
}

/// The default button of any window or sheet. One that hangs on it does not count.
func pressedByEnter(in window: AXUIElement, _ calls: PlaceCalls) -> AXUIElement? {
  if let panel = FilePanel(in: window, calls), CFEqual(panel.el, window) { return panel.button(calls) }
  return axElement(calls.value(window, kAXDefaultButtonAttribute))
}

/// The default or cancel button of one of these windows. macOS 15.6 lists the attribute and has no value for it: the button is a child with an
/// identifier. Never one from deeper down, where a program puts its own.
private func ownButton(of window: AXUIElement, _ attribute: String, _ identifier: String, _ calls: PlaceCalls) -> AXUIElement? {
  axElement(calls.value(window, attribute)) ?? axElements(calls.value(window, kAXChildrenAttribute)).first {
    calls.value($0, kAXRoleAttribute) as? String == kAXButtonRole && calls.value($0, kAXIdentifierAttribute) as? String == identifier
  }
}

/// What has the keyboard now is a sheet that hangs on this window, straight or on a sheet of it, and the window is still drawn. It may
/// slide or grow yet, since no pointer goes there. Never the other way round: a sheet covers what it hangs on. Either of the two may say so first, as a
/// new sheet is not listed for a moment.
func isSheet(_ front: Front, on window: Front, _ calls: PlaceCalls) -> Bool {
  guard front.host == window.host, calls.drawn().contains(where: { $0.id == window.id && $0.pid == window.host }) else { return false }
  var up = front.window
  for _ in 0..<sheetsDeep {
    guard calls.value(up, kAXRoleAttribute) as? String == kAXSheetRole, let parent = axElement(calls.value(up, kAXParentAttribute)) else { break }
    if CFEqual(parent, window.window) { return true }
    up = parent
  }
  var level = [window.window]
  for _ in 0..<sheetsDeep {
    level = level.flatMap { sheets(of: $0, calls) }
    if level.contains(where: { CFEqual($0, front.window) }) { return true }
  }
  return false
}
private let sheetsDeep = 4

/// Asks for the color of a file's name; a test stands in for it.
var askPanel: AskWith = askMacOS
let textColor = NSAttributedString.Key("AXForegroundColor")

private let sheetNs: UInt64 = 3_000_000_000, leavesNs: UInt64 = 3_000_000_000, closesNs: UInt64 = 3_000_000_000
private let readsNs: UInt64 = 300_000_000, typedNs: UInt64 = 1_000_000_000, turnsOnNs: UInt64 = 2_000_000_000
/// macOS draws the name of a file with an alpha of 0.85, and with 0.25 when the panel is not there to choose it.
private let dimAlpha: CGFloat = 0.4
/// The files of a folder come in after the sheet has gone, so the button must have stood as it is for this long.
private let standsNs: UInt64 = 300_000_000
/// How long nothing at all must be chosen before that says something: what is chosen goes away before the next thing is.
private let absentNs: UInt64 = 1_000_000_000
/// How long the keyboard may be elsewhere while a window or a sheet of it is still arriving.
private let arrivesNs: UInt64 = 1_000_000_000
/// Of more chosen things in one list no more are read.
private let chosenMax = 100

/// Each list in the window with what it says is chosen in it. False when a part of the window was not read.
/// Where that is some of its own kids, they are its files and none is a list, so nothing below them is read: the columns on the way to a file held
/// 160 files, and reading them all took a busy Mac more than a second, so no look was ever whole.
func lists(in window: AXUIElement, _ calls: PlaceCalls, _ visit: (Element, _ chosen: [AXUIElement]) -> Void) -> Bool {
  var tree = calls.tree, chosen: [AXUIElement] = []
  func isList(_ el: AXUIElement) -> Bool { (calls.value(el, kAXRoleAttribute) as? String).map(listRoles.contains) ?? true } // no answer: it may be one
  tree.read = { el in
    guard var e = calls.tree.read(el) else { return nil }
    guard listRoles.contains(e.role) else { return e }
    chosen = [kAXSelectedRowsAttribute, kAXSelectedChildrenAttribute].lazy.map { axElements(calls.value(el, $0)) }.first { !$0.isEmpty } ?? []
    if !chosen.isEmpty, Set(e.kids).isSuperset(of: chosen), !chosen.prefix(chosenMax).contains(where: isList) { e.kids = [] }
    return e
  }
  return walk([window], limit: 1_000, ms: 800, listing: Listing(.inView, tree)) { e in
    if listRoles.contains(e.role) { visit(e, chosen) }
    return true
  }
}

/// What macOS calls a file on the screen; a trial has names of its own.
var shownName: (_ path: String) -> String = { FileManager.default.displayName(atPath: $0) }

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
    let (folder, name) = folderAndName(path), saves = panel.kind == .save, was = saves ? nil : chosen(), wasOn = isOn()
    // A file that is saved need not be there yet, so only its folder is gone to.
    try go(to: saves ? folder : path)
    if saves {
      let field = try nameField()
      // A button that was on already says nothing about whether the window heard of the name: keys it hears.
      try put(name, in: field, byKeys: isOn(), until: isOn)
    }
    guard try stands(isOn) else { throw cannot }
    if let was {
      var now: Choice = ([], false), said = Says.nothing, since: UInt64?
      /// Only the asked file says yes at once. Where nothing is said for a while, a button that came on did so for the path; one that was on before can be on
      /// for what was chosen then. A look that was cut short may have missed another file, so there only the address of the asked one counts, and not
      /// that of a folder: a file in it can be chosen still, in a column that was not reached.
      func isForIt() -> Bool {
        now = chosen(); said = says(now.items, since: was, of: path)
        since = said == .nothing && now.whole && (!wasOn || isEntered(path, from: was, to: now)) ? since ?? nowNs() : nil
        return said == .asked && (now.whole || !isFolder(path)) || said == .named && now.whole || since.map { nowNs() - $0 >= absentNs } == true
      }
      if !isForIt() {
        guard try comes(turnsOnNs + absentNs, isForIt) else {
          throw said == .another && now.whole ? cannot : Refused(.helper, "The Open window does not show which file is chosen, so its button was not pressed.")
        }
        guard try stands(isOn) else { throw cannot }
      }
      if isDimmed(now.items) { throw cannot }
    }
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
    if let button = ownButton(of: sheet.el, kAXCancelButtonAttribute, "CancelButton", calls) { _ = calls.press(button, kAXPressAction) } else { _ = calls.press(sheet.el, kAXCancelAction) }
  }

  // MARK: text

  /// `until`: what the panel must have made of it too. A field that is written may not tell its panel; one that is typed into does.
  private func put(_ text: String, in field: AXUIElement, byKeys: Bool = false, until: () -> Bool = { true }) throws {
    if !byKeys {
      try check(); began = true
      _ = calls.set(field, kAXValueAttribute, text as CFString)
      if try comes(readsNs, { reads(field, text) && until() }) { return }
    }
    if !hasKeys(field) { try check(); _ = calls.set(field, kAXFocusedAttribute, kCFBooleanTrue) }
    guard try comes(arrivesNs, { hasKeys(field) }) else { throw changed }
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
    var isOut = false
    try arrived({ !isOut }) { try send(verb, what) { [self] in try still(); began = true; isOut = true } }
  }
  /// Looks again for a while when the screen is not as it was: the window or its sheet may still be arriving. What stays changed is refused. `again`: false
  /// once a part of it went out.
  private func arrived(_ again: () -> Bool = { true }, _ look: () throws -> Void) throws {
    let end = nowNs() + arrivesNs
    while true {
      do { return try look() } catch let e as Refused where e.code == .changed && again() && nowNs() < end { try pause(50, check) }
    }
  }

  // MARK: the default button

  private func isOn() -> Bool { panel.button(calls).map { boolean(calls.value($0, kAXEnabledAttribute)) == true } == true }

  /// One thing that is chosen, in a column, among the files or in the sidebar. `name`: as the panel shows it, read only where no address is told.
  /// `isAmongFiles`: the sidebar is an outline of one column, and the files in a list have more.
  private struct Chosen {
    let item: AXUIElement, list: AXUIElement, isAmongFiles: Bool, address: Address?, name: String?
    var file: URL? { if case let .url(url)? = address, url.isFileURL { return url } else { return nil } }
    var isGone: Bool { if case .gone? = address { return true } else { return false } }
  }
  /// `whole`: false when a part of the window was not read.
  private typealias Choice = (items: [Chosen], whole: Bool)
  private func chosen() -> Choice {
    var items: [Chosen] = [], isWhole = true
    let late = Late.count
    let isRead = lists(in: panel.el, calls) { e, all in
      if all.count > chosenMax { isWhole = false }
      let isFiles = e.role == kAXListRole || !all.isEmpty && axElements(calls.value(e.el, kAXColumnsAttribute)).count > 1
      for item in all.prefix(chosenMax) {
        let address = itemAddress(item, calls), named = address == nil ? name(of: item) : (name: nil, whole: true)
        if !named.whole { isWhole = false }
        items.append(Chosen(item: item, list: e.el, isAmongFiles: isFiles, address: address, name: named.name))
      }
    }
    return (items, isWhole && isRead && Late.count == late)
  }
  /// `asked`: by its address, `named`: only by its name.
  private enum Says { case asked, named, another, unclear, nothing }
  /// What the panel's own choice says of the asked file. An address speaks first. A name counts only when nothing chosen had it before the step: two files
  /// can be shown alike. What does not fit speaks against it, but not a folder on the way to it, nor what a sidebar had chosen before.
  private func says(_ now: [Chosen], since was: Choice, of path: String) -> Says {
    let asked = URL(fileURLWithPath: (path as NSString).expandingTildeInPath)
    let way = sequence(first: asked.deletingLastPathComponent()) { $0.path == "/" ? nil : $0.deletingLastPathComponent() }.map(\.path)
    func isOnWay(_ c: Chosen) -> Bool { c.file.map { lies(asked, in: $0) } ?? c.name.map { name in way.contains { isName(name, of: $0) } } ?? false }
    func isAsked(_ c: Chosen) -> Bool { c.file.map { isSame($0, asked) } ?? c.name.map { isName($0, of: path) && !isOnWay(c) } ?? false }
    func isNew(_ c: Chosen) -> Bool {
      if let file = c.file { return !was.items.contains { $0.file.map { isSame($0, file) } == true } }
      return c.name.map { name in !was.items.contains { old in old.name.map { folded($0) == folded(name) } ?? old.file.map { isName(name, of: $0.path) } ?? false } } == true
    }
    // A dead reference, or more than one thing in the same list.
    if now.contains(where: \.isGone) || now.indices.contains(where: { i in now[..<i].contains { CFEqual($0.list, now[i].list) } }) { return .unclear }
    if now.contains(where: { $0.file != nil && isAsked($0) }) {
      // Of a folder that was asked a file in it can be chosen still, in the next column.
      return now.contains { c in c.isAmongFiles && c.file.map { lies($0, in: asked) } == true } ? .unclear : .asked
    }
    if now.contains(where: { ($0.file != nil || $0.name != nil) && !isAsked($0) && !isOnWay($0) && ($0.isAmongFiles || isNew($0)) }) { return .another }
    if was.whole, now.contains(where: { isAsked($0) && isNew($0) }) { return .named }
    // A folder on the way alone is chosen before the file is, unless its name is the one that was asked too.
    return now.contains { $0.isAmongFiles && isOnWay($0) && $0.name.map { isName($0, of: path) } != true } ? .unclear : .nothing
  }
  /// A folder that was entered: what was chosen is not chosen any more, and nothing else is.
  private func isEntered(_ path: String, from was: Choice, to now: Choice) -> Bool {
    guard now.whole, now.items.isEmpty || now.items.count < was.items.count && now.items.allSatisfy({ c in was.items.contains { CFEqual($0.item, c.item) } }) else { return false }
    return isFolder(path)
  }
  /// One that can be entered, so no program.
  private func isFolder(_ path: String) -> Bool { calls.onDisk(URL(fileURLWithPath: (path as NSString).expandingTildeInPath).resolvingSymlinksInPath()).folder }
  private func plain(_ url: URL) -> String { folded(url.standardizedFileURL.path) }
  /// Either may have been given by way of a link.
  private func isSame(_ a: URL, _ b: URL) -> Bool {
    plain(a) == plain(b) || folded(a.lastPathComponent) == folded(b.lastPathComponent) && plain(a.resolvingSymlinksInPath()) == plain(b.resolvingSymlinksInPath())
  }
  private func lies(_ url: URL, in folder: URL) -> Bool {
    func isIn(_ a: String, _ b: String) -> Bool { a != b && a.hasPrefix(b == "/" ? b : b + "/") }
    return isIn(plain(url), plain(folder)) || isIn(plain(url.resolvingSymlinksInPath()), plain(folder.resolvingSymlinksInPath()))
  }
  /// The panel can leave out the ending, and shows some folders and files in the language of the Mac.
  private func isName(_ name: String, of path: String) -> Bool {
    func fits(_ whole: String) -> Bool { [whole, (whole as NSString).deletingPathExtension].contains { folded($0) == folded(name) } }
    return fits(folderAndName(path).name.replacingOccurrences(of: ":", with: "/")) || fits(shownName((path as NSString).expandingTildeInPath))
  }
  private func folded(_ s: String) -> String { s.precomposedStringWithCanonicalMapping.lowercased() }
  /// `whole`: false when none was found and a part of the item was not read.
  private func name(of item: AXUIElement) -> (name: String?, whole: Bool) {
    var name: String?
    let isRead = walk([item], limit: 20, ms: 200, listing: Listing(.inView, calls.tree)) { e in
      guard e.isText || e.role == kAXTextFieldRole else { return true }
      name = [kAXValueAttribute, kAXTitleAttribute].lazy.compactMap { [calls] in calls.value(e.el, $0) as? String }.first { !$0.isEmpty }
      return name == nil
    }
    return (name, isRead || name != nil)
  }

  /// The folder sheet also chooses a file that the panel is not there for, and turns its button on. Only how it is drawn tells it.
  private func isDimmed(_ chosen: [Chosen]) -> Bool {
    chosen.map(\.item).contains { item in
      // Among icons the file itself is off; in columns and lists only the color of its name differs.
      if [kAXGroupRole, kAXImageRole].contains(calls.value(item, kAXRoleAttribute) as? String ?? ""), boolean(calls.value(item, kAXEnabledAttribute)) == false { return true }
      var dimmed = false
      walk([item], limit: 20, ms: 200, listing: Listing(.inView, calls.tree)) { e in
        guard e.isText || e.role == kAXTextFieldRole else { return true }
        dimmed = alpha(of: e.el).map { $0 < dimAlpha } == true
        return false // the name comes first
      }
      return dimmed
    }
  }
  private func alpha(of name: AXUIElement) -> CGFloat? {
    var first = CFRange(location: 0, length: 1)
    guard let range = AXValueCreate(.cfRange, &first), let text = askPanel(name, kAXAttributedStringForRangeParameterizedAttribute, range, 0.3) as? NSAttributedString, text.length > 0,
          let color = text.attribute(textColor, at: 0, effectiveRange: nil).map({ $0 as CFTypeRef }), CFGetTypeID(color) == CGColor.typeID else { return nil }
    return (color as! CGColor).alpha
  }

  private func press() throws -> WindowResult {
    guard let button = panel.button(calls), isThere() == true, sheets(of: panel.el, calls).isEmpty else { throw changed }
    let before = questions()
    var old = Witness(), now = Witness()
    old.windowThere = true
    try arrived { try still() }; try check(); began = true; pressed = true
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
    /// A sheet is none of the windows of its program, but a child of one.
    func isSheet() -> Bool? { children(window)?.contains { CFEqual($0, panel.el) } }
    let isOwn = CFEqual(window, panel.el), there = calls.isThere(id, pid, panel.el) { isOwn ? calls.names(window, pid) : isSheet() }
    guard there == true else { return there }
    return isOwn ? true : isSheet()
  }

  // MARK: waiting

  private func children(_ el: AXUIElement) -> [AXUIElement]? { calls.value(el, kAXChildrenAttribute).map(axElements) }
  private func comes(_ ns: UInt64, _ there: () -> Bool) throws -> Bool {
    let end = nowNs() + ns
    while !there() { guard nowNs() < end else { return false }; try pause(50, check) }
    return true
  }
  /// True once it was so for a while without a break.
  private func stands(_ so: () -> Bool) throws -> Bool {
    let end = nowNs() + turnsOnNs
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
