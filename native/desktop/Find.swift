// `find`: the one element with a name. This file only compares and decides; Sight.swift reads the screen.
import AppKit

enum Kind: String, CaseIterable { case button, link, field, checkbox, radio, menu, tab, row, image, text }

private let kindRoles: [Kind: Set<String>] = [
  .button: [kAXButtonRole, kAXDisclosureTriangleRole, kAXColorWellRole, kAXMenuButtonRole, kAXPopUpButtonRole], .link: ["AXLink"], .field: fieldRoles.union(dateRoles),
  .checkbox: [kAXCheckBoxRole, "AXSwitch"], .radio: [kAXRadioButtonRole], .menu: [kAXMenuItemRole, kAXMenuBarItemRole, kAXMenuButtonRole, kAXPopUpButtonRole],
  .tab: ["AXTab"], .row: [kAXRowRole, "AXCell"], .image: [kAXImageRole], .text: [kAXStaticTextRole, "AXHeading"],
]
extension Kind {
  func fits(_ role: String, _ subrole: String) -> Bool { kindRoles[self]!.contains(role) || (self == .tab && role == kAXRadioButtonRole && subrole == "AXTabButton") }
}
private let controlRoles = pressable.union(fieldRoles).union(dateRoles)
/// Controls and fields: without a kind they come before texts, so a label never makes its own field ambiguous.
func isControl(_ role: String) -> Bool { controlRoles.contains(role) }

/// What the step does with the thing it names: `For` in src/desktop/desktop.types.ts.
enum Use: String, CaseIterable { case press, fill, set, pick, text, scroll }
/// Pages name a part that scrolls as a mere group.
private let scrolls = listRoles.union([kAXScrollAreaRole, "AXWebArea"]), scrollGroups: Set<String> = [kAXGroupRole]
/// What can take it, the best first. A scroll goes by anything, a group last.
private let takers: [Use: [Set<String>]] = [
  .press: [controlRoles.union(kindRoles[.row]!), kindRoles[.text]!], .fill: [fieldRoles], .set: [fieldRoles.union(dateRoles).union(numberRoles).union(tickRoles)],
  .pick: [listRoles.union(popUpRoles).union([kAXComboBoxRole])], .text: [fieldRoles.union(kindRoles[.text]!), listRoles],
  .scroll: [scrolls, kindRoles.values.reduce(controlRoles) { $0.union($1) }, scrollGroups],
]
extension Use {
  func takes(_ role: String) -> Bool { self == .scroll || takers[self]!.contains { $0.contains(role) } }
  /// Whether a thing without a kind of its own can be named for it.
  fileprivate func names(_ role: String) -> Bool { self == .scroll ? scrolls.contains(role) || scrollGroups.contains(role) : listRoles.contains(role) && takes(role) }
}

/// How names are compared: without regard to case, outer spaces, runs of spaces and a closing `:`, `*` or `…`.
func plainName(_ s: String) -> String {
  let words = s.lowercased().split(whereSeparator: \.isWhitespace).joined(separator: " ")
  var short = Substring(words)
  while let last = short.last, ":*… ".contains(last) { short.removeLast() }
  return short.isEmpty ? words : String(short) // a button may be called "*"
}

/// `Named` in src/desktop/desktop.types.ts.
struct Named {
  let name: String, kind: Kind?, nth: Int?, starts: Bool
  /// Set by `Wish`: what can take the step goes first.
  var use: Use?
  init(_ v: Any?) throws {
    guard let v = v as? Json, let raw = v["name"] as? String, raw.count <= 200 else { throw bad("A target needs a name of at most 200 characters.") }
    name = plainName(clean(raw))
    guard !name.isEmpty else { throw bad("The name is empty.") }
    kind = (v["kind"] as? String).flatMap(Kind.init)
    if v["kind"] != nil && kind == nil { throw bad("Unknown kind of element.") }
    nth = integer(v["nth"])
    if v["nth"] != nil { guard let nth, nth >= 1 else { throw bad("The number of an element counts from 1.") } }
    starts = boolean(v["starts"]) ?? false
    if v["starts"] != nil && boolean(v["starts"]) == nil { throw bad("starts is true or false.") }
  }
  /// A list only for a step that can take one, a scroll area or group only for a scroll.
  func fits(_ role: String, _ subrole: String) -> Bool {
    kind?.fits(role, subrole) ?? (isControl(role) || [.row, .image, .text].contains { (k: Kind) in k.fits(role, subrole) } || use?.names(role) == true)
  }
}

