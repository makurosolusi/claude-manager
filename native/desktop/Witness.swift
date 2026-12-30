// Reads what Judge.swift compares, right before and right after a step, the same way in front and behind.
import AppKit

/// How long one small picture may take.
let pictureSeconds = 0.5
/// How long a wait goes on before the brake is asked again.
private let sliceNs: UInt64 = 5_000_000
/// A longer text is not read for a key or for typing: its length and the caret tell enough.
private let longText = 20_000
/// How far up the row of an element is looked for, and the field around what has the keys.
private let climbMax = 8
private let statefulRoles: Set<String> = [kAXCheckBoxRole, "AXSwitch", kAXRadioButtonRole]
/// From here up lie menus and help tags.
private let menuLayer = Int(CGWindowLevelForKey(.popUpMenuWindow))

extension Want {
  init(_ act: Act) {
    switch act.verb {
    case .click: self = act.button == .right || act.hold.contains(.maskControl) ? .menu : act.count > 1 || act.hold.contains(.maskShift) ? .mark : .press
    case .window, .file: self = .press // never watched: Windows.swift and Panel.swift read the window themselves
    case .hover: self = .hover
    case .drag: self = .drag
    case .draw: self = .draw
    case .scroll: self = act.goal.map(Want.goal) ?? .scroll(x: act.dx != 0, y: act.dy != 0)
    case .fill: self = .fill(act.text)
    // A Tab or Enter leaves the field, so the text need not be in it afterwards.
    case .type: self = pieces(act.text).contains { if case .key = $0 { return true } else { return false } } ? .key : .type(act.text)
    case .key: self = act.chord.map { ["c", "x"].contains($0.key) && $0.flags == .maskCommand } == true ? .copy : .key
    case .set, .select, .pick: self = act.goal.map(Want.goal) ?? .key
    case .choose: self = .key // the item itself has no place, and its menu may be made anew: what it did shows elsewhere
    }
  }
}

extension Witness {
  /// What macOS itself says of a window. An empty list is no answer: there is always some window.
  init(_ all: [Win], _ id: CGWindowID, _ pid: pid_t) {
    self.init()
    guard !all.isEmpty else { return }
    let own = all.first { $0.id == id && $0.pid == pid }
    windowThere = own != nil; window = own?.frame
    title = own.flatMap { $0.title.isEmpty ? nil : $0.title } // empty also without the permission
    windows = Set(all.filter { $0.pid == pid }.map(\.id))
    menuOpen = all.contains { $0.pid == pid && $0.layer == menuLayer }
  }
  /// The same after a step, when the owner can have gone to another desktop or put the program away: neither its window that went with that nor the windows
  /// that are there instead say anything then.
  init(after all: [Win], _ id: CGWindowID, _ pid: pid_t, isAway: () -> Bool) {
    let now = Witness(all, id, pid)
    self = now.windowThere == false && isAway() ? Witness() : now
  }
}
extension PlaceCalls {
  /// Whether a window that is not drawn may be there still, only on another desktop, hidden or minimised: that is not closed. So is one of which nobody
  /// says. `isNamed`: whether its program names it still, nil when that does not answer. A program that closes a window and keeps it does not, but neither
  /// does it name one on another desktop: so it is asked only where macOS answers for other windows that this one has no desktop.
  func isAway(_ id: CGWindowID, _ pid: pid_t, _ window: AXUIElement?, isNamed: () -> Bool?) -> Bool {
    let all = all()
    guard !all.isEmpty else { return true } // no answer: there is always some window
    guard all.contains(where: { $0.id == id && $0.pid == pid }) else { return false }
    // One that its program closed and holds on to has its desktop still. Only when that is shown now and macOS knows the window's element no more was it closed.
    let isClosed = !keeps(id) || isHere(id) && window.map(isOver) == true
    return !isClosed || !tellsDesktops() || isNamed() != false
  }
  /// Whether macOS answers at all which windows have a desktop.
  func tellsDesktops() -> Bool { drawn().contains { keeps($0.id) } }
  /// Nil when the program does not answer.
  func names(_ window: AXUIElement, _ pid: pid_t) -> Bool? {
    value(AXUIElementCreateApplication(pid), kAXWindowsAttribute).map { axElements($0).contains { CFEqual($0, window) } }
  }
  /// Nil while nobody says, and while it is away.
  func isThere(_ id: CGWindowID, _ pid: pid_t, _ window: AXUIElement, isNamed: () -> Bool?) -> Bool? { Witness(after: drawn(), id, pid) { isAway(id, pid, window, isNamed: isNamed) }.windowThere }
}

