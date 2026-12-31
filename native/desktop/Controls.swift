// Text and controls: marks text, sets sliders, steppers and dates, picks rows or the value of a pop-up, chooses a menu item. The same in front and
// behind; in front the pointer helps out where a program ignores what is written. What a program answers to a write is never taken as proof.
import AppKit
import Carbon.HIToolbox

/// The pointer, for a control in front. `wheel`: over the place that was judged, in points.
enum Hand { case mark(from: CGPoint, to: CGPoint), drag(from: CGPoint, to: CGPoint), clicks([CGPoint]), wheel(dx: Double, dy: Double) }

let listRoles: Set<String> = [kAXTableRole, kAXOutlineRole, kAXListRole]
let popUpRoles: Set<String> = [kAXPopUpButtonRole, kAXMenuButtonRole]
let dateRoles: Set<String> = ["AXDateField", "AXTimeField", "AXDateTimeArea"]
let numberRoles: Set<String> = [kAXSliderRole, kAXIncrementorRole]

/// Which of an element and what it lies in, innermost first, the act is about. Nil: the element itself.
func controlAt(_ roles: [String], for goal: Goal) -> Int? {
  switch goal {
  case .value(.moment): return roles.firstIndex(where: dateRoles.contains)
  case .value: return roles.firstIndex(where: numberRoles.contains)
  case .rows: return roles.firstIndex { listRoles.contains($0) || popUpRoles.contains($0) }
  case .marked, .edge, .inView: return nil
  }
}

/// How long a search for rows may take, and how long it still looks for a second one of the same name.
private let searchNs: UInt64 = 6_000_000_000, secondNs: UInt64 = 300_000_000
/// From how many rows on a name is first looked for where the order of the names puts it.
private let longList = 200
/// How long a menu may take to come up.
private let opensNs: UInt64 = 1_000_000_000
/// How often a control is moved on by one step.
private let stepsMax = 100
/// How often the knob of a slider in Control Centre is dragged.
private let dragsMax = 2
/// How many years a date on a page may be moved, and how often a part of it is brought closer. WebKit starts an empty year at 1, and 2000 steps take it
/// half a second.
private let dateStepsMax = 3_000, roundsMax = 3
/// Of more years than this so many go at once before the part is asked where it stands.
private let yearsAtOnce = 100
/// How long a typed digit may take to show, or to send the keyboard on to the next part.
private let digitNs: UInt64 = 120_000_000
/// The same in all, for a digit that should show and has not by then.
private let lateDigitNs: UInt64 = 400_000_000
/// The last day that every month has.
private let everyMonthHas = 28
/// A day that never was: while a date shows it, the page holds the field for empty.
private let noDay = Moment(month: 2, day: 30)
/// The time WebKit gives for a field whose time still has an empty part.
private let standIn = (hour: 12, minute: 30)
/// Of more selected rows the names are not read: nobody can ask for that many.
private let shownRowsMax = 60

// MARK: reading

/// A part of a date. `half`: before or after noon.
enum DatePart { case year, month, day, hour, hourOf12, minute, second, half }

/// Which part each one is, by its range alone: never by a word, which would be in the language of the Mac. Nil when that does not tell.
func dateParts(_ ranges: [(min: Double, max: Double)]) -> [DatePart]? {
  let sixty = ranges.map { $0.min == 0 && $0.max == 59 }
  var out: [DatePart] = []
  for (i, r) in ranges.enumerated() {
    if sixty[i] { out.append(out.contains(.minute) ? .second : .minute) }
    else if r.max >= 1_000 { out.append(.year) }
    else if r.min == 1, (28...31).contains(r.max) { out.append(.day) }
    else if (r.min == 0 && r.max == 23) || (r.min == 1 && r.max == 24) { out.append(.hour) }
    // A month and an hour of twelve look alike, but only an hour has the minutes right after it.
    else if r.min == 1 && r.max == 12 || r.min == 0 && r.max == 11 { out.append(sixty.dropFirst(i + 1).first == true ? .hourOf12 : .month) }
    else if r.max - r.min == 1 { out.append(.half) }
    else { return nil }
  }
  return Set(out).count == out.count && !out.isEmpty && out.contains(.hourOf12) == out.contains(.half) ? out : nil
}

/// Dates are written as in "2026-12-31", whatever calendar the owner uses.
private let calendar: Calendar = { var c = Calendar(identifier: .gregorian); c.timeZone = .current; return c }()

/// The parts of a date in WebKit say that they go from about -3.4e38 to 3.4e38.
private let noRange = 1e30
private extension DatePart {
  var range: (min: Double, max: Double) {
    switch self {
    case .year: return (1, 9_999)
    case .month, .hourOf12: return (1, 12)
    case .day: return (1, 31)
    case .hour: return (0, 23)
    case .minute, .second: return (0, 59)
    case .half: return (0, 1)
    }
  }
}
/// Which part of a date or time in WebKit is which, where no range tells: by the date the whole field gives, else by the order this Mac writes dates in.
/// `says`: each part in words; only the half of a day is no number there. An empty part is 0, an empty half -1.
func pageParts(_ now: [Double?], says: [String], date: Date?, locale: Locale = .current) -> [DatePart]? {
  func time(_ at: Range<Int>) -> [DatePart]? {
    guard let last = at.last, (2...4).contains(at.count) else { return nil }
    let half = now[last] == -1 || !says[last].isEmpty && Double(says[last]) == nil && now[last].map { (0...1).contains($0) } == true
    let all: [DatePart] = [half ? .hourOf12 : .hour, .minute, .second].prefix(at.count - (half ? 1 : 0)) + (half ? [.half] : [])
    return all.count == at.count ? all : nil
  }
  func day() -> [DatePart] {
    let order = (DateFormatter.dateFormat(fromTemplate: "yMd", options: 0, locale: locale) ?? "").compactMap { ["y": DatePart.year, "M": .month, "d": .day][$0] }.reduce(into: [DatePart]()) { if !$0.contains($1) { $0.append($1) } }
    let usual: [DatePart] = order.count == 3 ? order : [.year, .month, .day]
    guard let date else { return usual }
    let c = calendar.dateComponents([.year, .month, .day], from: date), have: [DatePart: Int?] = [.year: c.year, .month: c.month, .day: c.day]
    let orders: [[DatePart]] = [usual, [.day, .month, .year], [.month, .day, .year], [.year, .month, .day]]
    return orders.first { zip($0, now).allSatisfy { kind, n in have[kind]!.map(Double.init) == n } } ?? usual
  }
  guard now.count > 2 else { return time(now.indices) }
  if now.count > 4 { return time(3..<now.count).map { day() + $0 } }
  // A time alone lies on the first day there is.
  let isTime = now.count == 4 || time(now.indices)?.last == .half || date.map { calendar.dateComponents([.year], from: $0).year == 1970 } == true && !now.contains(1970)
  return isTime ? time(now.indices) : day()
}