/// What one `find` asks for: one place, or both ends of a drag.
struct Wish {
  /// `any`: only whether it is there counts, so one of several is enough and a beginning will do.
  let named: [Named], wait: Int, scroll: Bool, gone: Bool, any: Bool, pid: Int?
  /// The other end of a drag, when it lies in a place of its own. Without a name it is the middle of that window.
  struct End { let on: On, named: Named? }
  let end: End?
  /// It may scroll only in this window, with this title: the dashboard judged no other.
  var scrollIn: (windowId: CGWindowID, title: String)?
  /// The end alone, for the time that is left.
  init(end: Named, wait: Int, scroll: Bool) { named = [end]; self.wait = wait; self.scroll = scroll; gone = false; any = false; pid = nil; self.end = nil }
  init(_ v: Json) throws {
    var one = try Named(v["named"])
    if let given = v["for"] {
      guard let use = (given as? String).flatMap(Use.init) else { throw bad("for is \(Use.allCases.map(\.rawValue).joined(separator: ", ")).") }
      one.use = use
    }
    if let on = try On(v["toOn"]) {
      end = End(on: on, named: boolean((v["to"] as? Json)?["middle"]) == true ? nil : try Named(v["to"]))
      named = [one]
    } else {
      end = nil
      named = try [one] + (v["to"] == nil ? [] : [Named(v["to"])])
    }
    guard let wait = integer(v["wait"]), (0...2_500).contains(wait) else { throw bad("wait is 0 to 2500 milliseconds.") }
    guard let scroll = boolean(v["scroll"]) else { throw bad("scroll is true or false.") }
    guard v["gone"] == nil || boolean(v["gone"]) != nil, v["pid"] == nil || integer(v["pid"]) != nil else { throw bad("gone is true or false, pid a number.") }
    guard v["any"] == nil || boolean(v["any"]) != nil else { throw bad("any is true or false.") }
    self.wait = wait; self.scroll = scroll; gone = boolean(v["gone"]) ?? false; any = boolean(v["any"]) ?? false; pid = integer(v["pid"])
    if let only = v["scrollIn"] {
      guard let only = only as? Json, let id = integer(only["windowId"]).flatMap(CGWindowID.init(exactly:)), let title = only["title"] as? String else { throw bad("scrollIn is a window with its title.") }
      scrollIn = (id, title)
    }
    let both = named.count > 1 || end != nil
    if gone && both { throw bad("Only one element can be waited for until it is gone.") }
    if any && (gone || scroll || both) { throw bad("any is only for waiting until one element is there.") } // never for a step that presses
  }
}

/// An element that could be meant. `inside` is the nearest one around it, by its place in the round; `first`: in an open menu or sheet.
struct Seen {
  let el: AXUIElement, role: String, subrole: String
  var name: String
  let frame: CGRect, secure: Bool
  var enabled: Bool
  let on: Any?, inside: Int?, first: Bool
  /// It lies in a page that does not say its state yet.
  var lacks = false
  /// As in `Called`.
  var also: [String] = [], label: AXUIElement?
  /// As in `Root`.
  var rank = 0
  var called: Called { Called(name: name, also: also, label: label) }
  /// All it answers to, as it is compared.
  var plain: [String] { called.all.map(plainName) }
  var near: Json { ["kind": Kind.allCases.first { $0.fits(role, subrole) }?.rawValue ?? "control", "name": name] }
}

/// Where a round looked: the program and the window in front.
struct Whereabouts { let pid: pid_t, windowId: CGWindowID, frame: CGRect, bundleId: String; var title = "" }
/// Everything of the wanted kinds; `complete` is false when the walk was cut off by its limit or the program did not answer for a part.
/// `page`: a web page lies in it.
struct Round { let place: Whereabouts; var seen: [Seen]; let complete: Bool; var page = false }