/// One ledger for each of the last windows. Belongs to the work queue.
final class Ledgers {
  static let most = 4
  private var all: [(id: CGWindowID, pid: pid_t, ledger: Stillness)] = []
  /// Gives the looks from off the work queue, oldest first. They come in before a ledger is used.
  private let waiting: () -> [Inbox.Look]
  init(waiting: @escaping () -> [Inbox.Look] = { [] }) { self.waiting = waiting }

  func use<T>(_ id: CGWindowID, _ pid: pid_t, _ f: (inout Stillness) throws -> T) rethrows -> T {
    for look in waiting() { saw(look) }
    return try open(id, pid, f)
  }
  private func open<T>(_ id: CGWindowID, _ pid: pid_t, _ f: (inout Stillness) throws -> T) rethrows -> T {
    var ledger = all.first { $0.id == id && $0.pid == pid }?.ledger ?? Stillness()
    all.removeAll { $0.id == id }
    defer { all = (all + [(id, pid, ledger)]).suffix(Self.most) }
    return try f(&ledger)
  }
  func forget(_ id: CGWindowID) { all.removeAll { $0.id == id } }
  /// A look that happened anyway, begun at `ns`.
  func saw(_ all: [Win], _ id: CGWindowID, _ pid: pid_t, _ tiles: Tiles?, at ns: UInt64) {
    var look = Witness(all, id, pid)
    look.tiles = tiles
    for old in waiting() { saw(old) }
    saw(Inbox.Look(ns: ns, id: id, pid: pid, seen: look))
  }
  private func saw(_ look: Inbox.Look) {
    if look.seen.windowThere == false { return forget(look.id) }
    open(look.id, look.pid) { $0.see(at: look.ns, look.seen) }
  }
}

/// The small picture, taken while other things are read.
final class Beside {
  private let done = DispatchSemaphore(value: 0), end = nowNs() + UInt64(pictureSeconds * 1e9)
  private var tiles: Tiles?
  init(_ take: @escaping (Double) throws -> Tiles) {
    // Without a picture, for whatever reason, everything else goes on.
    DispatchQueue.global(qos: .userInteractive).async { self.tiles = try? take(pictureSeconds); self.done.signal() }
  }
  func wait(_ check: () throws -> Void) throws -> Tiles? {
    while done.wait(timeout: .now() + .nanoseconds(Int(sliceNs))) != .success { try check(); if nowNs() > end { return nil } }
    return tiles
  }
}

/// What a step is about. `entered`: the field our engine went into last, since WebKit does not name the one with the keys.
struct Subject {
  let pid: pid_t, window: CGWindowID, el: AXUIElement?
  /// A scroll in a web page. `behind`: in a window that need not be in front.
  var web = false, behind = false, entered: AXUIElement?
  /// A plain click of the real mouse, which on a row is to choose it alone.
  var choosesRow = false
  /// The window itself.
  var frame: AXUIElement?
}