/// One control as it can be read now. The engine and the judge read it the same way.
struct Control {
  /// `bySteps`: of a page of WebKit, where a part only goes up and down by one.
  typealias Part = (kind: DatePart, el: AXUIElement, now: Double?, min: Double, max: Double, bySteps: Bool)
  let el: AXUIElement, read: (AXUIElement, _ attribute: String) -> AnyObject?
  /// Somebody made sure that the seconds are filled. Only then is a time that is also WebKit's stand-in told as one.
  var hasSeconds = false

  func shown(for goal: Goal) -> Shown? {
    switch goal {
    case .value(.moment): return moment().map(Shown.moment)
    case .value: return amount().map { .number($0.now, min: $0.min, max: $0.max) }
    case .marked:
      guard let text = read(el, kAXValueAttribute) as? String, let at = range() else { return nil }
      return .marked(text: text, at)
    case .rows:
      if popUpRoles.contains(role(el)) { return value().map { .rows([[$0]]) } }
      guard let rows = chosen() else { return nil }
      return .rows(rows.count > shownRowsMax ? rows.map { _ in [] } : rows.map(names))
    case .edge, .inView: return nil // no control shows it: Witness.swift reads the scroll bar and what was found
    }
  }

  func role(_ el: AXUIElement) -> String { string(el, kAXRoleAttribute) }
  func kids(_ el: AXUIElement) -> [AXUIElement] { axElements(read(el, kAXChildrenAttribute)) }
  func string(_ el: AXUIElement, _ name: String) -> String { read(el, name) as? String ?? "" }
  /// What a pop-up shows.
  func value() -> String? { [kAXValueAttribute, kAXTitleAttribute].lazy.map { tidy(string(el, $0)) }.first { !$0.isEmpty } }
  func range() -> NSRange? {
    var r = CFRange()
    guard let v = read(el, kAXSelectedTextRangeAttribute), CFGetTypeID(v) == AXValueGetTypeID(), AXValueGetValue(v as! AXValue, .cfRange, &r) else { return nil }
    return NSRange(location: r.location, length: r.length)
  }

  // Numbers and dates

  private func double(_ el: AXUIElement, _ name: String) -> Double? {
    let v = read(el, name)
    return number(v) ?? (v as? String).flatMap(Double.init)
  }
  func amount() -> (now: Double, min: Double?, max: Double?)? { double(el, kAXValueAttribute).map { ($0, double(el, kAXMinValueAttribute), double(el, kAXMaxValueAttribute)) } }

  func moment() -> Moment? {
    let v = read(el, kAXValueAttribute)
    var ofPage: [Part]?
    if let date = v as? Date {
      ofPage = parts().flatMap { $0.contains(where: \.bySteps) ? $0 : nil }
      if ofPage == nil {
        let c = calendar.dateComponents([.year, .month, .day, .hour, .minute], from: date)
        return Moment(year: c.year, month: c.month, day: c.day, hour: c.hour, minute: c.minute)
      }
    }
    if let s = v as? String, case let .moment(m)? = Setting(s.prefix(16).replacingOccurrences(of: "T", with: " ")) { return m } // as a page keeps it
    // WebKit gives today for a date that is still empty; its parts do not.
    guard let parts = ofPage ?? parts() else { return nil }
    func now(_ kind: DatePart) -> Int? { parts.first { $0.kind == kind }?.now.flatMap { Int(exactly: $0) } }
    var out = Moment(year: now(.year), month: now(.month), day: now(.day), hour: now(.hour), minute: now(.minute))
    if let hour = now(.hourOf12), let half = parts.first(where: { $0.kind == .half }), let side = half.now { out.hour = hour % 12 + (side == half.max ? 12 : 0) }
    if parts.contains(where: { $0.kind == .second && $0.now == nil }) { out.hour = nil; out.minute = nil } // no time yet, whatever the others say
    return out
  }
  /// The parts of a date that has no value of its own to write. `now` is nil while a part is empty.
  func parts() -> [Part]? {
    var left = Array(kids(el).reversed()), found: [(el: AXUIElement, now: Double?, min: Double, max: Double)] = [], seen = 0
    while let next = left.popLast(), seen < 40 {
      seen += 1
      if let min = double(next, kAXMinValueAttribute), let max = double(next, kAXMaxValueAttribute), max > min {
        found.append((next, double(next, kAXValueAttribute).flatMap { (min...max).contains($0) ? $0 : nil }, min, max))
      } else { left += kids(next).reversed() }
    }
    if !found.isEmpty, found.allSatisfy({ $0.min < -noRange && $0.max > noRange }) {
      let date = read(el, kAXValueAttribute) as? Date
      let kinds = pageParts(found.map(\.now), says: found.map { string($0.el, kAXValueDescriptionAttribute) }, date: date)
      // An empty hour, minute or second says 0, as one at 0 does. Only the time of the whole tells: while a part is empty it is the stand-in. So
      // the seconds may be the empty ones as soon as any part differs from it, and at the stand-in itself nobody can tell; to fill one that is not does no harm.
      let c = date.map { calendar.dateComponents([.hour, .minute, .second], from: $0) }
      func isWhole(_ kinds: [DatePart]) -> Bool {
        func at(_ kind: DatePart) -> Int? { kinds.firstIndex(of: kind).flatMap { found[$0].now }.flatMap { Int(exactly: $0) } }
        if !hasSeconds, c?.hour == standIn.hour, c?.minute == standIn.minute { return false }
        return c?.second == 0 && c?.minute == at(.minute) && c?.hour == at(.hour) ?? at(.hourOf12).map { $0 % 12 + (at(.half) == 1 ? 12 : 0) }
      }
      return kinds.map { kinds in zip(kinds, found).map { kind, part in
        let (min, max) = kind.range
        let empty = part.now == 0 && (kind == .hour && c?.hour != 0 || kind == .minute && c?.minute != 0 || kind == .second && !isWhole(kinds))
        return (kind, part.el, part.now.flatMap { (min...max).contains($0) && !empty ? $0 : nil }, min, max, true)
      } }
    }
    return dateParts(found.map { ($0.min, $0.max) }).map { zip($0, found).map { ($0, $1.el, $1.now, $1.min, $1.max, false) } }
  }

  // Rows

