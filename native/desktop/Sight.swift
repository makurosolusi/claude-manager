// The rounds of `find`: look, choose, look once more at what was chosen. Nothing here presses anything.
import AppKit

/// What a search sees. The trial has one of its own.
protocol Sight {
  /// Everything that fits one of `named`; `whole`: also what is scrolled away.
  func round(_ named: [Named], whole: Bool, check: () throws -> Void) throws -> Round
  /// Whether the step would reach it.
  func reaches(_ s: Seen, _ place: Whereabouts, for use: Use?) -> Bool
  /// Still the same name, place and state, in the same window.
  func same(_ s: Seen, _ place: Whereabouts) -> Bool
  /// Scrolls it into view; whether that worked shows in the next round.
  func bring(_ s: Seen)
  /// The entries of the program's menu bar, never what is in their closed menus. Nil: there is no such bar.
  func bar(_ named: Named, check: () throws -> Void) throws -> Round?
  /// Whether a window of another program is what keeps the step from reaching it.
  func isUnderOther(_ s: Seen, _ place: Whereabouts) -> Bool
}
extension Sight {
  func bar(_ named: Named, check: () throws -> Void) throws -> Round? { nil }
  func isUnderOther(_ s: Seen, _ place: Whereabouts) -> Bool { false }
}

let covered = Refused(.covered, "Something else covers it.")
/// The agent reads this sentence itself: `UNDER_OTHER_TEXT` in desktop.words.ts. It cannot see that window, so it is told what to do, not whose it is.
let underOther = Refused(.covered, "Another program's window lies over it. Move this one away first (window \"<title>\" move x,y), then do it again.")
extension Refused {
  private static let notAllRead = "Not all of the window could be read, so there may be another one."
  static func partly(_ near: [Seen]) -> Refused { Refused(.ambiguous, notAllRead, near: near.prefix(8).map(\.near)) }
  /// `ambiguous` only since not all could be read, not since there are two.
  var partly: Bool { code == .ambiguous && message == Self.notAllRead }
  /// These words are SCROLLS_ELSEWHERE in src/server/desktop.step.ts: it judges the window in front now, and searches again.
  static let scrollsElsewhere = Refused(.changed, "This window was not judged for scrolling.")
  var scrollsElsewhere: Bool { code == .changed && message == Self.scrollsElsewhere.message }
}

func pause(_ ms: UInt64, _ check: () throws -> Void) throws {
  let end = nowNs() + ms * 1_000_000
  repeat { try check(); usleep(2_000) } while nowNs() < end
}

/// Whether what was found counts although not all was read: there may be a second one in the part nobody saw. A scroll changes nothing, so it goes to the only one.
private func enough(_ hits: [Seen], _ n: Named, whole: Bool) -> Bool { whole || (n.use == .scroll && isOnly(hits, n)) }
func isOnly(_ hits: [Seen], _ n: Named) -> Bool { hits.count == 1 && n.nth ?? 1 == 1 }

/// The one meant, or why there is none.
private enum Choice { case one(Seen), no(Refused) }