func askRole(_ el: AXUIElement) -> (AXError, String?) {
  #if CM_TRIAL
  if let madeUp { let role = madeUp.value(el, kAXRoleAttribute) as? String; return (role == nil ? .invalidUIElement : .success, role) }
  #endif
  var v: CFTypeRef?
  let e = AXUIElementCopyAttributeValue(el, kAXRoleAttribute as CFString, &v)
  Late.note(e)
  return (e, v as? String)
}
/// The macOS calls the reader needs, so that a test can stand in for them.
struct WitnessCalls {
  var windows: () -> [Win] = drawn
  var isAway: (CGWindowID, pid_t) -> Bool = { world.places.isAway($0, $1, nil) { nil } }
  /// The windows of a program that have a place on some desktop, drawn or not. All that it has when macOS does not tell.
  var kept: (pid_t) -> Set<CGWindowID> = { pid in
    let own = world.places.all().filter { $0.pid == pid }.map(\.id)
    return Set(world.places.tellsDesktops() ? own.filter(world.places.keeps) : own)
  }
  /// `.invalidUIElement` once the element is gone.
  var role: (AXUIElement) -> (AXError, String?) = askRole
  var read: (AXUIElement, _ attribute: String) -> AnyObject? = axValue
  /// Nil: the program did not answer in time.
  var actions: (AXUIElement) -> [String]? = BehindCalls.macOS.actions
  var frame: (AXUIElement) -> CGRect? = axFrame
  var settable: (AXUIElement, _ attribute: String) -> Bool = { el, name in
    #if CM_TRIAL
    if let madeUp { return madeUp.value(el, name) != nil }
    #endif
    var yes: DarwinBoolean = false
    let e = AXUIElementIsAttributeSettable(el, name as CFString, &yes)
    Late.note(e)
    return e == .success && yes.boolValue
  }
  var keys: () -> Keys
  /// Makes a Chrome-like program behind others tell its newest state; nothing for any other.
  var newest: (_ window: CGRect) -> Void
  var tiles: (CGWindowID, Double) throws -> Tiles
  /// Only the number of the clipboard's last change, never what is in it.
  var clipboard: () -> Int = { NSPasteboard.general.changeCount }
  var pointer: () -> CGPoint? = { CGEvent(source: nil)?.location }
  var active: () -> pid_t? = { world.front() }
  /// What a program says lies at a point.
  var hit: (pid_t, CGPoint) -> AXUIElement? = BehindCalls.macOS.hit
}
private func drawn() -> [Win] { windows() } // inside of the struct, `windows` is its own

/// One step under watch: made right before it, asked right after it. What it reads of texts is only compared and goes nowhere.
final class Watched {
  private var want: Want
  private let of: Subject, calls: WitnessCalls, ledgers: Ledgers
  private var check: () throws -> Void
  private var before = Witness(), beforeNs: UInt64 = 0, pointer: CGPoint?, active: pid_t?
  /// Every window that was there before the step, whoever drew it, and those of the program that were out of view then.
  private var drawn: Set<CGWindowID> = [], asleep: Set<CGWindowID> = []
  /// Where menus of the program were open then.
  private var menus: [CGRect] = []
  /// The program was late once: from then on only macOS itself is asked.
  private var silent = false
  /// What the check threw between two reads: from then on nothing is asked.
  private var ended: Error?
  /// How far the control was seen to go at once, as the engine tells after the step.
  var step: Double?
  /// What a scroll to a name found, told the same way.
  var found: AXUIElement?
  /// The row that is to be the only one chosen. The engine tells it when it chose one instead of a press.
  var row: ListRow? { didSet { if row != nil { want = .row } } }
  /// Whether the engine made sure that a time has its seconds.
  var hasSeconds = false
  /// Found once: the scroll bars that would move, what says whether the target is selected, and the field in which a click is to mark text.
  private var barX: AXUIElement?, barY: AXUIElement?, chosen: AXUIElement?, field: AXUIElement?
  /// The pop-up button whose menu the target is in.
  private var popUp: AXUIElement?
  /// The row that a click of the real mouse is to choose.
  private var clicked: ListRow?
  /// What the looks after the step came to. Nil: there were none of this kind.
  private(set) var why: Why?
  /// Of a drag into another window: it is asked instead.
  private let crossing: CrossingWatch?

