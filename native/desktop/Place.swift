// Where a step works when that is not simply the window in front: another window by its title, or a place of macOS itself. Every way in is
// resolved here, so what agents may never touch is left out once. Titles are never logged.
import AppKit
import UniformTypeIdentifiers

struct Running: Equatable {
  let pid: pid_t, app: String, bundleId: String
  init(pid: pid_t, app: String, bundleId: String) { self.pid = pid; self.app = app; self.bundleId = bundleId }
  init(_ a: NSRunningApplication) { self.init(pid: a.processIdentifier, app: a.localizedName ?? "", bundleId: a.bundleIdentifier ?? "") }
  var json: Json { ["pid": Int(pid), "app": app, "bundleId": bundleId] }
}

/// The macOS calls that places and windows need, so that a test can stand in for them.
struct PlaceCalls {
  /// Every program that may have something on the screen.
  var running: () -> [Running]
  var program: (pid_t) -> Running?, front: () -> Running?
  /// Front to back; `all` also those that are not drawn.
  var drawn: () -> [Win], all: () -> [Win]
  /// It has a place on some desktop; `isHere`: on one that is shown now.
  var keeps: (CGWindowID) -> Bool, isHere: (CGWindowID) -> Bool
  /// macOS knows this element no more.
  var isOver: (AXUIElement) -> Bool = { askRole($0).0 == .invalidUIElement }
  var never: (_ pid: pid_t, _ app: String, _ titles: [String]) -> Bool
  var value: (AXUIElement, _ attribute: String) -> AnyObject?
  var frame: (AXUIElement) -> CGRect?
  var set: (AXUIElement, _ attribute: String, _ value: AnyObject) -> AXError
  var press: (AXUIElement, _ action: String) -> AXError
  var activate: (pid_t) -> Void
  var onDisk: (URL) -> OnDisk
  var displays: () -> [Display]
  /// What the menu bar and the Dock leave free of it.
  var free: (Display) -> CGRect
  /// How the question of a closing window is read.
  var tree: ListingCalls
  /// What its maker says the program is for, such as "public.app-category.productivity".
  var category: (pid_t) -> String? = { pid in
    NSRunningApplication(processIdentifier: pid)?.bundleURL.flatMap(Bundle.init).flatMap(categoryOf)
  }
  /// The types on the clipboard, never what is in it.
  var clipboard: () -> [NSPasteboard.PasteboardType] = {
    #if CM_TRIAL
    return [] // a trial never asks the owner's
    #else
    return NSPasteboard.general.types ?? []
    #endif
  }
}
private func categoryOf(_ bundle: Bundle) -> String? { bundle.object(forInfoDictionaryKey: "LSApplicationCategoryType") as? String }
extension PlaceCalls {
  static let macOS = PlaceCalls(
    running: { runningApps().filter { $0.activationPolicy != .prohibited }.map(Running.init) },
    program: { NSRunningApplication(processIdentifier: $0).map(Running.init) }, front: { frontApp().map(Running.init) }, drawn: windows, all: allWindows,
    keeps: hasDesktop, isHere: isOnShownDesktop, never: isNever, value: axValue, frame: axFrame,
    set: { AXUIElementSetAttributeValue($0, $1 as CFString, $2) }, press: { AXUIElementPerformAction($0, $1 as CFString) },
    activate: { pid in onMain { _ = NSRunningApplication(processIdentifier: pid)?.activate(options: []) } }, onDisk: whatIsThere, displays: Display.all, free: freeArea, tree: .macOS)
}

// MARK: what is asked for (`Place` and `On` in src/desktop/desktop.types.ts, with the sentences of badPlace)

enum Zone: String { case menubar, dock, desktop, notifications }
struct Titled { let title: String, starts: Bool, nth: Int? }
enum Where {
  case window(Titled), zone(Zone)

  init(_ v: Any?) throws {
    let v = v as? Json, at = v?["at"] as? String
    if let zone = at.flatMap(Zone.init) { self = .zone(zone); return }
    guard let v, at == "window" else { throw bad("A place is a window's title, menubar, dock, desktop or notifications.") }
    guard let title = v["title"] as? String, isName(title) else { throw bad("A name has 1 to 200 characters.") }
    let nth = integer(v["nth"])
    guard v["nth"] == nil || nth.map((1...999).contains) == true else { throw bad("The number after # is 1 to 999.") }
    guard v["starts"] == nil || boolean(v["starts"]) == true else { throw bad("A name's beginning is marked with … at its end.") }
    self = .window(Titled(title: title, starts: v["starts"] != nil, nth: nth))
  }
}