  func rows(_ attributes: [String]) -> [AXUIElement] { attributes.lazy.map { axElements(read(el, $0)) }.first { !$0.isEmpty } ?? [] }
  func chosen() -> [AXUIElement]? { [kAXSelectedRowsAttribute, kAXSelectedChildrenAttribute].lazy.compactMap { read(el, $0) as? [AnyObject] }.first.map { $0.compactMap { axElement($0) } } }
  private func text(_ el: AXUIElement) -> (text: String, attribute: String)? {
    let isText = [kAXStaticTextRole, kAXTextFieldRole].contains(role(el))
    if isText, string(el, kAXSubroleAttribute) == kAXSecureTextFieldSubrole { return nil }
    return (isText ? [kAXValueAttribute] : [kAXTitleAttribute, kAXDescriptionAttribute]).lazy.map { (tidy(string(el, $0)), $0) }.first { !$0.0.isEmpty }
  }
  private func words(_ row: AXUIElement, while more: ([RowWords]) -> Bool) -> [RowWords] {
    rowWords(row, while: { $0.count < rowWordsMax && more($0) }) { el in
      if let (text, attribute) = text(el) { return (role(el), .says(text, attribute: attribute)) }
      return ("", .holds(kids(el)))
    }
  }
  /// Its first text; the description of a picture only when there is nothing else.
  func firstWords(_ row: AXUIElement) -> RowWords? {
    let all = words(row) { $0.last?.picture != false }
    return all.first { !$0.picture } ?? all.first
  }
  /// What a row may be called, as `Element.called` has it.
  func names(_ row: AXUIElement) -> [String] { rowNames(words(row) { _ in true }) }

  // Menus

  /// Nil: there is no menu, not even an empty one.
  func menu(of el: AXUIElement) -> [AXUIElement]? {
    let menus = kids(el).filter { role($0) == kAXMenuRole }
    return menus.isEmpty ? nil : menus.flatMap(kids)
  }
}

/// The row that an element is or lies in, and its list.
struct ListRow {
  let el: AXUIElement, list: AXUIElement
  /// False: an entry of a list that has other things than rows.
  let isRow: Bool
  /// `up`: the element and what it lies in, innermost first.
  init?(_ up: [(el: AXUIElement, role: String)]) {
    guard let row = up.firstIndex(where: { $0.role == kAXRowRole }) ?? up.indices.dropFirst().first(where: { up[$0].role == kAXListRole }).map({ $0 - 1 }),
          let list = up[row...].dropFirst().first(where: { listRoles.contains($0.role) }) else { return nil }
    el = up[row].el; self.list = list.el; isRow = up[row].role == kAXRowRole
  }
  /// Whether it is the only one chosen. Nil: the list does not say.
  func alone(_ read: @escaping (AXUIElement, String) -> AnyObject?) -> Bool? { Control(el: list, read: read).chosen().map { Set($0) == [el] } }
}

/// How a step goes to this element: a number for a text field, or for a stepper that is one, goes in as text and is read back as text. One out of the
/// field's range stays as it is and is refused with it.
func asSent(_ act: Act, to aim: Aim, read: @escaping (AXUIElement, String) -> AnyObject?) throws -> Act {
  guard act.verb == .set, case let .value(.number(want))? = act.goal else { return act }
  let control = Control(el: aim.el, read: read)
  func isStepperField() throws -> Bool { try answered { read(aim.el, kAXNumberOfCharactersAttribute) != nil && number(read(aim.el, kAXValueAttribute)) == nil } }
  guard try fieldRoles.contains(aim.role) || (aim.role == kAXIncrementorRole && isStepperField()) else { return act }
  if let (_, min, max) = try answered({ control.amount() }), let min, let max, max > min, !(min...max).contains(want) { return act }
  return try Act(act.raw.merging(["verb": "fill", "text": act.raw["value"] ?? ""]) { $1 })
}

/// At most 8 names to choose from instead: those that hold the wanted one, or lie in it, first.
private func nearNames(_ want: String, _ all: [String], kind: Kind) -> [Json] {
  let want = want.lowercased(), named = all.filter { !$0.isEmpty }
  func close(_ s: String) -> Bool { let s = s.lowercased(); return s.contains(want) || want.contains(s) }
  return (named.filter(close) + named.filter { !close($0) }).prefix(8).map { ["kind": kind.rawValue, "name": clean($0)] }
}
private func onlyOne<T>(_ hits: [T], of want: String, _ all: [String], kind: Kind) throws -> T {
  guard let hit = hits.first else { throw Refused(.notFound, "Nothing there has this name.", near: nearNames(want, all, kind: kind)) }
  guard hits.count == 1 else { throw Refused(.ambiguous, "More than one has this name.") }
  return hit
}

/// Where a menu path leads. `depth`: how many of its parts were found; fewer than all when an item on the way is off, or has a menu that is filled only once it opens.
struct MenuHit { let el: AXUIElement, title: String, enabled: Bool, depth: Int, ofMacOS: Bool }

/// Only reads: no menu opens. A last part that ends in dots means how the title begins.
func menuItem(_ path: [String], in bar: AXUIElement, read: @escaping (AXUIElement, String) -> AnyObject?) throws -> MenuHit {
  let c = Control(el: bar, read: read)
  var items = c.kids(bar), hit: MenuHit?
  let apple = items.first
  for (i, part) in path.enumerated() {
    let titles = items.map { tidy(c.string($0, kAXTitleAttribute)) }, want = tidy(part)
    var fit = items.indices.filter { titles[$0] == want }
    if fit.isEmpty, i == path.count - 1, want.hasSuffix("...") {
      let start = want.dropLast(3).trimmingCharacters(in: .whitespaces)
      fit = items.indices.filter { !start.isEmpty && titles[$0].hasPrefix(start) }
    }
    let at = try onlyOne(fit, of: want, titles, kind: .menu), enabled = boolean(read(items[at], kAXEnabledAttribute)) != false
    let found = MenuHit(el: items[at], title: c.string(items[at], kAXTitleAttribute), enabled: enabled, depth: i + 1, ofMacOS: hit?.ofMacOS ?? (apple.map { CFEqual($0, items[at]) } == true))
    guard enabled, i < path.count - 1 else { return found }
    guard let next = c.menu(of: found.el) else { throw Refused(.notFound, "This menu item has no menu of its own.", near: []) }
    if next.isEmpty { return found }
    hit = found; items = next
  }
  throw bad("The menu path is empty.")
}

// MARK: acting

private let isOff = Refused(.disabled, "This menu item is switched off now.")
private let noDateBehind = Refused(.notFound, "A date on a web page cannot be set from behind. Leave out --behind.")

extension BehindEngine {
  func reach(_ goal: Goal, _ aim: Aim, _ still: () throws -> Void, _ deadlineNs: UInt64) throws -> Bool {
    switch goal {
    case let .marked(mark): return try self.mark(mark, aim, still, deadlineNs)
    case let .value(.moment(want)): return try set(want, aim, still, deadlineNs)
    case let .value(to): return try set(to, aim, still, deadlineNs)
    case let .rows(names): return try popUpRoles.contains(aim.role) ? pickValue(names, aim, still, deadlineNs) : pick(names, aim, still, deadlineNs)
    case .edge, .inView: throw Refused(.helper, "This is a scroll, not a control.")
    }
  }

  private func control(_ aim: Aim) -> Control { Control(el: aim.el, read: calls.read, hasSeconds: hasSeconds) }
  /// Whether the pointer may try: only in front, where `aim` has a hand.
  func byHand(_ move: Hand, _ aim: Aim) throws {
    guard let hand = aim.hand else { return }
    do { try hand(move); began = true } catch let e as Refused { began = began || e.began; throw e }
  }