  /// `check` throws when the watch has to end. It is asked before each read, so that a slow program cannot hold it for several.
  init(_ want: Want, of: Subject, calls: WitnessCalls, ledgers: Ledgers, crossing: CrossingWatch? = nil, check: @escaping () throws -> Void) throws {
    self.crossing = crossing; self.want = want; self.of = of; self.calls = calls; self.ledgers = ledgers; self.check = check
    beforeNs = nowNs()
    if crossing != nil { return }
    if wantsPicture { pointer = calls.pointer(); active = calls.active() }
    if case let .scroll(x, y) = want, let el = of.el {
      if x { barX = bar(kAXHorizontalScrollBarAttribute, el) }
      if y { barY = bar(kAXVerticalScrollBarAttribute, el) }
    } else if case let .goal(.edge(edge)) = want, let el = of.el {
      barX = edge.isVertical ? nil : bar(kAXHorizontalScrollBarAttribute, el); barY = edge.isVertical ? bar(kAXVerticalScrollBarAttribute, el) : nil
    }
    before = try look(first: true)
  }

  /// Of a step from behind, whose engine also tells where to look. `left`: false when its last part never went out. What began is never told as not done;
  /// but after a part of it only what was asked for proves it, not that something changed.
  func verdict(of engine: Background, left: Bool, once: Bool = false) throws -> Verdict {
    step = engine.step; found = engine.found; row = engine.row; hasSeconds = engine.hasSeconds
    let verdict = try verdict(left: left || engine.began, once: once)
    guard !left, case let .done(proof) = verdict else { return verdict }
    if case .key = want { return .sent }
    return [.goal, .text].contains(proof) ? verdict : .sent
  }
  /// `left`: false when the step provably never went out. `once`: `stillFilled` takes the second look at the text of a fill.
  func verdict(left: Bool, once: Bool = false) throws -> Verdict {
    guard left else { return .failed }
    if let crossing { return try crossing.verdict(ledgers) }
    var why = Why(pictured: wantsPicture)
    defer { self.why = why }
    let verdict = try ledgers.use(of.window, of.pid) { ledger in
      ledger.see(at: beforeNs, before)
      if before.inMenu { before.noMenu = ledger.noMenu }
      ledger.step(at: nowNs())
      return try watched(want, before, left: left, once: once, &ledger, &why, now: nowNs, sleep: sleep, look: { try look(first: false) }, late: late)
    }
    if verdict == .done(.windowGone) { ledgers.forget(of.window) }
    return verdict
  }
  private func sleep(_ ns: UInt64) throws {
    let end = nowNs() + ns
    while nowNs() < end { try check(); usleep(UInt32(min(sliceNs, end - min(end, nowNs())) / 1000)) }
  }

  /// Whether both steps are about the same field.
  func isIn(_ other: Watched) -> Bool { of.el.flatMap { el in other.of.el.map { CFEqual($0, el) } } == true }
  /// The second look at a field that showed its text at `since`, under the check of the request that asks for it. A field that is gone or gives no text is `sent`.
  func stillFilled(since: UInt64, check: @escaping () throws -> Void) throws -> Verdict {
    self.check = check
    let due = since + reachNs, now = nowNs()
    if due > now { try sleep(due - now) }
    return judge(want, before, try look(first: false), left: true) { _ in false }
  }

  private var wantsPicture: Bool {
    switch want {
    case .press, .mark: return !before.stateful && !before.asksKeys
    case .key, .hover, .drag, .draw: return true
    case .scroll: return of.web && !of.behind
    case .menu: return true // proves nothing here, but its item is judged by how the window was before the menu
    case .copy, .fill, .type, .goal, .row: return false
    }
  }

  private func look(first: Bool) throws -> Witness {
    try check()
    let all = calls.windows()
    if first {
      drawn = Set(all.map(\.id)); asleep = calls.kept(of.pid).subtracting(drawn)
      menus = all.filter { $0.pid == of.pid && $0.layer == menuLayer }.map(\.frame)
    }
    var w = first ? Witness(all, of.window, of.pid) : seen(all)
    if !all.isEmpty, w.windowThere != true { return w }
    if case .copy = want { w.clipboard = calls.clipboard() }
    let picture = wantsPicture ? Beside { [calls, of] in try calls.tiles(of.window, $0) } : nil
    readElements(&w, first: first)
    if let ended { throw ended }
    // A strong proof needs no picture.
    if !first, case .done = judge(want, before, w, left: true, proven: { _ in false }) { return w }
    if let tiles = try picture?.wait(check), first || !disturbed(w) { w.tiles = tiles }
    return w
  }