/// `back`: also a window that is put away. `behind`: the program a list works in behind others; nothing is raised then.
struct PlaceAsk {
  let place: Where, raise: Bool, back: Bool, behind: pid_t?
  init(_ v: Json) throws {
    place = try Where(v["place"])
    guard let raise = boolean(v["raise"]), v["back"] == nil || boolean(v["back"]) != nil else { throw bad("raise and back are true or false.") }
    behind = try v["behind"].map {
      guard let pid = integer(($0 as? Json)?["pid"]).flatMap(pid_t.init(exactly:)) else { throw bad("behind needs a pid.") }
      return pid
    }
    self.raise = raise; back = boolean(v["back"]) == true
    if behind != nil, case .zone = place { throw frontOnly }
    guard !raise || behind == nil else { throw frontOnly }
  }
}

/// The place a request works in, as `place` answered it. Nil: the window in front, or the pinned one.
struct On {
  let zone: Zone?, pid: pid_t, windowId: CGWindowID
  init(zone: Zone?, pid: pid_t, windowId: CGWindowID) { self.zone = zone; self.pid = pid; self.windowId = windowId }
  var json: Json { ["at": zone?.rawValue ?? "window", "pid": Int(pid), "windowId": Int(windowId)] }
  init?(_ v: Any?) throws {
    guard let v else { return nil }
    guard let v = v as? Json, let at = v["at"] as? String, at == "window" || Zone(rawValue: at) != nil, let pid = integer(v["pid"]).flatMap(pid_t.init(exactly:)), let id = integer(v["windowId"]).flatMap(CGWindowID.init(exactly:)) else { throw bad("on needs a place, a pid and a windowId.") }
    zone = Zone(rawValue: at); self.pid = pid; windowId = id
  }
}

// MARK: windows by their title

/// A window agents may see. `el` is nil while its program does not name it, as on another desktop. `away`: minimised, hidden or on another desktop.
struct Open { let win: Win, app: Running, title: String, el: AXUIElement?, away: Bool }

struct Places {
  let calls: PlaceCalls, check: () throws -> Void

  /// Every window of a running program, drawn ones first, and how many of them agents may not see. Nothing else says that those are there.
  func open(of only: pid_t? = nil) throws -> (windows: [Open], hidden: Int) {
    let drawn = calls.drawn(), here = Set(drawn.map(\.id)), running = calls.running()
    let every = (drawn + calls.all().filter { !here.contains($0.id) }).filter { $0.layer == 0 && min($0.frame.width, $0.frame.height) >= windowMin && (only == nil || only == $0.pid) }
    var told: [pid_t: [(el: AXUIElement, frame: CGRect, title: String)]] = [:], out: [Open] = [], hidden = 0
    for w in every {
      try check()
      let away = !here.contains(w.id)
      guard let app = running.first(where: { $0.pid == w.pid }), !away || calls.keeps(w.id) else { continue }
      if calls.never(app.pid, app.app, [w.title]) { hidden += 1; continue }
      let own = told[w.pid] ?? axElements(calls.value(AXUIElementCreateApplication(w.pid), kAXWindowsAttribute)).compactMap { el in
        calls.frame(el).map { (el, $0, calls.value(el, kAXTitleAttribute) as? String ?? "") }
      }
      told[w.pid] = own
      let there = own.filter { near($0.frame, w.frame) }, titled = there.count < 2 ? there : there.filter { $0.title == w.title }
      let fit = titled.count == 1 ? titled[0] : nil
      if calls.never(app.pid, app.app, there.map(\.title)) { hidden += 1; continue }
      // Two on the same place that also have the same title cannot be told apart: neither may be raised, or taken for the other.
      out.append(Open(win: w, app: app, title: clean(fit.map(\.title) ?? w.title), el: fit?.el, away: away))
    }
    return (out, hidden)
  }