  // MARK: text

  private func mark(_ mark: Mark, _ aim: Aim, _ still: () throws -> Void, _ deadlineNs: UInt64) throws -> Bool {
    let field = control(aim), late = Refused(.helper, "The program did not let the field have the keyboard, so nothing was marked.")
    guard try answered({ field.string(aim.el, kAXSubroleAttribute) }) != kAXSecureTextFieldSubrole else { throw Refused(.secure, "This is a password field.") }
    try still()
    guard let text = try answered({ value(aim.el) }) else { throw Refused(.notFound, "The text of this field cannot be read.") }
    let want: NSRange
    switch mark.find(in: text) {
    case let .at(range): want = range
    case .none: throw Refused(.notFound, "This text is not in the field, or not that often.")
    case .several: throw Refused(.ambiguous, "This text is in the field more than once. Say which one by its number.")
    }
    var entered = hasKeys(aim)
    if !entered {
      do { entered = try enter(aim, still, deadlineNs) } catch let e as Refused where e.code == .notFound && aim.hand != nil {} // a click gives it the keyboard too
      guard entered || aim.hand != nil else { throw late }
    }
    try still() // it can turn into a password field once it has the focus
    var isRead = false
    func stands() -> Bool {
      if aim.web { calls.fresh(aim.pid, aim.el) }
      let now = field.range()
      isRead = isRead || now != nil
      return now == want
    }
    if entered {
      let range = try axRange(CFRange(location: want.location, length: want.length))
      guard try left(deadlineNs, { calls.set(aim.el, kAXSelectedTextRangeAttribute, range) }) else { return false }
      if try comes(deadlineNs, stands) || !isRead { return true } // what cannot be read is for the judge to say
    }
    guard aim.hand != nil else { throw Refused(.helper, "The program does not let text be marked from behind. Run it without --behind.") }
    guard let ends = points(of: want, in: text, aim) else { throw Refused(.helper, "The program does not let this text be marked.") }
    try byHand(.mark(from: ends.from, to: ends.to), aim)
    _ = try comes(deadlineNs, stands)
    return true
  }

  /// Between which points the text lies on the screen; for a caret both are the same.
  private func points(of range: NSRange, in text: String, _ aim: Aim) -> (from: CGPoint, to: CGPoint)? {
    let whole = text as NSString
    func box(_ at: Int) -> CGRect? {
      guard at >= 0, at < whole.length else { return nil }
      let one = whole.rangeOfComposedCharacterSequence(at: at)
      return calls.bounds(aim.el, CFRange(location: one.location, length: one.length)).flatMap { $0.width > 0 && $0.height > 0 ? $0 : nil }
    }
    let end = NSMaxRange(range), last = box(end - 1)
    guard let from = box(range.location).map({ CGPoint(x: $0.minX, y: $0.midY) }) ?? last.map({ CGPoint(x: $0.maxX, y: $0.midY) }) else { return nil }
    guard range.length > 0 else { return (from, from) }
    return last.map { (from, CGPoint(x: $0.maxX, y: $0.midY)) }
  }

  // MARK: numbers

  private func set(_ to: Setting, _ aim: Aim, _ still: () throws -> Void, _ deadlineNs: UInt64) throws -> Bool {
    let control = control(aim)
    guard let (first, min, max) = try answered({ control.amount() }) else { throw Refused(.notFound, "This is nothing that shows a number to set.") }
    guard let want = to.number(min: min, max: max) else { throw bad("This control does not say its range, so give a number instead of a percentage.") }
    if let min, let max, max > min, want < min || want > max { throw bad("This control goes from \(plain(min)) to \(plain(max)).") }
    var now = first
    func reads(_ fits: (Double) -> Bool) throws -> Bool { try comes(deadlineNs) { now = control.amount()?.now ?? now; return fits(now) } }
    if sameNumber(now, want) { return true }
    // What is written into a slider of Control Centre moves its knob and nothing else, and no number read afterwards tells.
    if aim.role == kAXSliderRole, try answered({ isOfMenuBar(climb(aim.el).last?.el ?? aim.el) }) {
      guard aim.hand != nil else { throw Refused(.helper, "The program does not let this slider be set from behind. Run it without --behind.") }
      return try slide(control, now: first, want: want, min: min, max: max, aim, deadlineNs)
    }

    guard let settable = calls.settable(aim.el, kAXValueAttribute) else { throw noAnswer }
    if settable {
      try still()
      guard try left(deadlineNs, { calls.set(aim.el, kAXValueAttribute, NSNumber(value: want)) }) else { return false }
      if try reads({ sameNumber($0, want) }) { return true }
    }
    guard let offered = calls.actions(aim.el) else { throw noAnswer }
    if offered.contains(kAXIncrementAction), offered.contains(kAXDecrementAction) {
      for _ in 0..<stepsMax {
        let was = now, up = want > was
        func move(_ up: Bool) throws -> Bool {
          try still()
          let from = now
          guard try left(deadlineNs, { calls.act(aim.el, up ? kAXIncrementAction : kAXDecrementAction) }) else { return false }
          return try reads { !sameNumber($0, from) }
        }
        guard try move(up) else { break }
        step = abs(now - was)
        if sameNumber(now, want) { return true }
        if (now > want) == up { // past it: the nearer one of the two is as close as it gets
          if abs(now - want) > abs(was - want) { _ = try move(!up) }
          return true
        }
        if abs(now - want) > abs(was - want) { return true } // the wrong way
      }
    }
    if let min, let max, max > min, let way = track(control, now: now, want: want, min: min, max: max, aim) {
      let was = now
      try byHand(.drag(from: way.from, to: way.to), aim)
      if try reads({ !sameNumber($0, was) }) { step = (max - min) / Double(way.length) * 2 } // it follows the pointer, which goes by whole points
    }
    return true
  }
  /// Only by the pointer, as a person does it, and never by a write. A second drag puts right what the first one missed by more than a point.
  private func slide(_ control: Control, now first: Double, want: Double, min: Double?, max: Double?, _ aim: Aim, _ deadlineNs: UInt64) throws -> Bool {
    var now = first, seen: (at: CGPoint, length: CGFloat)?
    for _ in 0..<dragsMax {
      guard let min, let max, max > min, let all = calls.frame(aim.el), let way = track(control, now: now, want: want, min: min, max: max, aim, seen: seen) else {
        if began { return true } // the judge says what it shows now
        throw Refused(.notFound, "This slider does not say where its knob is, so it cannot be set.")
      }
      let near = (max - min) / Double(way.length) * 1.01, was = now // a whole point still counts
      func fits() -> Bool { now = control.amount()?.now ?? now; return abs(now - want) < near }
      step = near
      if fits() { return true }
      // The end of a slider without a knob of its own is no longer in it.
      let inside = all.insetBy(dx: 1, dy: 1), from = CGPoint(x: Swift.min(Swift.max(way.from.x, inside.minX), inside.maxX), y: Swift.min(Swift.max(way.from.y, inside.minY), inside.maxY))
      try byHand(.drag(from: from, to: way.to), aim)
      // The number can still be on its way past the goal.
      if try comes(deadlineNs, fits) { try pause(standsMs, deadlineNs); if fits() { return true } }
      // How far it went tells how long the way of the knob really is, which is less than the whole slider.
      let part = (now - was) / (want - was)
      seen = part > 0 ? (way.to, Swift.min(way.length / CGFloat(part), Swift.max(all.width, all.height))) : nil
    }
    return true
  }
  private func plain(_ n: Double) -> String { Int(exactly: n).map(String.init) ?? String(n) }
  /// From where to where the knob goes; nil when the pointer cannot help. `seen`: where a drag left the knob, and how long its way was then.
  private func track(_ control: Control, now: Double, want: Double, min: Double, max: Double, _ aim: Aim, seen: (at: CGPoint, length: CGFloat)? = nil) -> (from: CGPoint, to: CGPoint, length: CGFloat)? {
    guard aim.hand != nil, aim.role == kAXSliderRole, let all = calls.frame(aim.el) else { return nil }
    let knob = control.kids(aim.el).first { control.role($0) == kAXValueIndicatorRole }.flatMap(calls.frame)
    let upright = control.string(aim.el, kAXOrientationAttribute) == kAXVerticalOrientationValue || all.height > all.width * 2
    let length = seen?.length ?? (upright ? all.height - (knob?.height ?? 0) : all.width - (knob?.width ?? 0))
    guard length > 1 else { return nil }
    func at(_ n: Double) -> CGPoint {
      let part = CGFloat((n - min) / (max - min)) - 0.5
      return upright ? CGPoint(x: all.midX, y: all.midY - part * length) : CGPoint(x: all.midX + part * length, y: all.midY)
    }
    let from = knob.map { CGPoint(x: $0.midX, y: $0.midY) } ?? seen?.at ?? at(now), a = at(now), b = at(want)
    return (from, CGPoint(x: from.x + b.x - a.x, y: from.y + b.y - a.y), length)
  }