private func choose(_ n: Named, any: Bool, _ round: Round, brought: AXUIElement?, _ sight: Sight, _ check: () throws -> Void) throws -> Choice {
  var hits = matches(n, round.seen), nth = n.nth
  if any && hits.isEmpty { hits = beginnings(n, round.seen) }
  let oneIsEnough = any && nth == nil
  func no(_ code: Reason, _ message: String, _ near: [Seen]) -> Choice { .no(Refused(code, message, near: near.prefix(8).map(\.near))) }
  // After scrolling the count starts elsewhere, so the element itself counts, not its number.
  if let brought {
    if let one = hits.first(where: { CFEqual($0.el, brought) }) { hits = [one]; nth = nil } else if nth != nil { hits = [] }
  }
  if hits.isEmpty { return .no(Refused(.notFound, "Nothing with this name is there.", near: nearby(n, round.seen))) }
  if !oneIsEnough && !enough(hits, n, whole: round.complete) { return .no(.partly(hits)) }
  var open: [Seen] = []
  for h in hits {
    try check()
    if sight.reaches(h, round.place, for: n.use) {
      if oneIsEnough && h.enabled { return .one(h) }
      open.append(h)
    }
    if let nth { if open.count == nth { break } } else if open.count >= 8 && open.filter(\.enabled).count > 1 { break }
  }
  if open.isEmpty { return no(.covered, (hits.contains { sight.isUnderOther($0, round.place) } ? underOther : covered).message, hits) }
  if let nth {
    guard open.count >= nth else { return no(.notFound, "There are only \(open.count) of these.", open) }
    let h = open[nth - 1]
    return h.enabled ? .one(h) : no(.disabled, "It cannot be used now.", [h])
  }
  let usable = open.filter(\.enabled)
  if usable.count == 1 { return .one(usable[0]) }
  return usable.isEmpty ? no(.disabled, "It cannot be used now.", open) : no(.ambiguous, "More than one has this name.", open)
}

/// The one that has to be scrolled into view first. What is scrolled away inside a page looks covered. `sure`: all of the window was read.
private func away(_ n: Named, _ round: Round, _ why: Reason, _ wide: inout UInt64, _ sure: inout Bool, _ end: UInt64, _ sight: Sight, _ check: () throws -> Void) throws -> (seen: Seen, place: Whereabouts)? {
  let here = matches(n, round.seen)
  if why == .covered { return here.count == 1 ? (here[0], round.place) : nil }
  // All of the window is much to read: only when nothing is in view, and not in every round.
  guard why == .notFound, here.isEmpty, wide == 0 || (nowNs() < end && nowNs() - wide > 500_000_000) else { return nil }
  let whole = try sight.round([n], whole: true, check: check), all = matches(n, whole.seen), at = (n.nth ?? 1) - 1
  wide = nowNs(); sure = whole.complete
  if all.count > 1 && n.nth == nil { throw Refused(.ambiguous, "More than one has this name.", near: all.prefix(8).map(\.near)) }
  if !all.isEmpty && !enough(all, n, whole: whole.complete) { throw Refused.partly(all) }
  return at < all.count ? (all[at], whole.place) : nil
}

typealias Found = (place: Whereabouts, hits: [Seen])
/// Whether what was found is there a moment later too. Nil: read it once more, after a pause.
typealias Stands = (Found) throws -> Bool
private func stillThere(_ found: Found, _ stands: Stands?, _ sight: Sight, _ check: () throws -> Void) throws -> Bool {
  if let stands { return try stands(found) }
  try pause(40, check)
  return found.hits.allSatisfy { sight.same($0, found.place) }
}
/// An entry of the menu bar is meant when the window has nothing of that name. Only once its time is over: a button may still come. The bar is always
/// there, so it tells nothing to a wait.
private func inBar(_ wish: Wish, _ sight: Sight, _ stands: Stands?, _ check: () throws -> Void) throws -> Found? {
  let n = wish.named[0]
  guard wish.named.count == 1, !wish.gone, !wish.any, n.use?.takes(kAXMenuBarItemRole) != false else { return nil }
  guard let round = try sight.bar(n, check: check), case let .one(s) = try choose(n, any: false, round, brought: nil, sight, check) else { return nil }
  return try stillThere((round.place, [s]), stands, sight, check) ? (round.place, [s]) : nil
}
/// The same, and once more when a page may only not have told all of itself yet. Nothing is pressed here, so nothing was before.
func searchWhole(_ wish: Wish, _ sight: Sight, asked: (pid_t) -> UInt64?, stands: Stands? = nil, check: () throws -> Void) throws -> Found? {
  var page: pid_t?, wait = wish.wait
  let found: Result<Found?, Error> = try untilWhole(asked: { _ in page.flatMap(asked) }, pause: { try pause(100, check) }, {
    defer { wait = 0 }
    return Result { try search(wish, sight, wait: wait, saw: { page = $0.page ? $0.place.pid : nil }, stands: stands, check: check) }
  }, lacks: {
    switch $0 {
    case let .success(found): return found?.hits.contains(where: \.lacks) == true
    case let .failure(e): return !wish.gone && [.notFound, .ambiguous, .covered, .disabled].contains((e as? Refused)?.code)
    }
  })
  return try found.get()
}