  /// The one window that is meant.
  func window(_ want: Titled, back: Bool, behind: pid_t?) throws -> Open {
    let all = try open(of: behind).windows, work = behind ?? calls.front()?.pid, name = plainName(clean(want.title))
    var hits = all.filter { let t = plainName($0.title); return want.starts ? t.hasPrefix(name) : t == name }
    if hits.contains(where: { $0.app.pid == work }) { hits.removeAll { $0.app.pid != work } }
    if hits.isEmpty && !want.starts { hits = all.filter { plainName($0.app.app) == name || $0.app.bundleId.lowercased() == name } }
    guard !hits.isEmpty else { throw Refused(.notFound, "No window has this name.") }
    if hits.contains(where: { !$0.away }) { hits.removeAll(where: \.away) } else if !back { throw putAway(hits[0].app.app) }
    hits = inReadingOrder(hits)
    if let nth = want.nth {
      guard nth <= hits.count else { throw Refused(.notFound, "There are only \(hits.count) of these.") }
      return hits[nth - 1]
    }
    guard hits.count == 1 else { throw Refused(.ambiguous, "More than one window has this name.", near: hits.prefix(8).enumerated().map { nearby($1, nth: $0 + 1) }) }
    return hits[0]
  }

  private func inReadingOrder(_ all: [Open]) -> [Open] {
    let seen = all.map { Seen(el: AXUIElementCreateApplication($0.app.pid), role: "", subrole: "", name: String($0.win.id), frame: $0.win.frame, secure: false, enabled: true, on: nil, inside: nil, first: false) }
    return readingOrder(seen).compactMap { s in all.first { String($0.win.id) == s.name } }
  }
  private func nearby(_ o: Open,nth: Int) -> Json {
    let f = o.win.frame
    return ["kind": "window", "name": o.title, "app": o.app.app, "bundleId": o.app.bundleId, "nth": nth, "at": corner(f, of: Display.of(f, in: calls.displays())?.frame ?? f), "size": "\(Int(f.width))x\(Int(f.height))"]
  }

  // MARK: to the front

  private func isInFront(_ o: Open) -> Bool {
    guard let el = o.el, calls.front()?.pid == o.app.pid, calls.drawn().contains(where: { $0.id == o.win.id && $0.pid == o.app.pid }) else { return false }
    return axElement(calls.value(AXUIElementCreateApplication(o.app.pid), kAXFocusedWindowAttribute)).map { CFEqual($0, el) } == true
  }

  /// Brings the window to the front and reads that back. One that is there already is left alone.
  func raise(_ wanted: Open) throws {
    if !wanted.away && isInFront(wanted) { return }
    var o = wanted
    let program = AXUIElementCreateApplication(o.app.pid), end = nowNs() + raiseNs
    if o.away {
      if boolean(calls.value(program, kAXHiddenAttribute)) == true { _ = calls.set(program, kAXHiddenAttribute, kCFBooleanFalse) }
      if let el = o.el, boolean(calls.value(el, kAXMinimizedAttribute)) == true { _ = calls.set(el, kAXMinimizedAttribute, kCFBooleanFalse) }
      // A program names no window that is on another desktop; coming to the front leads there.
      if o.el == nil { calls.activate(o.app.pid) }
    }
    var asked = false
    while true {
      try check()
      if o.el == nil || o.away, let now = try open(of: o.app.pid).windows.first(where: { $0.win.id == o.win.id }) { o = now }
      if let el = o.el, !o.away {
        if !asked { _ = calls.press(el, kAXRaiseAction); calls.activate(o.app.pid); asked = true }
        if isInFront(o) { return }
      }
      guard nowNs() < end else { throw notRaised }
      try pause(30, check)
    }
  }
}
let notRaised = Refused(.helper, "The window did not come to the front.")
/// Within the 5 seconds the dashboard waits for a place, with time left to find it and to look once more.
private let raiseNs: UInt64 = 2_500_000_000

/// Where a window lies on its display, in words: "left top", "middle".
func corner(_ f: CGRect, of display: CGRect) -> String {
  func third(_ v: CGFloat, _ from: CGFloat, _ size: CGFloat, _ names: [String]) -> String { let at = (v - from) / max(1, size); return names[at < 1 / 3 ? 0 : at > 2 / 3 ? 2 : 1] }
  let x = third(f.midX, display.minX, display.width, ["left", "middle", "right"]), y = third(f.midY, display.minY, display.height, ["top", "middle", "bottom"])
  return x == y ? x : "\(x) \(y)"
}