  // MARK: dates

  private func set(_ want: Moment, _ aim: Aim, _ still: () throws -> Void, _ deadlineNs: UInt64) throws -> Bool {
    func stands() -> Bool { control(aim).moment().map(want.stands) == true }
    if try answered(stands) { return true }
    let old = try answered { calls.read(aim.el, kAXValueAttribute) }
    guard let settable = calls.settable(aim.el, kAXValueAttribute) else { throw noAnswer }
    if settable, let value = try written(want, over: old, aim) {
      try still()
      guard try left(deadlineNs, { calls.set(aim.el, kAXValueAttribute, value) }) else { return false }
      if try comes(deadlineNs, stands) { return true }
    }
    guard let parts = try answered({ control(aim).parts() }) else {
      if began { return true } // the judge says what it shows now
      throw Refused(.notFound, "This is no date or time that can be set.")
    }
    let kinds = Set(parts.map(\.kind)), hours = kinds.contains(.hour) || kinds.contains(.hourOf12)
    guard want.year == nil || kinds.isSuperset(of: [.year, .month, .day]), want.hour == nil || (hours && kinds.contains(.minute)) else { throw bad("This field does not have all parts of that date or time.") }
    if parts.contains(where: \.bySteps) {
      guard years(want, parts) <= dateStepsMax else { throw bad("This date is too far from the one that is there. Click it and type it.") }
      try withFocus(aim, still, deadlineNs) { focus in
        func go(_ parts: [Control.Part]) throws -> Bool {
          func step(_ to: Int?, _ part: Control.Part) throws -> Bool { try move(to, part, aim, still, deadlineNs, focus: { try focus(part.el) }) }
          func step(_ part: Control.Part) throws -> Bool {
            guard part.kind == .second, want.hour == standIn.hour, want.minute == standIn.minute else { return try step(shows(want, part), part) }
            // This time reads the same with empty seconds. What was seen at 0 is filled, and so is what went to 1 and back.
            if part.now == 0 { hasSeconds = true }
            guard part.now == nil else { return true }
            func reads(_ n: Double) -> Bool { number(calls.read(part.el, kAXValueAttribute)) == n }
            guard try step(1, part) else { return false }
            guard reads(1) else { return true }
            var filled = part
            filled.now = 1
            guard try step(0, filled) else { return false }
            hasSeconds = reads(0)
            return true
          }
          let days = parts.filter { [.year, .month, .day].contains($0.kind) }
          var order = parts
          if days.allSatisfy({ $0.now != nil }) {
            // The page hears of each step, and holds the field for empty at a day that never was. So month and year move while the day is one that every month has.
            if let day = days.first(where: { $0.kind == .day }), let to = want.day, days.contains(where: { $0.kind != .day && $0.now != shows(want, $0).map(Double.init) }) {
              guard try step(min(to, everyMonthHas), day) else { return false }
              order = parts.filter { $0.kind != .day } + [day]
            }
          } else if years(want, parts) > yearsAtOnce {
            // It hears nothing while a part is empty, so a long way goes first. Where only the year is, that is over at its first step: such a day keeps it empty.
            let rest = days.filter { $0.kind != .year }
            if rest.allSatisfy({ $0.now != nil }) {
              for part in rest.sorted(by: { a, _ in a.kind == .day }) { guard try step(shows(noDay, part), part) else { return false } }
            }
            order = parts.filter { $0.kind == .year } + parts.filter { $0.kind != .year }
          }
          for part in order { guard try step(part) else { return false } }
          return true
        }
        // Day and month may have changed places in the first round: what the field gives tells them apart then.
        if try go(parts), try !comes(deadlineNs, stands) { _ = try go(control(aim).parts() ?? parts) }
      }
      _ = try comes(deadlineNs, stands)
      return true
    }
    guard aim.hand != nil || !aim.web else { throw noDateBehind }
    for part in parts { guard try type(want, into: part, aim, still, deadlineNs) else { return true } } // what it shows then is told
    _ = try comes(deadlineNs, stands)
    return true
  }
  /// A date keeps what was not asked for; a page takes a text of its own kind.
  private func written(_ want: Moment, over old: AnyObject?, _ aim: Aim) throws -> CFTypeRef? {
    if let date = old as? Date {
      var c = calendar.dateComponents([.year, .month, .day, .hour, .minute, .second], from: date)
      c.year = want.year ?? c.year; c.month = want.month ?? c.month; c.day = want.day ?? c.day
      if want.hour != nil { c.hour = want.hour; c.minute = want.minute; c.second = 0 }
      guard let new = calendar.date(from: c) else { throw bad("There is no such time on this Mac.") }
      return new as CFDate
    }
    guard old is String, dateRoles.contains(aim.role) else { return nil }
    let day = want.year.map { String(format: "%04d-%02d-%02d", $0, want.month ?? 1, want.day ?? 1) }, time = want.hour.map { String(format: "%02d:%02d", $0, want.minute ?? 0) }
    return [day, time].compactMap { $0 }.joined(separator: "T") as CFString
  }
  /// How far the year has to go; one that is empty starts at 1.
  private func years(_ want: Moment, _ parts: [Control.Part]) -> Int {
    guard let to = want.year, let year = parts.first(where: { $0.kind == .year }) else { return 0 }
    return abs(to - Int(year.now ?? 0))
  }
  /// What a part has to show.
  private func shows(_ want: Moment, _ part: Control.Part) -> Int? {
    switch part.kind {
    case .year: return want.year
    case .month: return want.month.map { $0 - (part.min == 0 ? 1 : 0) }
    case .day: return want.day
    case .hour: return want.hour.map { $0 == 0 && part.min == 1 ? 24 : $0 }
    case .hourOf12: return want.hour.map { $0 % 12 == 0 && part.min == 1 ? 12 : $0 % 12 }
    case .minute: return want.minute
    case .half: return want.hour.map { Int($0 < 12 ? part.min : part.max) }
    case .second: return want.hour != nil && part.now == nil ? 0 : nil // a page takes no time without them; those that are there stay
    }
  }
  /// WebKit tells the page `input` only while a part of the field has the focus, and `change` once it leaves, as with a person. So each part that
  /// `steps` changes gets it, if it takes it, and afterwards it goes back to where it was in the page. Nothing comes to the front.
  /// `focus` comes before each single step: a part that had it and lost it to the page gets it once more. False: the page took it again, and would not
  /// hear of another step.
  private func withFocus(_ aim: Aim, _ still: () throws -> Void, _ deadlineNs: UInt64, _ steps: (_ focus: (AXUIElement) throws -> Bool) throws -> Void) throws {
    guard aim.web else { return try steps { _ in true } }
    // `given`, `held` and `again` are of the part whose turn it is; a part can have more than one turn.
    var at: AXUIElement?, old: AXUIElement?, turn: AXUIElement?, given = false, held = false, again = false
    func has(_ part: AXUIElement) -> Bool { boolean(calls.read(part, kAXFocusedAttribute)) == true }
    func set(_ el: AXUIElement, _ on: Bool, _ still: () throws -> Void) throws -> AXError { try still(); return try out(deadlineNs) { calls.set(el, kAXFocusedAttribute, on as CFBoolean) } }
    func giveBack() throws {
      guard let at else { return }
      if let old { if CFEqual(old, aim.el) || lies(old, in: aim.el) { return }; if try set(old, true, still) == .success { return } }
      _ = try set(at, false, still)
    }
    do {
      try withoutActuallyEscaping(still) { still in
        try steps { part in
          if at == nil { old = focusedElsewhere(aim) }
          if turn != part { (turn, given, held, again) = (part, false, false, false) }
          if has(part) { at = at ?? part; held = true; return true }
          let lost = held
          guard lost ? !again : !given else { return !lost } // one that never took it is stepped all the same
          if lost { again = true } else { given = true }
          if try set(part, true, still) == .success { at = part }
          if has(part) { held = true; return true }
          return !lost
        }
      }
    } catch {
      try? giveBack() // the brake is asked there too, and what ended the steps is the answer
      throw error
    }
    try giveBack()
  }
  /// What has the focus in the page now, this field included. WebKit names it to nobody while its program is behind, so each element is asked.
  private func focusedElsewhere(_ aim: Aim) -> AXUIElement? {
    if case let .element(el) = calls.keys(aim.pid, aim.el) { return takesFocusBack(el) ? el : nil }
    guard let page = climb(aim.el).last(where: { $0.role == "AXWebArea" }) else { return nil }
    let el = focusedInPage(page.el) { (calls.read($0, kAXRoleAttribute) as? String ?? "", boolean(calls.read($0, kAXFocusedAttribute)) == true, axElements(calls.read($0, kAXChildrenAttribute))) }
    return el.flatMap { takesFocusBack($0) ? $0 : nil }
  }
  /// The page itself would bring its browser to the front.
  private func takesFocusBack(_ el: AXUIElement) -> Bool { !["AXWebArea", kAXScrollAreaRole, kAXWindowRole, kAXApplicationRole].contains(calls.read(el, kAXRoleAttribute) as? String ?? "") }