  /// A window whose element is gone is away no more, though macOS may list it for a while.
  private func seen(_ all: [Win]) -> Witness {
    var w = Witness(after: all, of.window, of.pid) { calls.isAway(of.window, of.pid) && of.el.flatMap { el in ask { calls.role(el).0 } } != .invalidUIElement }
    // One that only came into view was not opened, and a help tag comes up under a pointer that only rests. A menu that opens lies in the menu layer itself.
    w.windows?.subtract(asleep.union(all.filter { $0.layer > menuLayer }.map(\.id)))
    return w
  }
  /// The look for a window that comes late: macOS alone is asked what is drawn, and a sheet is a window there too. No menu and no help tag counts, since
  /// one can come up under a pointer that only rests.
  private func late() throws -> Witness {
    try check()
    let all = calls.windows()
    var w = seen(all)
    if w.windows != nil {
      let new = all.filter { !drawn.contains($0.id) && !asleep.contains($0.id) && $0.layer < menuLayer && ($0.pid == of.pid || isPanelOfIt($0, among: all)) }
      w.windows = before.windows.map { $0.union(new.map(\.id)) }
    }
    if let ended { throw ended }
    return w
  }
  /// An Open or Save window can be drawn by a program of macOS that is its host. The program of the step then names it as its own window with the keys, or as
  /// a sheet of that, and draws nothing in its place itself.
  private func isPanelOfIt(_ win: Win, among all: [Win]) -> Bool {
    guard let front = axElement(read(AXUIElementCreateApplication(of.pid), kAXFocusedWindowAttribute)) else { return false }
    let sheets = axElements(read(front, kAXChildrenAttribute)).filter { role($0) == kAXSheetRole }
    return ([front] + sheets).contains { el in
      guard let at = ask({ calls.frame(el) }), near(at, win.frame) else { return false }
      return !all.contains { $0.pid == of.pid && near($0.frame, at) }
    }
  }

  /// Whether the picture may show what the owner did: his pointer lights up what it goes over, and an active program looks different.
  private func disturbed(_ w: Witness) -> Bool {
    if calls.active() != active { return true }
    guard of.behind else { return false } // there his hand has ended the step already
    let now = calls.pointer()
    return now != pointer && [now, pointer].contains { p in p.map { p in [before.window, w.window].contains { $0?.contains(p) == true } } ?? true }
  }

  // MARK: through Accessibility

  /// Nil when the program is or was late, or the watch ended.
  private func ask<T>(_ f: () -> T?) -> T? {
    guard !silent, ended == nil else { return nil }
    do { try check() } catch { ended = error; return nil }
    let late = Late.count, v = f()
    silent = Late.count != late
    return silent ? nil : v
  }
  private func read(_ el: AXUIElement, _ name: String) -> AnyObject? { ask { calls.read(el, name) } }
  private func role(_ el: AXUIElement) -> String? { ask { calls.role(el).1 } }
  /// The element and what it lies in, `most` of them.
  private func up(_ el: AXUIElement, _ most: Int, until: (AXUIElement) -> Bool) -> AXUIElement? {
    var next: AXUIElement? = el
    for _ in 0..<most { guard let at = next else { break }; if until(at) { return at }; next = axElement(read(at, kAXParentAttribute)) }
    return nil
  }