// MARK: the panel that has the keys

/// The topmost window above the one in front whose own program says that the keyboard is in it, as Spotlight's; `own` is nil when the program
/// in front has no window. Ordinary windows never take the keys from the program in front, so only what floats counts. One agents may not touch ends it.
func panel(over own: CGWindowID?, of front: pid_t, _ drawn: [Win], _ calls: PlaceCalls) throws -> (app: Running, win: Win, el: AXUIElement)? {
  let above = drawn.prefix { $0.id != own }.filter { $0.layer > 0 && $0.pid != front && $0.pid != getpid() && min($0.frame.width, $0.frame.height) >= panelMin }
  var asked: [pid_t: (el: AXUIElement, frame: CGRect)?] = [:]
  for w in above {
    let program = AXUIElementCreateApplication(w.pid)
    // A window that is only kept on top names a focused element too; its program is not frontmost then.
    let at = asked[w.pid] ?? (boolean(calls.value(program, kAXFrontmostAttribute)) == true ? axElement(calls.value(program, kAXFocusedUIElementAttribute)) : nil).flatMap { focus in
      axElement(calls.value(focus, kAXWindowAttribute) ?? calls.value(focus, kAXTopLevelUIElementAttribute)).flatMap { el in calls.frame(el).map { (el, $0) } }
    }
    asked[w.pid] = .some(at)
    // Its keyboard may be in another window of it, far behind, as of a program that only has an icon up here.
    guard let at, near(at.frame, w.frame) else { continue }
    let app = calls.program(w.pid) ?? Running(pid: w.pid, app: w.owner, bundleId: "")
    guard !calls.never(w.pid, app.app, [w.title, calls.value(at.el, kAXTitleAttribute) as? String ?? ""]) else { throw neverTouch }
    return (app, w, at.el)
  }
  return nil
}
/// The icons in the menu bar are windows too, up to 37 points high, and none of them has a field.
let panelMin: CGFloat = 40

// MARK: what a press opens

let spotlightId = "com.apple.spotlight"

/// `Opens` in desktop.types.ts, of the chosen row of Spotlight. Nil: no row is chosen. A program agents may not touch is refused, without its name.
func chosenOpens(in window: AXUIElement, _ calls: PlaceCalls, _ listing: ListingCalls = .macOS) throws -> Json? {
  var rows = 0, inside: Set<AXUIElement> = [], url: URL?
  let whole = walk([window], limit: 1500, ms: 400, listing: Listing(.inView, listing)) { e in
    if !inside.contains(e.el) {
      guard boolean(calls.value(e.el, kAXSelectedAttribute)) == true else { return true }
      rows += 1
    }
    inside.formUnion(e.kids) // the program can be told by the row or by what lies in it
    if url == nil { url = realURL(calls.value(e.el, kAXURLAttribute)) }
    return rows < 2
  }
  // With part of it unread, or two rows chosen, nobody knows what Enter opens.
  guard whole else { return ["kind": "other"] }
  return rows == 0 ? nil : try opens(url, calls)
}

/// `runs`: a script, an installer or an executable. `gone`: nothing is there.
struct OnDisk {
  let folder: Bool, app: String, bundleId: String, file: String
  var category = "", runs = false, gone = false
}
/// Where a look inside can make macOS ask the owner for access, and wait for the answer.
private let guardedFolders = ["Desktop", "Documents", "Downloads", "Library"].map { NSHomeDirectory() + "/" + $0 } + ["/Volumes"]
func isGuarded(_ url: URL) -> Bool {
  let path = url.path.lowercased()
  return guardedFolders.contains { path == $0.lowercased() || path.hasPrefix($0.lowercased() + "/") }
}
/// RUNS_RE and SCRIPT_RE in src/desktop/desktop.starts.ts, for what macOS has no type for. A test compares them.
private let runEndings: Set<String> = [
  "pkg", "mpkg", "command", "tool", "terminal", "workflow", "scpt", "scptd", "applescript", "jar", "mobileconfig", "prefpane", "fileloc", "inetloc",
  "sh", "zsh", "bash", "csh", "ksh", "tcsh", "py", "rb", "pl",
]
private let runTypes: [UTType] = [.executable, .script] + ["com.apple.installer-package", "com.apple.installer-package-archive", "com.apple.installer-meta-package"].compactMap { UTType($0) }