  /// One by one up or down, which needs no keyboard; only a year far away is typed first, if it can be. The first step fills an empty part with a
  /// value of the page's own. `focus`: before each. False: it said that no other step may follow, or the part does not go along.
  private func move(_ to: Int?, _ part: Control.Part, _ aim: Aim, _ still: () throws -> Void, _ deadlineNs: UInt64, focus: () throws -> Bool) throws -> Bool {
    guard let to else { return true }
    let control = Control(el: part.el, read: calls.read)
    func now() -> Int? { control.amount().flatMap { Double(part.min)...Double(part.max) ~= $0.now ? Int($0.now) : nil } }
    guard let offered = calls.actions(part.el) else { throw noAnswer }
    guard offered.contains(kAXIncrementAction), offered.contains(kAXDecrementAction) else { throw aim.hand == nil ? noDateBehind : Refused(.notFound, "This is no date or time that can be set.") }
    if part.kind == .year, abs(to - (now() ?? 0)) > yearsAtOnce {
      guard try focus() else { return false }
      switch try keyed(to, into: part, aim, still, deadlineNs) {
      case .taken: return true
      case .left: return false
      case .none: break
      }
    }
    for round in 0..<roundsMax {
      let old = round == 0 && part.now == nil ? nil : now(), way = old.map { to - $0 } ?? 1
      guard way != 0 else { return true }
      let atOnce = abs(way) > yearsAtOnce ? yearsAtOnce : 1
      for i in 0..<abs(way) {
        if i % atOnce == 0 {
          // A page that put its own date back in the middle is not stepped on.
          if i > 0, atOnce > 1, let old, try !comes(deadlineNs, { now() == old + (way > 0 ? i : -i) }) { return false }
          guard try focus() else { return false }
          if i == 0 || atOnce > 1 { try still() }
        }
        _ = try out(deadlineNs) { calls.act(part.el, way > 0 ? kAXIncrementAction : kAXDecrementAction) }
      }
      guard try comes(deadlineNs, { let n = now(); return n != nil && (n == to || old == nil) }) else { return true } // the judge says what it shows
    }
    return true
  }
  /// `none`: the part has not the keys of the program, or did not take the digits. `left`: the keys went elsewhere on the way.
  private enum Keyed { case taken, none, left }
  /// A year in digits, each only while the keys of the program surely go to that part.
  private func keyed(_ year: Int, into part: Control.Part, _ aim: Aim, _ still: () throws -> Void, _ deadlineNs: UInt64) throws -> Keyed {
    let to = Aim(pid: aim.pid, window: aim.window, role: aim.role, web: aim.web, el: part.el)
    guard hasKeys(to) else { return .none }
    guard try digits(String(format: "%04d", year), into: part, aim, deadlineNs, before: still, hasKeys: { hasKeys(to) }) != .left else { return .left }
    return try comes(deadlineNs) { number(calls.read(part.el, kAXValueAttribute)) == Double(year) } ? .taken : .none
  }
  /// One digit after the other. A part that is full can give the keyboard on by itself, and a digit more would land in the next one: so each but the first
  /// waits until the one before shows, and goes out only while the keyboard is there still. A part that is late may give it on just as late, so nothing follows
  /// a digit that should show and does not (`none`). One that changes nothing by itself is a leading zero, or makes the number that is there already.
  private func digits(_ text: String, into part: Control.Part, _ aim: Aim, _ deadlineNs: UInt64, before: () throws -> Void = {}, hasKeys: () -> Bool) throws -> Keyed {
    let control = Control(el: part.el, read: calls.read), all = Array(text.utf16)
    for (i, digit) in all.enumerated() {
      if i > 0, !hasKeys() { return .left }
      try before()
      let old = control.amount()?.now
      try key(0, [], aim.pid, deadlineNs, text: [digit])
      try pause(10, deadlineNs)
      let shows = { control.amount()?.now != old || !hasKeys() }, due = Double(String(decoding: all[...i], as: UTF16.self))
      if try comes(deadlineNs, within: digitNs, shows) || i + 1 == all.count || due == 0 || due == old { continue }
      guard try comes(deadlineNs, within: lateDigitNs - digitNs, shows) else { return .none }
    }
    return .taken
  }
  /// False: the keyboard went elsewhere on the way or a digit did not show, so nothing more is to be typed.
  private func type(_ want: Moment, into part: Control.Part, _ aim: Aim, _ still: () throws -> Void, _ deadlineNs: UInt64) throws -> Bool {
    guard let to = shows(want, part), part.now != Double(to) else { return true }
    let control = Control(el: part.el, read: calls.read)
    try still()
    _ = try out(deadlineNs) { calls.set(part.el, kAXFocusedAttribute, kCFBooleanTrue) }
    var takes = { [calls] in boolean(calls.read(part.el, kAXFocusedAttribute)) == true }
    if try !comes(deadlineNs, takes) {
      let deaf = Refused(.notFound, "The parts of this date do not take the keyboard.")
      guard aim.hand != nil, let f = calls.frame(part.el) else { throw deaf }
      try byHand(.clicks([CGPoint(x: f.midX, y: f.midY)]), aim)
      // It does not say so itself, so its program has to.
      let to = Aim(pid: aim.pid, window: aim.window, role: aim.role, web: aim.web, el: part.el)
      takes = { [self] in hasKeys(to) }
      guard try comes(deadlineNs, takes) else { throw deaf }
    }
    try still()
    if part.kind == .half { try key(CGKeyCode(kVK_UpArrow), [.maskNumericPad, .maskSecondaryFn], aim.pid, deadlineNs) } else {
      guard try digits(String(format: part.kind == .year ? "%04d" : "%02d", to), into: part, aim, deadlineNs, hasKeys: takes) == .taken else { return false }
    }
    _ = try comes(deadlineNs) { control.amount()?.now == Double(to) }
    return true
  }