/// Looks again and again until each name means exactly one element; nil when something was to be gone and is.
func search(_ wish: Wish, _ sight: Sight, wait: Int? = nil, saw: (Round) -> Void = { _ in }, stands: Stands? = nil, check: () throws -> Void) throws -> Found? {
  var end = nowNs() + UInt64(wait ?? wish.wait) * 1_000_000, wide: UInt64 = 0, brought = [AXUIElement?](repeating: nil, count: wish.named.count), missing = 0, titledIn: CGWindowID?
  var complete = false, page = false, sure = true
  while true {
    var why = Refused(.changed, "It is still there.") // these words are STILL_THERE in src/server/desktop.step.ts
    try check()
    do {
      let round = try sight.round(wish.named, whole: false, check: check)
      saw(round); complete = round.complete; page = round.page
      if let pid = wish.pid, pid != Int(round.place.pid) { throw Refused(.otherApp, "Another app is in front.", near: []) }
      if wish.gone {
        missing = round.complete && matches(wish.named[0], round.seen).count < wish.named[0].nth ?? 1 ? missing + 1 : 0
        if missing == 2 { return nil } // a page that is drawn anew is empty for a moment
        if missing == 1 { try pause(40, check); continue }
      } else {
        var hits: [Seen] = []
        let title = wish.any ? titled(wish.named[0], round.place) : nil, again = title != nil && titledIn == round.place.windowId
        titledIn = title == nil ? nil : round.place.windowId
        for (i, n) in wish.named.enumerated() {
          var choice = try choose(n, any: wish.any, round, brought: brought[i], sight, check)
          if case let .no(refused) = choice, wish.scroll, brought[i] == nil {
            do {
              if let (far, place) = try away(n, round, refused.code, &wide, &sure, end, sight, check) {
                try check() // the owner's hand may be on it by now
                if let only = wish.scrollIn, only.windowId != place.windowId || only.title != place.title { throw Refused.scrollsElsewhere }
                sight.bring(far); brought[i] = far.el
                end = max(end, nowNs() + 400_000_000) // time to see it come
              }
            } catch let e as Refused where e.code == .ambiguous { choice = .no(e) }
          }
          // Seen twice in a row, as an element is.
          if case .no = choice, let title { if again { return (round.place, [title]) } else { break } }
          switch choice {
          case let .one(s): hits.append(s)
          case let .no(refused): var r = refused; r.second = i == 1; throw r
          }
        }
        if hits.isEmpty { try pause(40, check); continue } // only the title, once
        if hits.count == 2 && CFEqual(hits[0].el, hits[1].el) { throw bad("Both ends are the same element.") }
        if try stillThere((round.place, hits), stands, sight, check) { return (round.place, hits) }
        why = Refused(.changed, "It keeps moving.")
      }
    } catch let e as Refused where !e.scrollsElsewhere && [.notFound, .ambiguous, .covered, .disabled, .changed].contains(e.code) { why = e } // may be otherwise in the next round
    if nowNs() >= end {
      if why.code == .notFound, complete, sure, brought.allSatisfy({ $0 == nil }), var found = try inBar(wish, sight, stands, check) {
        found.hits[0].lacks = page // `searchWhole` asks once more when the page may not have told all of itself
        return found
      }
      throw why
    }
    try pause(60, check)
  }
}