/// Only a program is looked into, and of anything else only what macOS keeps beside it is asked, never its content. A folder that Finder shows as one
/// thing is a file here: a program opens it. In a guarded folder only the name tells.
private func whatIsThere(_ url: URL) -> OnDisk {
  let ending = url.pathExtension.lowercased(), name = url.deletingPathExtension().lastPathComponent
  let byName = UTType(filenameExtension: ending), package = UTType.types(tag: ending, tagClass: .filenameExtension, conformingTo: .package).contains { !$0.isDynamic }
  func runs(_ type: UTType?) -> Bool { runEndings.contains(ending) || type.map { t in runTypes.contains(where: t.conforms) } == true }
  let gone = OnDisk(folder: false, app: "", bundleId: "", file: "", gone: true)
  // Nobody can name what has no ending; a folder's path ends in "/".
  let told = OnDisk(folder: url.hasDirectoryPath && !package, app: name, bundleId: "", file: "", runs: runs(byName) || (ending.isEmpty && !url.hasDirectoryPath))
  if isGuarded(url) { return told }
  let seen: URLResourceValues
  do { seen = try url.resourceValues(forKeys: [.isDirectoryKey, .isPackageKey, .isExecutableKey, .isAliasFileKey, .isSymbolicLinkKey, .contentTypeKey]) } catch {
    // What may not be looked at is told by its name too.
    return [CocoaError.fileNoSuchFile, .fileReadNoSuchFile].contains((error as? CocoaError)?.code) ? gone : told
  }
  if seen.isSymbolicLink == true {
    // Followed before, unless it is one of macOS's own, as /tmp, or leads nowhere.
    var isFolder: ObjCBool = false
    return FileManager.default.fileExists(atPath: url.path, isDirectory: &isFolder) ? OnDisk(folder: isFolder.boolValue, app: name, bundleId: "", file: "", runs: !isFolder.boolValue) : gone
  }
  if ending == "app" {
    let bundle = Bundle(url: url)
    return OnDisk(folder: false, app: FileManager.default.displayName(atPath: url.path), bundleId: bundle?.bundleIdentifier ?? "", file: bundle?.executableURL?.lastPathComponent ?? "", category: bundle.flatMap(categoryOf) ?? "")
  }
  let isFolder = seen.isDirectory == true, isUnknown = ending.isEmpty || byName?.isDynamic != false
  // Where an alias leads is written in it, so nobody can name it.
  let isRun = runs(seen.contentType) || runs(byName) || seen.isAliasFile == true || (!isFolder && isUnknown && seen.isExecutable == true)
  return OnDisk(folder: isFolder && !package && seen.isPackage != true, app: name, bundleId: "", file: "", runs: isRun)
}

func opens(_ url: URL?, _ calls: PlaceCalls) throws -> Json {
  guard let given = url, given.isFileURL else { return ["kind": "other"] }
  let url = isGuarded(given) ? given : given.resolvingSymlinksInPath(), it = calls.onDisk(url)
  let isApp = url.pathExtension.lowercased() == "app", name = url.deletingPathExtension().lastPathComponent
  if isApp, isNeverProgram([it.app, it.file, name], id: it.bundleId) { throw neverTouch }
  if it.gone { return ["kind": "file"] }
  if isApp && !it.bundleId.isEmpty {
    return (["kind": "program", "app": clean(it.app), "bundleId": it.bundleId] as Json).merging(it.category.isEmpty ? [:] : ["category": clean(it.category)]) { $1 }
  }
  // Without an id nobody can tell which program it is; a file is asked about in each place.
  if isApp { return ["kind": "file", "app": clean(it.app.isEmpty ? name : it.app), "runs": true] }
  if it.folder { return ["kind": "folder"] }
  return it.runs ? ["kind": "file", "app": clean(url.lastPathComponent), "runs": true] : ["kind": "file"]
}

// MARK: what a step opens in Finder, and whether a paste has files