  // MARK: rows

  private func pick(_ names: [String], _ aim: Aim, _ still: () throws -> Void, _ deadlineNs: UInt64) throws -> Bool {
    guard listRoles.contains(aim.role) else { throw bad("Only rows of a list and the value of a pop-up can be picked.") }
    let rows = try search(names.map(tidy), aim, deadlineNs)
    return try choose(rows, in: control(aim), aim, still, deadlineNs)
  }

  /// Every row of `names`, those in view first. Only the names are read, by the way to the first one: a long list has no time for more.
  private func search(_ names: [String], _ aim: Aim, _ deadlineNs: UInt64) throws -> [AXUIElement] {
    let list = control(aim), late = Late.count, start = nowNs(), cut = Refused(.notFound, "The list is too long to be read in time.")
    var found: [AXUIElement?] = names.map { _ in nil }, all: [String] = [], seen: Set<AXUIElement> = [], way: RowWords?, allNs: UInt64?
    func name(_ row: AXUIElement) -> String {
      if let way {
        var at: AXUIElement? = row
        for i in way.way { at = at.map(list.kids).flatMap { i < $0.count ? $0[i] : nil } }
        if let at { let text = tidy(list.string(at, way.attribute)); if !text.isEmpty { return text } }
      }
      way = list.firstWords(row)
      return way?.text ?? ""
    }
    /// Where a name lies in a list in the order of its names, or near that. Many a program makes a row anew for each look, 3 ms apiece: 3000 take 9 s.
    func near(_ want: String, _ rows: [AXUIElement]) throws -> ArraySlice<AXUIElement> {
      func order(_ a: String, _ b: String) -> ComparisonResult { a.compare(b, options: [.numeric, .caseInsensitive]) }
      guard let last = rows.last, order(name(rows[0]), name(last)) != .orderedSame else { return [] }
      let way = order(name(rows[0]), name(last))
      var low = 0, high = rows.count
      while low < high {
        try goesOn(deadlineNs)
        let mid = (low + high) / 2
        if order(name(rows[mid]), want) == way { low = mid + 1 } else { high = mid }
      }
      return rows[max(0, low - 1)..<min(rows.count, low + 2)]
    }
    for part in [0, 1, 2] {
      var rows = list.rows(part == 0 ? [kAXVisibleRowsAttribute, kAXVisibleChildrenAttribute] : [kAXRowsAttribute, kAXChildrenAttribute])
      if part == 1 { rows = rows.count < longList ? [] : try names.indices.filter { found[$0] == nil }.flatMap { try near(names[$0], rows) } }
      for row in rows where seen.insert(row).inserted {
        try goesOn(deadlineNs)
        let first = name(row)
        guard Late.count == late else { throw noAnswer }
        all.append(first)
        for (i, want) in names.enumerated() where first == want || (!first.isEmpty && want.contains(first) && list.names(row).contains(want)) {
          guard found[i] == nil else { throw Refused(.ambiguous, "More than one row has this name.") }
          found[i] = row
        }
        let now = nowNs()
        if allNs == nil, !found.contains(where: { $0 == nil }) { allNs = now }
        if let allNs { if now > allNs + secondNs { return found.compactMap { $0 } } } else if now > start + searchNs { throw cut }
      }
    }
    guard Late.count == late else { throw noAnswer }
    if let missing = found.firstIndex(where: { $0 == nil }) { throw Refused(.notFound, "No row has this name.", near: nearNames(names[missing], all, kind: .row)) }
    return found.compactMap { $0 }
  }