/// Level by level through a window. A `root` that is `first` is an open menu; `rank`: how many menus lie in front of it.
struct Root { let el: AXUIElement, clip: CGRect, first: Bool; var rank = 0 }
let findLimit = 2_500, findMs: UInt64 = 1_200

func gather(_ roots: [Root], _ names: [Named], limit: Int = findLimit, ms: UInt64 = findMs, listing: Listing, check: () throws -> Void) throws -> (seen: [Seen], complete: Bool) {
  /// `row`: of a long list far away. What lies in the rows is read after all else.
  typealias Next = (el: AXUIElement, clip: CGRect, first: Bool, inside: Int?, row: Bool, rank: Int)
  var queue: [Next] = roots.map { ($0.el, $0.clip, $0.first, nil, false, $0.rank) }, later: [Next] = [], at = 0, seen: [Seen] = [], needy: [(at: Int, e: Element)] = []
  let end = nowNs() + ms * 1_000_000, late = Late.count
  /// A page that was asked for names told only some of its controls: which label is whose is not sure then.
  func named() -> [Seen] {
    if listing.byName { return seen }
    for (i, e) in needy { if let by = listing.labels.name(for: e, listing.calls) { seen[i].name = by.name; seen[i].also = by.also; seen[i].label = by.label } }
    return seen
  }
  while at < queue.count || !later.isEmpty {
    if at >= limit || nowNs() > end { return (named(), false) }
    try check()
    if at == queue.count { queue += later; later = [] }
    var next = queue[at]; at += 1
    guard let e = listing.calls.read(next.el) else { continue }
    // A menu hangs out of its window, and its items are not parts of what opened it.
    if e.role == kAXMenuRole { next.clip = .infinite; next.inside = nil; next.first = true }
    if e.role == kAXSheetRole { next.first = true }
    let f = e.frame ?? .zero, drawn = f.width > 0 && f.height > 0
    let away = drawn && !f.intersects(next.clip)
    if away && !listing.holds(e.el) { continue }
    if !away { listing.labels.saw(e) }
    if !away, f.width > 1, f.height > 1, !listing.isTold(e), names.contains(where: { $0.fits(e.role, e.subrole) }) {
      let called = e.called(listing.calls)
      if !called.isOwn && borrows(e.role, e.subrole) { needy.append((seen.count, e)) }
      seen.append(Seen(el: e.el, role: e.role, subrole: e.subrole, name: called.name, frame: f, secure: e.secure, enabled: e.enabled, on: e.on, inside: next.inside, first: next.first, lacks: listing.lacksState(e), also: called.also, rank: next.rank))
      next.inside = seen.count - 1
    }
    if e.role == kAXScrollAreaRole && drawn && !next.clip.isInfinite { next.clip = next.clip.intersection(f) }
    // The items of a closed menu are in the tree too.
    if e.role == kAXMenuBarItemRole || (e.role == kAXMenuItemRole && boolean(axValue(e.el, kAXSelectedAttribute)) != true) { continue }
    let rows = listing.isLongFar(e), kids: [Next] = listing.kids(e, within: next.clip).map { ($0, next.clip, next.first, next.inside, rows, next.rank) }
    if next.row { later += kids } else { queue += kids }
  }
  let all = named() // before the count: a label may not answer either
  return (all, Late.count == late && !listing.cut) // what did not answer may hold anything
}

/// The menu that has the focus. `openMenus` also knows those that have none.
func openMenu(_ pid: pid_t? = nil) -> AXUIElement? { focused(pid).map { ancestors($0, max: 8) }?.last { axValue($0, kAXRoleAttribute) as? String == kAXMenuRole } }