/// Those with this name, never with a part of it. An open menu or sheet goes first, of several menus the front one, then what can take the step, then the whole name, then controls, then a name of its own.
func matches(_ n: Named, _ all: [Seen]) -> [Seen] {
  func names(_ said: [String], whole: Bool) -> Bool { said.contains { whole ? $0 == n.name : $0.hasPrefix(n.name) } }
  /// Its placeholder is a name of its own, also beside a label.
  func own(_ s: Seen) -> Bool { s.label == nil || names(s.also.map(plainName), whole: !n.starts) }
  var fit = all.indices.filter { n.fits(all[$0].role, all[$0].subrole) && names(all[$0].plain, whole: !n.starts) }
  /// Keeps only these; false when there are none, and all stay.
  @discardableResult func prefer(_ these: (Int) -> Bool) -> Bool {
    let better = fit.filter(these)
    if !better.isEmpty { fit = better }
    return !better.isEmpty
  }
  prefer { all[$0].first }
  if n.nth == nil, let front = fit.map({ all[$0].rank }).min() { prefer { all[$0].rank == front } }
  if let use = n.use { _ = takers[use]!.first { roles in prefer { roles.contains(all[$0].role) } } }
  prefer { !n.starts || names(all[$0].plain, whole: true) }
  prefer { n.kind != nil || isControl(all[$0].role) }
  prefer { own(all[$0]) }
  let ids = Set(fit)
  var out: [Seen] = []
  for i in fit {
    // A part with the same name is the same thing: a link and the button in it.
    var up = all[i].inside, part = false
    while let u = up, !part { part = ids.contains(u) && !Set(all[u].plain).isDisjoint(with: all[i].plain); up = all[u].inside }
    if !part && !out.contains(where: { CFEqual($0.el, all[i].el) }) { out.append(all[i]) } // an open menu is reached on two ways
  }
  return readingOrder(out)
}

/// For a wait only (`Wish.any`), when nothing has the whole name: those that begin with it, never in the middle of a word or a number.
func beginnings(_ n: Named, _ all: [Seen]) -> [Seen] {
  guard n.nth == nil, !n.starts else { return [] }
  return readingOrder(all.filter { s in n.fits(s.role, s.subrole) && s.plain.contains { p in
    guard p.hasPrefix(n.name) else { return false }
    let rest = p.dropFirst(n.name.count).prefix(2)
    guard let next = rest.first, !next.isLetter, !next.isNumber else { return false }
    guard let after = rest.dropFirst().first, after.isLetter || after.isNumber else { return true }
    if "'’-‐‑".contains(next) { return false } // "Don't", "Sign-in"; also the two hyphens of Unicode
    if ".,".contains(next) { return !after.isNumber }
    return !(next == " " && after.isNumber && n.name.last!.isNumber) // "5 000"; plainName made every kind of space this one
  } })
}

/// For a wait only: the title of the window says it, as a text in it would. Nil: it does not.
func titled(_ n: Named, _ place: Whereabouts) -> Seen? {
  guard n.kind == nil, n.nth == nil else { return nil }
  func seen(_ role: String) -> Seen { Seen(el: AXUIElementCreateApplication(place.pid), role: role, subrole: "", name: clean(place.title), frame: place.frame, secure: false, enabled: true, on: nil, inside: nil, first: false) }
  let asText = [seen(kAXStaticTextRole)]
  return matches(n, asText).isEmpty && beginnings(n, asText).isEmpty ? nil : seen(kAXWindowRole) // by this role the dashboard tells it was the title
}

/// Top to bottom, then left to right. What has its middle within half a height of the first of a line belongs to that line.
func readingOrder(_ all: [Seen]) -> [Seen] { readingOrder(all, \.frame) }
func readingOrder<T>(_ all: [T], _ frame: (T) -> CGRect) -> [T] {
  var lines: [[(it: T, frame: CGRect)]] = []
  for s in all.map({ (it: $0, frame: frame($0)) }).sorted(by: { ($0.frame.midY, $0.frame.minX) < ($1.frame.midY, $1.frame.minX) }) {
    if let head = lines.last?.first, s.frame.midY - head.frame.midY <= min(s.frame.height, head.frame.height) / 2 { lines[lines.count - 1].append(s) } else { lines.append([s]) }
  }
  return lines.flatMap { $0.sorted { $0.frame.minX < $1.frame.minX }.map(\.it) }
}

/// At most 8 to choose from instead: names that hold the wanted one first, then those that share a word with it.
func nearby(_ n: Named, _ all: [Seen]) -> [Json] {
  let words = Set(n.name.split(separator: " "))
  func far(_ s: Seen) -> Int {
    let p = plainName(s.name)
    return p.contains(n.name) || n.name.contains(p) ? 0 : words.isDisjoint(with: p.split(separator: " ")) ? (isControl(s.role) ? 2 : 3) : 1
  }
  let named = readingOrder(all.filter { n.fits($0.role, $0.subrole) && !$0.name.isEmpty })
  return named.enumerated().map { (far($1), $0, $1) }.sorted { ($0.0, $0.1) < ($1.0, $1.1) }.prefix(8).map { $0.2.near }
}