  private func readElements(_ w: inout Witness, first: Bool) {
    if case .menu = want { return }
    if case .copy = want { return }
    if !first, of.behind, let window = w.window { _ = ask { calls.newest(window) } }
    if case .scroll = want {
      w.barX = barX.flatMap(place); w.barY = barY.flatMap(place)
    } else if case let .goal(goal) = want, case let .edge(edge) = goal {
      // In a web page the bar may be that of the page and not of the list inside it: there it proves something only when it moved to the end.
      w.shown = (barX ?? barY).flatMap(place).map { .number($0, min: 0, max: 1) }
      if of.web, !first, w.shown == before.shown || goal.stands(in: w.shown, before: nil, step: nil) != true { w.shown = nil }
      // The engine names the last thing at that end, and it lies in view or not. Before the step nobody has looked for it. In front there may be none to name.
      if of.web, of.behind || found != nil { w.shown = first ? nil : found.flatMap { el in of.el.flatMap { outer in ask { endShows(el, of: outer, at: edge, value: calls.read, frame: calls.frame) } } } == true ? .number(edge.place, min: 0, max: 1) : nil }
    } else if case .goal(.inView) = want {
      w.shown = found.flatMap { el in ask { liesInView(el, value: calls.read, frame: calls.frame) } }.map(Shown.inView)
    } else if case .row = want {
      w.alone = row.flatMap(isAlone)
      return
    } else if let el = of.el { readTarget(el, &w, first: first) }
    switch want {
    case .press, .mark: readKeys(&w)
    default: if wantsPicture { readKeys(&w) }
    }
  }

  private func readTarget(_ el: AXUIElement, _ w: inout Witness, first: Bool) {
    // Both are asked also when the item went with its menu.
    if before.inMenu { w.on = shows(before.name); w.lit = of.behind ? nil : litNow() }
    guard let (answer, role) = ask({ calls.role(el) }) else { return }
    if answer == .invalidUIElement {
      // From behind the owner can have closed the whole window, which macOS may list for a while: then not only the target went. No answer says neither.
      if of.behind, let frame = of.frame {
        guard let window = ask({ calls.role(frame).0 }) else { return }
        if window == .invalidUIElement { w.windowThere = false } else { w.targetThere = false }
      } else { w.targetThere = false }
    }
    guard answer == .success, let role else { return }
    w.targetThere = true
    w.stateful = statefulRoles.contains(role)
    w.asksKeys = of.behind && fieldRoles.contains(role)
    w.holds = !pressable.contains(role) && !fieldRoles.contains(role)
    w.target = ask { calls.frame(el) }
    // A page or a window can draw a menu of its own, which is in the picture. Only one with a window in the menu layer is not.
    if first, role == kAXMenuItemRole, let at = w.target { w.inMenu = menus.contains { $0.contains(CGPoint(x: at.midX, y: at.midY)) } }
    // Asked each time: a field can turn into one for passwords.
    let secret = read(el, kAXSubroleAttribute) as? String == kAXSecureTextFieldSubrole || silent
    switch want {
    case .press where w.inMenu || before.inMenu: break // the choice of an item goes as its menu closes
    case .press, .mark, .key:
      if w.stateful || role == kAXDisclosureTriangleRole { w.on = (read(el, kAXValueAttribute) as? NSNumber)?.intValue }
      if first { chosen = read(el, kAXSelectedAttribute) != nil ? el : up(el, climbMax) { self.role($0) == kAXRowRole } }
      w.selected = chosen.flatMap { boolean(read($0, kAXSelectedAttribute)) }
      w.open = boolean(read(el, kAXExpandedAttribute))
      if case .press = want, of.choosesRow, !pressable.contains(role) {
        if first { clicked = rowTaking(el) } else { w.alone = clicked.flatMap(isAlone) }
      }
      if case .mark = want, first { field = up(el, climbMax) { self.role($0).map(fieldRoles.contains) == true } }
    default: break
    }
    if secret { return }
    switch want {
    case .press, .mark, .key, .hover, .drag: w.name = [kAXTitleAttribute, kAXDescriptionAttribute].lazy.compactMap { self.read(el, $0) as? String }.first { !$0.isEmpty }
    default: break
    }
    if w.inMenu {
      popUp = up(el, climbMax) { self.role($0) == kAXPopUpButtonRole }
      w.on = shows(w.name)
    }
    switch want {
    case .fill where first: break // only what it shows afterwards counts
    case .fill: w.text = read(el, kAXValueAttribute) as? String
    case .type, .key:
      w.count = integer(read(el, kAXNumberOfCharactersAttribute))
      if w.count ?? 0 <= longText { w.text = read(el, kAXValueAttribute) as? String }
      if case .key = want { w.caret = control(el).range() }
    case .mark:
      if let field, CFEqual(field, el) || read(field, kAXSubroleAttribute) as? String != kAXSecureTextFieldSubrole { w.caret = control(field).range() }
    case .goal(.rows) where first: break // what was chosen before says nothing, and can be a whole list
    case let .goal(goal): w.step = step; w.shown = control(el).shown(for: goal)
    default: break
    }
  }
  /// Whether the pop-up button shows the item of this name, as 1 or 0. Nil: there is no such button, or it does not say.
  private func shows(_ item: String?) -> Int? {
    guard let item, let shown = popUp.flatMap({ read($0, kAXValueAttribute) as? String }) else { return nil }
    return shown == item ? 1 : 0
  }
  /// The control that the real pointer rests on.
  private func litNow() -> CGRect? {
    guard let at = calls.pointer(), let hit = ask({ calls.hit(of.pid, at) }) else { return nil }
    return up(hit, climbMax) { self.role($0).map(pressable.contains) == true }.flatMap { el in ask { calls.frame(el) } }
  }
  private func control(_ el: AXUIElement) -> Control { Control(el: el, read: read, hasSeconds: hasSeconds) }
  /// The row of something that takes no press itself.
  private func rowTaking(_ el: AXUIElement) -> ListRow? {
    var way: [(el: AXUIElement, role: String)] = []
    _ = up(el, climbMax) { at in way.append((at, role(at) ?? "")); return way.count > 1 && listRoles.contains(way.last!.role) }
    guard let row = ListRow(way), let offers = ask({ calls.actions(el) }), !offers.contains(kAXPressAction) else { return nil }
    return row
  }
  /// A list that was made anew has no longer the row that we know, so it tells nothing.
  private func isAlone(_ row: ListRow) -> Bool? {
    guard let alone = row.alone(read), alone || ask({ calls.role(row.el).0 }) != .invalidUIElement else { return nil }
    return silent ? nil : alone
  }

