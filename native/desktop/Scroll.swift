// Scrolls to an edge, or until a name lies in view. The scroll bar is set where there is one; in front the wheel does it elsewhere.
import AppKit

private let setsMax = 10, wheelsMax = 30, viewsMax = 40
/// What a program needs to draw after a scroll. A list that loads more does it then.
private let settlesMs = 100
/// The last part of the time stays for the answer: whoever searches longer would get none.
private let spareNs: UInt64 = 1_700_000_000
/// How many elements are looked at to see whether anything moved.
private let marksMax = 40

extension BehindEngine {
  // MARK: to an edge

  func scroll(to edge: Edge, _ aim: Aim, _ still: () throws -> Void, _ deadlineNs: UInt64) throws -> Bool {
    // The bar found from a web page may be the page's, not that of a list inside it.
    if aim.web, aim.hand == nil { return try scrollPage(to: edge, aim, still, deadlineNs) }
    if !aim.web, let bar = try bar(vertical: edge.isVertical, from: aim.el) {
      func isThere() -> Bool { place(bar.el).map { sameNumber($0, edge.place) } == true }
      if isThere() { throw isAtEnd(edge) }
      for _ in 0..<setsMax {
        try still()
        guard try left(deadlineNs, { calls.set(bar.el, kAXValueAttribute, edge.place as CFNumber) }) else { return false }
        guard try comes(deadlineNs, isThere) else {
          if place(bar.el) == bar.now { break } // it takes no value
          continue
        }
        try pause(settlesMs, deadlineNs)
        if isThere() { return true }
      }
    }
    guard aim.hand != nil else {
      if began { return true } // the judge reads where it stands
      throw cannotScroll
    }
    // In a page the last thing at that end tells where it stands, as from behind. The wheel brings nothing that lies beside the view.
    func isThere() throws -> Bool {
      guard aim.web, aim.role != kAXWindowRole, let view = try pageView(aim), !view.isEmpty else { return false }
      let across: ClosedRange<Double> = edge.isVertical ? view.minX...view.maxX : view.minY...view.maxY
      found = try answered { outermost(in: aim.el, at: edge, view: view, across: across, value: calls.read, frame: calls.frame) }
      return found.map { endShows($0, of: aim.el, at: edge, value: calls.read, frame: calls.frame) == true } == true
    }
    if try isThere() { throw isAtEnd(edge) }
    let far = edge.place == 1 ? scrollMax : -scrollMax
    var quiet = 0, wheels = 0
    while quiet < 2, wheels < wheelsMax, nowNs() + spareNs < deadlineNs {
      wheels += 1
      quiet = try wheel(edge.isVertical ? .wheel(dx: 0, dy: far) : .wheel(dx: far, dy: 0), aim, still, deadlineNs) ? 0 : quiet + 1
      if try isThere() { return true }
    }
    return true // the judge reads where it stands
  }

  /// The part of a page's element that can be seen.
  private func pageView(_ aim: Aim) throws -> CGRect? {
    try answered { climb(aim.el).reduce(calls.frame(aim.el)) { seen, at in
      guard [kAXScrollAreaRole, kAXWindowRole].contains(at.role), let f = calls.frame(at.el) else { return seen }
      return seen?.intersection(f)
    } }
  }

  /// In a page from behind the last thing at that end is brought into view, and looked for again: a list may load more then. The judge looks at `found`.
  /// Until it moves, a slow page is waited for as long as the judge would; only one that stands still then takes no scroll.
  private func scrollPage(to edge: Edge, _ aim: Aim, _ still: () throws -> Void, _ deadlineNs: UInt64) throws -> Bool {
    guard aim.role != kAXWindowRole else { throw cannotScrollPage } // the browser's own parts lie around the page
    guard let view = try pageView(aim), !view.isEmpty else { throw cannotScrollPage }
    func side(_ f: CGRect) -> (from: Double, to: Double) { edge.isVertical ? (f.minX, f.maxX) : (f.minY, f.maxY) }
    var across: ClosedRange<Double> = -.infinity ... .infinity
    func last() throws -> AXUIElement? { try answered { outermost(in: aim.el, at: edge, view: view, across: across, value: calls.read, frame: calls.frame) } }
    func isThere(_ el: AXUIElement) -> Bool { endShows(el, of: aim.el, at: edge, value: calls.read, frame: calls.frame) == true }
    var brought = 0, scrolls = false
    while let el = try last() {
      found = el
      if isThere(el) {
        guard brought > 0 else { throw isAtEnd(edge) }
        return true
      }
      guard brought < setsMax, nowNs() + spareNs < deadlineNs else { return true } // the judge sees that it is not there
      let was = calls.frame(el)
      try still()
      let answer = try out(deadlineNs) { calls.act(el, "AXScrollToVisible") }
      brought += 1
      if answer == .invalidUIElement { continue } // made anew meanwhile
      if answer == .actionUnsupported { if brought > 1 { return true }; throw cannotScrollPage }
      func moves() -> Bool { calls.frame(el) != was }
      let seen = side(view), beside = was.map(side).map { $0.to <= seen.from || $0.from >= seen.to } == true
      let now = nowNs(), rest = deadlineNs - min(deadlineNs, now + spareNs), moved = try scrolls || beside ? comes(deadlineNs, moves) : comes(deadlineNs, within: min(reachMostNs, rest), moves)
      if moved {
        scrolls = true
        _ = try comes(deadlineNs) { isThere(el) }
        try pause(settlesMs, deadlineNs)
      }
      // What still lies beside the view just as far, as a link that only the keyboard brings up, is no end of the page.
      if beside, let was = was.map(side), let at = calls.frame(el).map(side), at == was {
        if at.to <= seen.from, at.to > across.lowerBound { across = at.to...across.upperBound; continue }
        if at.from >= seen.to, at.from < across.upperBound { across = across.lowerBound...at.from; continue }
      }
      guard moved else {
        if scrolls { return true }
        throw cannotScrollPage
      }
    }
    if brought > 0 { return true }
    throw cannotScrollPage
  }