/// Whether a menu item says this, as OPEN_RE in src/desktop/desktop.starts.ts: "Open in New Tab", not "Openly".
private func says(_ name: String, _ words: String) -> Bool {
  tidy(name).range(of: "^(?:\(words))(?!\\p{L})", options: [.regularExpression, .caseInsensitive]) != nil
}
private let unnamed: Json = ["kind": "other", "runs": true]
private func roleIn(_ calls: PlaceCalls) -> (AXUIElement) -> String { { calls.value($0, kAXRoleAttribute) as? String ?? "" } }

/// `Opens` of a step in a window of Finder or on the desktop, with the paths of all it opens, for the hash only. Nil: the step opens nothing.
/// `item`: the name of the menu item it presses. `thing`: whose menu we opened. With several things the riskiest is told; what could not be read counts
/// as one nobody can name.
func finderOpens(_ act: Act, item: String?, on e: Element?, focus: AXUIElement?, thing: MenuThing? = nil, in front: Front, _ calls: PlaceCalls = world.places) throws -> (opens: Json, paths: [String])? {
  let isKey = act.opensByKey
  // "Open with …" in Quick Look, which shows what is selected in the window it came from.
  let isLook = item == nil && act.verb == .click && act.button == .left && !act.opensMenu && e.map { [kAXButtonRole, kAXMenuButtonRole].contains($0.role) && says($0.name(), "open|buka") } == true
  let isTwice = item == nil && act.verb == .click && act.button == .left && act.count > 1
  let role = roleIn(calls), up = item != nil && act.verb == .click ? e.map { ancestors($0.el) } ?? [] : []
  // What lies in "Open With" is a program's name.
  let names = act.verb == .choose ? Array(act.path.dropFirst()) : item.map { [$0] + up.dropFirst().filter { role($0) == kAXMenuItemRole }.map { calls.value($0, kAXTitleAttribute) as? String ?? "" } } ?? []
  guard isKey || isTwice || isLook || names.contains(where: { says($0, "(?:(?:always|selalu) )?(?:open|buka)") }) else { return nil }
  var urls: [URL?] = [], isWhole = true, asked: URL?
  if isLook {
    let main = axElement(calls.value(front.root, kAXMainWindowAttribute)) ?? front.window, shown = selection(in: [main], focus: [], calls)
    urls = shown.urls; isWhole = shown.whole
  } else if isTwice, let e {
    let url = itemURL(e.el, calls)
    // Nothing is opened by its title or an empty place.
    guard url != nil || e.isFile || ancestors(e.el, max: 5).contains(where: { [kAXRowRole, "AXCell", kAXImageRole].contains(role($0)) }) else { return nil }
    urls = [url]
  } else if act.verb == .click, let e {
    if !up.contains(where: { role($0) == kAXMenuBarRole }) {
      // The menu of a thing can be that of one that is not selected.
      let parent = menuParent(of: e.el, calls), told = parent.flatMap { itemURL($0, calls) }
      if told == nil { asked = parent.flatMap { thing?.url(on: $0, calls) } }
      urls = [told ?? asked]
    }
  }
  if !isLook, !isTwice || !act.hold.isEmpty {
    let more = selection(in: front.zone == nil ? [front.window] : try front.parts(calls).all, focus: [focus, asked == nil ? nil : thing?.el].compactMap { $0 }, calls)
    // Of the selection such a menu is only when its thing is part of it.
    if asked == nil || !more.whole || more.urls.contains(where: { $0.path == asked?.path }) { urls += more.urls }
    isWhole = more.whole
  }
  let all = try urls.map { url in try url.map { try opens($0, calls) } ?? unnamed } + (isWhole && !urls.isEmpty ? [] : [unnamed])
  let order = ["folder", "file", "other", "program"]
  // Among those that run, one with a name says more.
  func risk(_ v: Json) -> Int { (v["runs"] != nil ? 10 : 0) + (v["app"] != nil ? 4 : 0) + (order.firstIndex(of: v["kind"] as? String ?? "") ?? 0) }
  return (all.max { risk($0) < risk($1) } ?? unnamed, urls.compactMap { $0?.path }.sorted())
}