/// `whole`: also what is scrolled away. A page is asked for the names themselves then.
func gathered(_ roots: [Root], _ named: [Named], whole: Bool, _ calls: ListingCalls = .macOS, check: () throws -> Void) throws -> (seen: [Seen], complete: Bool, page: Bool) {
  let listing = Listing(whole ? .named(named.map(\.name)) : .inView, calls), got = try gather(roots, named, listing: listing, check: check)
  /// Nothing, or only things the step cannot take: the one it can may have its name from a label.
  func missing(_ n: Named) -> Bool { !matches(n, got.seen).contains { n.use?.takes($0.role) != false } }
  // A name can be made of several texts, or have other spaces: the page's own search does not find that.
  if listing.byName && named.contains(where: missing) {
    let all = try gather(roots, named, listing: Listing(.named([]), calls), check: check)
    return (all.seen, all.complete, listing.sawPage)
  }
  return (got.seen, got.complete, listing.sawPage)
}

struct ScreenSight: Sight {
  let pin: Pin?, on: On?, prepare: (Front) throws -> Void, may: () throws -> Void
  var underOther: (Seen, Whereabouts) -> Bool = { _, _ in false }
  let reach: (Seen, Whereabouts, Use?) -> Bool

  func round(_ named: [Named], whole: Bool, check: () throws -> Void) throws -> Round {
    let front = try Front(pin, on)
    if front.zone != nil { return try front.round(named, whole: whole, check: check) }
    try prepare(front)
    let bar = axElement(axValue(front.root, kAXMenuBarAttribute))
    guard let display = Display.of(front.frame, in: Display.all()) else { throw Refused(.locked, "No display is on.") }
    let drawn = windows(), menus = openMenus(of: front.host, in: drawn, focus: front.keysOf)
    let area = whole ? .infinite : try Scene(of: front, on: display.frame, all: drawn, behind: pin != nil).area
    let pulled = bar.map { axElements(axValue($0, kAXSelectedChildrenAttribute)).flatMap { axElements(axValue($0, kAXChildrenAttribute)) } } ?? []
    let top = named.contains { $0.kind == .menu } ? bar.map { axElements(axValue($0, kAXChildrenAttribute)) } ?? [] : []
    let roots = menus.enumerated().map { Root(el: $1, clip: .infinite, first: true, rank: $0) } + pulled.map { Root(el: $0, clip: .infinite, first: true, rank: menus.count) }
      + ([front.window] + [front.looseField()].compactMap { $0 }).map { Root(el: $0, clip: area, first: false, rank: menus.count) } + top.map { Root(el: $0, clip: .infinite, first: false, rank: menus.count) }
    let got = try gathered(roots, named, whole: whole, check: check)
    return Round(place: Whereabouts(pid: front.pid, windowId: front.id, frame: front.frame, bundleId: front.bundleId, title: front.title), seen: got.seen, complete: got.complete, page: got.page)
  }
  func bar(_ named: Named, check: () throws -> Void) throws -> Round? {
    let front = try Front(pin, on)
    guard front.zone == nil, let bar = axElement(axValue(front.root, kAXMenuBarAttribute)) else { return nil }
    let got = try gathered(axElements(axValue(bar, kAXChildrenAttribute)).map { Root(el: $0, clip: .infinite, first: false) }, [named], whole: false, check: check)
    if pin != nil, !matches(named, got.seen).isEmpty { throw frontOnly }
    return Round(place: Whereabouts(pid: front.pid, windowId: front.id, frame: front.frame, bundleId: front.bundleId, title: front.title), seen: got.seen, complete: got.complete)
  }
  func reaches(_ s: Seen, _ place: Whereabouts, for use: Use?) -> Bool { reach(s, place, use) }
  func isUnderOther(_ s: Seen, _ place: Whereabouts) -> Bool { underOther(s, place) }
  func same(_ s: Seen, _ place: Whereabouts) -> Bool {
    guard let front = try? Front(pin, on), front.id == place.windowId, near(front.frame, place.frame), let e = front.reading().read(s.el), let f = e.frame else { return false }
    return e.role == s.role && s.called.stands(e) && e.enabled == s.enabled && near(f, s.frame)
  }
  func bring(_ s: Seen) { try? bringIntoView(s.el, may: may) } // it throws only what `may` says, and the next round asks that first
}