  /// Whether anything moved.
  private func wheel(_ move: Hand, _ aim: Aim, _ still: () throws -> Void, _ deadlineNs: UInt64) throws -> Bool {
    let old = marks(aim.el)
    try still()
    try byHand(move, aim)
    try pause(settlesMs, deadlineNs)
    return marks(aim.el) != old
  }
  /// Where the element and the first things in it lie.
  private func marks(_ el: AXUIElement) -> [CGRect] {
    var all = [el], at = 0
    while at < all.count, all.count < marksMax { all += axElements(calls.read(all[at], kAXChildrenAttribute)); at += 1 }
    return all.prefix(marksMax).compactMap(calls.frame)
  }

  // MARK: until a name

  /// Looks in what the element is scrolled in, or in the whole window. What is there already only comes into view; a list that makes its rows as
  /// they come near goes down one view at a time.
  func scroll(until name: Named, _ aim: Aim, _ still: () throws -> Void, _ deadlineNs: UInt64) throws -> Bool {
    let up = try answered { climb(aim.el) }
    guard let area = (up.first { $0.role == kAXScrollAreaRole } ?? up.last)?.el, let view = calls.frame(area) else { throw cannotScroll }
    var seen: [Seen] = [], wasCut = false, quiet = 0
    /// `whole`: also what is scrolled away.
    func look(whole: Bool) throws -> AXUIElement? {
      let got = try gathered([Root(el: area, clip: whole ? .infinite : view, first: false)], [name], whole: whole, calls.listing) { try goesOn(deadlineNs) }
      let hits = matches(name, got.seen)
      seen = got.seen; wasCut = wasCut || !got.complete
      guard name.nth != nil || hits.count < 2 else { throw Refused(.ambiguous, "More than one has this name.", near: hits.prefix(8).map(\.near)) }
      guard hits.count >= name.nth ?? 1 else { return nil }
      // There may be a second one in the part nobody saw, but a scroll changes nothing.
      guard got.complete || isOnly(hits, name) else { throw Refused.partly(hits) }
      return hits[(name.nth ?? 1) - 1].el
    }
    /// One view further. False: nothing moved.
    func down() throws -> Bool {
      if !aim.web, let bar = try? bar(vertical: true, from: aim.el) {
        guard (1 - bar.now) * bar.hidden >= 0.5 else { return false }
        try still()
        // Of a list that does not tell its length the views share the whole way, so that no part is jumped over that could have been read.
        let new = min(1, bar.now + (bar.isGuess ? 1 / Double(viewsMax) : bar.seen * 0.9 / bar.hidden))
        _ = try left(deadlineNs) { calls.set(bar.el, kAXValueAttribute, new as CFNumber) }
        guard try comes(deadlineNs, { place(bar.el) != bar.now }) else { return false }
        try pause(settlesMs, deadlineNs)
        return true
      }
      guard aim.hand != nil else { return false }
      return try wheel(.wheel(dx: 0, dy: view.height * 0.9), aim, still, deadlineNs)
    }

    var hit = try look(whole: true), views = 0
    while hit == nil, quiet < 2, views < viewsMax, nowNs() + spareNs < deadlineNs {
      views += 1
      quiet = try down() ? 0 : quiet + 1
      if quiet == 0 { hit = try look(whole: name.nth != nil) }
    }
    guard let hit else {
      let end = began ? " The list stays where the search ended." : "", cut = wasCut || quiet < 2 ? " Not all of it could be read." : ""
      throw Refused(.notFound, "Nothing there has this name.\(cut)\(end)", near: nearby(name, seen))
    }
    found = hit
    func isThere() -> Bool { liesInView(hit, value: calls.read, frame: calls.frame) == true }
    if isThere() { return true }
    try bringIntoView(hit, FarCalls(value: calls.read, frame: calls.frame, act: { [self] el, action in noting(calls.act(el, action)) }, set: { [self] el, name, value in noting(calls.set(el, name, value)) })) {
      try still()
      try goesOn(deadlineNs)
    }
    _ = try comes(deadlineNs, isThere)
    return true
  }
  private func noting(_ answer: AXError) -> AXError {
    if answer == .success { began = true }
    return answer
  }
}
