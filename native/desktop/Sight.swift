// The rounds of `find`: look, choose, look once more at what was chosen. Nothing here presses anything.
import AppKit

/// What a search sees. The trial has one of its own.
protocol Sight {
  /// Everything that fits one of `named`; `whole`: also what is scrolled away.
  func round(_ named: [Named], whole: Bool, check: () throws -> Void) throws -> Round
  /// Whether a press would reach it.
  func reaches(_ s: Seen, _ place: Whereabouts) -> Bool
  /// Still the same name, place and state, in the same window.
  func same(_ s: Seen, _ place: Whereabouts) -> Bool
  /// macOS's own "scroll to visible".
  func bring(_ s: Seen)
}

private func pause(_ ms: UInt64, _ check: () throws -> Void) throws {
  let end = nowNs() + ms * 1_000_000
  repeat { try check(); usleep(2_000) } while nowNs() < end
}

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
  // There may be a second one in the part nobody saw.
  if !round.complete && !oneIsEnough { return no(.ambiguous, "Not all of the window could be read, so there may be another one.", hits) }
  var open: [Seen] = []
  for h in hits {
    try check()
    if sight.reaches(h, round.place) {
      if oneIsEnough && h.enabled { return .one(h) }
      open.append(h)
    }
    if let nth { if open.count == nth { break } } else if open.count >= 8 && open.filter(\.enabled).count > 1 { break }
  }
  if open.isEmpty { return no(.covered, "Something else covers it.", hits) }
  if let nth {
    guard open.count >= nth else { return no(.notFound, "There are only \(open.count) of these.", open) }
    let h = open[nth - 1]
    return h.enabled ? .one(h) : no(.disabled, "It cannot be used now.", [h])
  }
  let usable = open.filter(\.enabled)
  if usable.count == 1 { return .one(usable[0]) }
  return usable.isEmpty ? no(.disabled, "It cannot be used now.", open) : no(.ambiguous, "More than one has this name.", open)
}

/// The one that has to be scrolled into view first. What is scrolled away inside a page looks covered.
private func away(_ n: Named, _ round: Round, _ why: Reason, _ wide: inout UInt64, _ end: UInt64, _ sight: Sight, _ check: () throws -> Void) throws -> Seen? {
  let here = matches(n, round.seen)
  if why == .covered { return here.count == 1 ? here[0] : nil }
  // All of the window is much to read: only when nothing is in view, and not in every round.
  guard why == .notFound, here.isEmpty, wide == 0 || (nowNs() < end && nowNs() - wide > 500_000_000) else { return nil }
  let whole = try sight.round([n], whole: true, check: check), all = matches(n, whole.seen), at = (n.nth ?? 1) - 1
  wide = nowNs()
  if !all.isEmpty && (!whole.complete || (all.count > 1 && n.nth == nil)) { throw Refused(.ambiguous, "More than one has this name.", near: all.prefix(8).map(\.near)) }
  return at < all.count ? all[at] : nil
}

/// Looks again and again until each name means exactly one element; nil when something was to be gone and is.
func search(_ wish: Wish, _ sight: Sight, check: () throws -> Void) throws -> (place: Whereabouts, hits: [Seen])? {
  var end = nowNs() + UInt64(wish.wait) * 1_000_000, wide: UInt64 = 0, brought = [AXUIElement?](repeating: nil, count: wish.named.count), missing = 0
  while true {
    var why = Refused(.changed, "It is still there.") // these words are STILL_THERE in src/server/desktop.step.ts
    try check()
    do {
      let round = try sight.round(wish.named, whole: false, check: check)
      if let pid = wish.pid, pid != Int(round.place.pid) { throw Refused(.otherApp, "Another app is in front.", near: []) }
      if wish.gone {
        missing = round.complete && matches(wish.named[0], round.seen).count < wish.named[0].nth ?? 1 ? missing + 1 : 0
        if missing == 2 { return nil } // a page that is drawn anew is empty for a moment
        if missing == 1 { try pause(40, check); continue }
      } else {
        var hits: [Seen] = []
        for (i, n) in wish.named.enumerated() {
          var choice = try choose(n, any: wish.any, round, brought: brought[i], sight, check)
          if case let .no(refused) = choice, wish.scroll, brought[i] == nil {
            do {
              if let far = try away(n, round, refused.code, &wide, end, sight, check) {
                try check() // the owner's hand may be on it by now
                sight.bring(far); brought[i] = far.el
                end = max(end, nowNs() + 400_000_000) // time to see it come
              }
            } catch let e as Refused where e.code == .ambiguous { choice = .no(e) }
          }
          switch choice {
          case let .one(s): hits.append(s)
          case let .no(refused): var r = refused; r.second = i == 1; throw r
          }
        }
        if hits.count == 2 && CFEqual(hits[0].el, hits[1].el) { throw bad("Both ends are the same element.") }
        try pause(40, check)
        if hits.allSatisfy({ sight.same($0, round.place) }) { return (round.place, hits) }
        why = Refused(.changed, "It keeps moving.")
      }
    } catch let e as Refused where [.notFound, .ambiguous, .covered, .disabled, .changed].contains(e.code) { why = e } // may be otherwise in the next round
    if nowNs() >= end { throw why }
    try pause(60, check)
  }
}