/// What is selected there. Asked are the lists, not each of their rows. A list that names none of its selected things is the sidebar, unless it has
/// the keyboard. `focus`: what has it, and the thing a menu is for. False: a part was not read, or something selected has no file that is told.
func selection(in roots: [AXUIElement], focus: [AXUIElement], _ calls: PlaceCalls) -> (urls: [URL], whole: Bool) {
  let holders: Set<String> = [kAXWindowRole, kAXSheetRole, kAXScrollAreaRole, kAXSplitGroupRole, kAXGroupRole, kAXBrowserRole, kAXListRole, kAXTableRole, kAXOutlineRole]
  let role = roleIn(calls), limit = 1500, late = Late.count, end = nowNs() + 300_000_000
  func isHolder(_ el: AXUIElement) -> Bool { holders.contains(role(el)) && !(calls.value(el, kAXURLAttribute) is URL) }
  let inFocus = focus.flatMap { ancestors($0) }
  // The desktop can have the keyboard while a window is in front.
  var queue = roots + inFocus.filter { listRoles.contains(role($0)) }, at = 0, seen: Set<AXUIElement> = [], urls: Set<URL> = [], isWhole = true
  while at < queue.count {
    let el = queue[at]; at += 1
    guard seen.insert(el).inserted, isHolder(el) else { continue }
    let lists = [kAXSelectedRowsAttribute, kAXSelectedChildrenAttribute].compactMap { calls.value(el, $0) }.map(axElements), chosen = lists.first { !$0.isEmpty }
    if chosen == nil && !lists.isEmpty && [kAXTableRole, kAXOutlineRole].contains(role(el)) { continue }
    var named: [URL?] = []
    for (i, kid) in (chosen ?? axElements(calls.value(el, kAXChildrenAttribute))).enumerated() {
      guard at + i < limit, nowNs() < end else { return (Array(urls), false) }
      if isHolder(kid) { queue.append(kid) } else if chosen != nil || boolean(calls.value(kid, kAXSelectedAttribute)) == true { named.append(itemURL(kid, calls)) }
    }
    let told = named.compactMap { $0 }
    urls.formUnion(told)
    if told.count < named.count && (!told.isEmpty || inFocus.contains(el)) { isWhole = false }
  }
  return (Array(urls), isWhole && Late.count == late)
}

/// The folder in Finder that this paste, move or drop puts files into, with that of a thing it is for. Empty: no path is told, so its name decides.
func foldersInto(_ act: Act, item: String?, on e: Element?, drop: Element?, thing: MenuThing?, in front: Front, _ calls: PlaceCalls = world.places) -> [String] {
  let role = roleIn(calls)
  var document: [String] { (calls.value(front.window, kAXDocumentAttribute) as? String).flatMap { realURL(NSURL(string: $0)) }.map { $0.isFileURL ? [$0.path] : [] } ?? [] }
  /// Without a "/" at its end it can be a file, which lies in the folder, or a folder.
  func folders(_ url: URL) -> [String] { url.hasDirectoryPath ? [url.path] : [url.deletingLastPathComponent().path, url.path] }
  if act.verb == .drag {
    guard let drop else { return [] }
    if let url = itemURL(drop.el, calls) { return folders(url) }
    // A thing without an address is not the window it lies in.
    return drop.isFile || ancestors(drop.el, max: 5).contains { [kAXRowRole, "AXCell", kAXImageRole].contains(role($0)) } ? [] : document
  }
  let isKey = act.chord.map { $0.flags.contains(.maskCommand) && $0.key == "v" } == true
  guard isKey || item.map({ says($0, "paste|tempel|move|pindahkan") }) == true else { return [] }
  let whose = act.verb == .click ? e.flatMap { menuParent(of: $0.el, calls) }.flatMap { thing?.url(on: $0, calls) } : nil
  return document.isEmpty ? [] : document + (whose.map(folders) ?? [])
}

private let fileTypes: Set<String> = [
  NSPasteboard.PasteboardType.fileURL.rawValue, "NSFilenamesPboardType", "com.apple.pasteboard.promised-file-url", "com.apple.pasteboard.promised-file-content-type", "Apple files promise pasteboard type",
]
/// Whether this step pastes files. Only the types on the clipboard are asked, and only for a paste. `item`: also of a shortcut.
func pastesFiles(_ act: Act, item: String?, _ calls: PlaceCalls = world.places) -> Bool {
  let isKey = act.chord.map { $0.flags.contains(.maskCommand) && $0.key == "v" } == true
  guard isKey || item.map({ says($0, "paste|tempel") }) == true else { return false }
  return calls.clipboard().contains { fileTypes.contains($0.rawValue) }
}