  /// Exactly these rows and no others.
  private func choose(_ rows: [AXUIElement], in list: Control, _ aim: Aim, _ still: () throws -> Void, _ deadlineNs: UInt64) throws -> Bool {
    let want = Set(rows)
    func stands() -> Bool { list.chosen().map { Set($0) == want } == true }
    if try answered(stands) { return true }
    for name in [kAXSelectedRowsAttribute, kAXSelectedChildrenAttribute] {
      guard let settable = calls.settable(list.el, name) else { throw noAnswer }
      guard settable else { continue }
      try still()
      guard try left(deadlineNs, { calls.set(list.el, name, rows as CFArray) }) else { return false }
      if try comes(deadlineNs, stands) { return true }
    }
    let each = (list.chosen() ?? []).filter { !want.contains($0) }.map { ($0, false) } + rows.map { ($0, true) }
    for (row, on) in each where calls.settable(row, kAXSelectedAttribute) == true {
      try still()
      guard try left(deadlineNs, { calls.set(row, kAXSelectedAttribute, on ? kCFBooleanTrue : kCFBooleanFalse) }) else { return false }
    }
    if try comes(deadlineNs, stands) { return true }
    guard aim.hand != nil else {
      guard began else { throw Refused(.notFound, "Rows cannot be picked here from behind. Leave out --behind.") }
      return true
    }
    let places = rows.compactMap(calls.frame).map { CGPoint(x: $0.midX, y: $0.midY) }
    guard places.count == rows.count, let seen = calls.frame(list.el), places.allSatisfy(seen.contains) else { throw Refused(.notFound, "These rows are not in view. Scroll to them first.") }
    try byHand(.clicks(places), aim)
    _ = try comes(deadlineNs, stands)
    return true
  }

  /// A row that takes no press is selected in its list instead. Nil: the element is a control or can be pressed, or lies in no row.
  func pressRow(_ aim: Aim, _ still: () throws -> Void, _ deadlineNs: UInt64) throws -> Bool? {
    guard aim.hand == nil, !pressable.contains(aim.role), let offered = calls.actions(aim.el), !offered.contains(kAXPressAction) else { return nil }
    guard let row = ListRow(try answered { climb(aim.el) }) else { return nil }
    // Lists of other things than rows show many a text that nobody can choose, and fields to write in.
    if !row.isRow, try fieldRoles.contains(aim.role) || !answered({ [(row.list, kAXSelectedChildrenAttribute), (row.el, kAXSelectedAttribute)].contains { calls.settable($0.0, $0.1) == true } }) { return nil }
    self.row = row
    return try choose([row.el], in: Control(el: row.list, read: calls.read), aim, still, deadlineNs)
  }

  // MARK: menus

  private func pickValue(_ names: [String], _ aim: Aim, _ still: () throws -> Void, _ deadlineNs: UInt64) throws -> Bool {
    let popUp = control(aim)
    guard names.count == 1 else { throw bad("A pop-up takes one value.") }
    let want = tidy(names[0])
    if try answered({ popUp.value() }) == want { return true }
    let before = Set(aim.menus()), under = Set(popUp.kids(aim.el))
    try still()
    guard try left(deadlineNs, { calls.act(aim.el, kAXPressAction) }) else { return false }
    /// Under the button, or nowhere in the tree; never one that was open already. A page has a second one under the button, whose items have no title.
    func titled(_ menu: AXUIElement) -> Bool { popUp.kids(menu).prefix(8).contains {!tidy(popUp.string($0, kAXTitleAttribute)).isEmpty } }
    func menu() -> AXUIElement? { popUp.kids(aim.el).first { popUp.role($0) == kAXMenuRole && titled($0) } ?? aim.menus().first { !before.contains($0) && titled($0) } }
    /// Also one that never showed a title. One nowhere in the tree goes first: a page's second one cannot be closed.
    func opened() -> AXUIElement? { menu() ?? aim.menus().first { !before.contains($0) } ?? popUp.kids(aim.el).first { popUp.role($0) == kAXMenuRole && !under.contains($0) } }
    try orClosed({ opened() ?? aim.el }) {
      var items: [AXUIElement] = []
      guard try comes(deadlineNs, within: opensNs, { try goesOn(deadlineNs); items = menu().map(popUp.kids) ?? []; return !items.isEmpty }) else { throw Refused(.helper, "The menu of the pop-up did not come up.") }
      let titles = items.map { tidy(popUp.string($0, kAXTitleAttribute)) }
      let item = items[try onlyOne(items.indices.filter { titles[$0] == want }, of: want, titles, kind: .menu)]
      guard boolean(calls.read(item, kAXEnabledAttribute)) != false else { throw isOff }
      _ = try out(deadlineNs) { calls.act(item, kAXPressAction) }
    }
    // While it closes the button can show the wanted value and lose it again: what counts is what stands after that.
    _ = try comes(deadlineNs, within: opensNs) { menu() == nil }
    _ = try comes(deadlineNs) { popUp.value() == want }
    return true
  }

  func choose(_ path: [String], _ aim: Aim, _ still: () throws -> Void, _ deadlineNs: UInt64) throws -> Bool {
    guard let bar = axElement(try answered { calls.read(AXUIElementCreateApplication(aim.pid), kAXMenuBarAttribute) }) else { throw Refused(.notFound, "The program has no menu bar.") }
    func find() throws -> MenuHit { try answered { try menuItem(path, in: bar, read: calls.read) } }
    func press(_ hit: MenuHit) throws -> Bool {
      if aim.hand == nil { try noClipboard(hit.el, aim) }
      return try left(deadlineNs) { calls.act(hit.el, kAXPressAction) }
    }
    var hit = try find()
    if hit.ofMacOS, aim.hand == nil { throw bad("This command belongs to macOS, not to the program. Leave out --behind.") }
    guard hit.enabled else { throw isOff }
    guard CFEqual(hit.el, aim.el) else { throw Refused(.changed, "The menu changed.") }
    try still()
    if hit.depth == path.count { return try press(hit) }

    // A menu on the way is filled only once it is open.
    let top = try answered { try menuItem([path[0]], in: bar, read: calls.read).el }
    guard try left(deadlineNs, { calls.act(top, kAXPressAction) }) else { return false }
    var pressed = false
    try orClosed({ top }) {
      while hit.depth < path.count {
        let depth = hit.depth
        if !CFEqual(hit.el, top) { _ = try out(deadlineNs) { calls.act(hit.el, kAXPressAction) } }
        guard try comes(deadlineNs, within: opensNs, { try goesOn(deadlineNs); hit = try find(); return hit.depth > depth || !hit.enabled }) else { throw Refused(.notFound, "This menu is empty.", near: []) }
        guard hit.enabled else { throw isOff }
      }
      pressed = try press(hit)
    }
    return pressed
  }

  /// Whatever ends this, a Stop too, no menu that we opened stays open.
  private func orClosed(_ menu: () -> AXUIElement, _ go: () throws -> Void) throws {
    do { try go() } catch { _ = calls.act(menu(), kAXCancelAction); throw error }
  }
}