  /// Something in a page that WebKit does not name counts as no field, unless one that we know says that it has the keys.
  private func readKeys(_ w: inout Witness) {
    guard let keys = ask({ calls.keys() }) else { return }
    var el: AXUIElement?, unnamed = "nobody"
    switch keys {
    case let .element(e): el = e
    case .page: unnamed = "page"; el = [of.el, of.entered].compactMap { $0 }.first { boolean(read($0, kAXFocusedAttribute)) == true }
    case .nobody: break
    case .unknown: return
    }
    guard !silent else { return }
    guard let el else { w.keys = unnamed; w.keysInField = false; w.targetHasKeys = false; return }
    w.keys = AnyHashable(el)
    guard let role = role(el) else { return }
    w.keysInField = fieldRoles.contains(role)
    if w.keysInField == true { w.keysFrame = ask { calls.frame(el) } }
    if case .mark = want {
      w.keysFrame = w.keysFrame ?? ask { calls.frame(el) }
      w.targetHasKeys = field == nil && w.keysInField == true && of.el.flatMap { target in up(el, climbMax) { CFEqual($0, target) } } != nil
    } else if let target = of.el, self.role(target).map(fieldRoles.contains) == true { w.targetHasKeys = up(el, climbMax) { CFEqual($0, target) } != nil }
  }

  // MARK: scroll bars

  private func bar(_ name: String, _ el: AXUIElement) -> AXUIElement? {
    var found: AXUIElement?
    _ = up(el, 200) { area in // as `rolesUp`
      guard role(area) == kAXScrollAreaRole, let bar = axElement(read(area, name)), !of.behind || ask({ calls.settable(bar, kAXValueAttribute) }) == true else { return false }
      found = bar
      return true
    }
    return found
  }
  private func place(_ bar: AXUIElement) -> Double? { (read(bar, kAXValueAttribute) as? Double).flatMap { (0...1).contains($0) ? $0 : nil } }
}