/// Level by level through a window. A `root` that is `first` is an open menu.
struct Root { let el: AXUIElement, clip: CGRect, first: Bool }
let findLimit = 2_500, findMs: UInt64 = 1_200

func gather(_ roots: [Root], _ named: [Named], limit: Int = findLimit, ms: UInt64 = findMs, read: (AXUIElement) -> Element?, check: () throws -> Void) throws -> (seen: [Seen], complete: Bool) {
  var queue = roots.map { (el: $0.el, clip: $0.clip, first: $0.first, inside: Int?.none) }, at = 0, seen: [Seen] = []
  let end = nowNs() + ms * 1_000_000, late = Late.count
  while at < queue.count {
    if at >= limit || nowNs() > end { return (seen, false) }
    try check()
    var next = queue[at]; at += 1
    guard let e = read(next.el) else { continue }
    // A menu hangs out of its window, and its items are not parts of what opened it.
    if e.role == kAXMenuRole { next.clip = .infinite; next.inside = nil; next.first = true }
    if e.role == kAXSheetRole { next.first = true }
    let f = e.frame ?? .zero, drawn = f.width > 0 && f.height > 0
    if drawn && !f.intersects(next.clip) { continue }
    if f.width > 1, f.height > 1, named.contains(where: { $0.fits(e.role, e.subrole) }) {
      seen.append(Seen(el: e.el, role: e.role, subrole: e.subrole, name: e.name(), frame: f, secure: e.secure, enabled: e.enabled, on: e.on, inside: next.inside, first: next.first))
      next.inside = seen.count - 1
    }
    if e.role == kAXScrollAreaRole && drawn && !next.clip.isInfinite { next.clip = next.clip.intersection(f) }
    // The items of a closed menu are in the tree too.
    if e.role == kAXMenuBarItemRole || (e.role == kAXMenuItemRole && boolean(axValue(e.el, kAXSelectedAttribute)) != true) { continue }
    queue += e.kids.map { ($0, next.clip, next.first, next.inside) }
  }
  return (seen, Late.count == late) // what did not answer may hold anything
}

/// The context menu that is open: not part of the window, but it has the focus.
func openMenu(_ pid: pid_t? = nil) -> AXUIElement? { focused(pid).map { ancestors($0, max: 8) }?.last { axValue($0, kAXRoleAttribute) as? String == kAXMenuRole } }

struct ScreenSight: Sight {
  let pin: Pin?, prepare: (Front) throws -> Void, reach: (Seen, Whereabouts) -> Bool

  func round(_ named: [Named], whole: Bool, check: () throws -> Void) throws -> Round {
    let front = try Front(pin)
    try prepare(front)
    let bar = axElement(axValue(front.root, kAXMenuBarAttribute))
    guard let display = Display.of(front.frame, in: Display.all()) else { throw Refused(.locked, "No display is on.") }
    let area = whole ? .infinite : Scene(front.id, frame: front.frame, display: display.frame, all: windows()).area
    let pulled = bar.map { axElements(axValue($0, kAXSelectedChildrenAttribute)).flatMap { axElements(axValue($0, kAXChildrenAttribute)) } } ?? []
    let top = named.contains { $0.kind == .menu } ? bar.map { axElements(axValue($0, kAXChildrenAttribute)) } ?? [] : []
    let roots = ([openMenu(pin?.pid)].compactMap { $0 } + pulled).map { Root(el: $0, clip: .infinite, first: true) }
      + [Root(el: front.window, clip: area, first: false)] + top.map { Root(el: $0, clip: .infinite, first: false) }
    let (seen, complete) = try gather(roots, named, read: Element.init, check: check)
    return Round(place: Whereabouts(pid: front.pid, windowId: front.id, frame: front.frame, bundleId: front.bundleId), seen: seen, complete: complete)
  }
  func reaches(_ s: Seen, _ place: Whereabouts) -> Bool { reach(s, place) }
  func same(_ s: Seen, _ place: Whereabouts) -> Bool {
    guard let front = try? Front(pin), front.id == place.windowId, near(front.frame, place.frame), let e = Element(s.el), let f = e.frame else { return false }
    return e.role == s.role && e.name() == s.name && e.enabled == s.enabled && near(f, s.frame)
  }
  func bring(_ s: Seen) { AXUIElementPerformAction(s.el, "AXScrollToVisible" as CFString) } // whether it worked shows in the next round
}
