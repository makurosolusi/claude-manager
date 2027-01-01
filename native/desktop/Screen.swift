// The whole screen as a person sees it: a picture of each display and the list of its windows. A picture shows only windows that were judged in
// the same round, so what we know nothing of is missing, not shown. What is left out is counted; no name of it goes anywhere, also not to a log.
import AppKit

/// The macOS calls this needs, so that a test can stand in for them.
struct ScreenCalls {
  var places: PlaceCalls
  /// Every drawn window of every layer, front to back: also the menu bar, the Dock and the desktop.
  var drawn: () -> [Win]
  /// The field a password is typed into now, if any. Nil: one is typed somewhere, and nobody knows where.
  var typed: () -> [CGRect]?
  var mayShoot: () -> Bool
  /// The whole display with these windows and nothing else, in so many seconds.
  var picture: (Display, [CGWindowID], _ seconds: Double) throws -> CGImage
  var pack: (CGImage, _ quality: Double) throws -> Data

  static func macOS(_ camera: Camera) -> ScreenCalls {
    ScreenCalls(places: world.places, drawn: {
      // Without the pointer: it is a window too, and each move of it would count as a change.
      let pointer = Int(CGWindowLevelForKey(.cursorWindow))
      return (CGWindowListCopyWindowInfo(.optionOnScreenOnly, kCGNullWindowID) as? [Json] ?? []).compactMap(Win.init).filter { $0.layer < pointer }
    }, typed: { SecureFields().frames(secureInput: secureInputOn()) }, mayShoot: CGPreflightScreenCaptureAccess, picture: camera.display, pack: jpeg)
  }
}

/// For the password fields of all programs together.
private let fieldsNs: UInt64 = 900_000_000
/// All pictures together, as they are sent. The rest of a frame (`frameMax`) is for the list.
private let picturesMax = 6 * 1024 * 1024

struct WholeScreen {
  /// `check`: throws when nobody waits for the answer any more. `endNs`: when all but the packing must be done.
  let calls: ScreenCalls, check: () throws -> Void, endNs: UInt64

  /// What is there at one moment. `fine`: the drawn windows that may be shown. `never`: how many windows agents may not see.
  private struct Round {
    let displays: [Display], drawn: [Win], open: [Open], fine: [Win], never: Int
    /// Programs that did not answer, so that not all of their titles could be judged.
    let late: Set<pid_t>

    func same(_ o: Round) -> Bool {
      let a = drawn.sorted { $0.id < $1.id }, b = o.drawn.sorted { $0.id < $1.id }
      return displays == o.displays && a.count == b.count && zip(a, b).allSatisfy { $0.id == $1.id && near($0.frame, $1.frame) } && Set(fine.map(\.id)) == Set(o.fine.map(\.id))
    }
    /// The displays where these programs have something.
    func displays(of pids: Set<pid_t>) -> Set<CGDirectDisplayID> {
      Set(displays.filter { d in drawn.contains { pids.contains($0.pid) && $0.frame.intersects(d.frame) } }.map(\.id))
    }
  }

  /// `pictures` false: only the list, at once. No program is asked for its whole tree, as there is nothing to paint black.
  func look(pictures: Bool = true) throws -> Json {
    var late: Set<pid_t> = []
    for last in [false, true] {
      var now = try round()
      guard pictures, calls.mayShoot() else { return answer(now, without: now.late) }
      if try waitedForPages(now.fine) { now = try round() }
      late.formUnion(now.late)
      let front = calls.places.front()?.pid
      let before = try secrets(now, front, but: late)
      late.formUnion(before.late)
      let fine = now.fine.filter { !late.contains($0.pid) }
      var shots: [(display: Display, image: CGImage)] = []
      do {
        for d in now.displays where !before.blind.contains(d.id) {
          try go()
          shots.append((d, try calls.picture(d, fine.filter { $0.frame.intersects(d.frame) }.map(\.id), min(2, Double(endNs - min(endNs, nowNs())) / 1e9))))
        }
      } catch let e as Refused where e.code == .permission { return answer(now, without: late) }
      let after = try secrets(now, calls.places.front()?.pid, but: late), then = try round()
      let slow = after.late.union(then.late).subtracting(late), same = now.same(then)
      late.formUnion(slow)
      if !last && (!same || !slow.isEmpty) { continue }
      guard same else { throw Refused(.changed, "The windows changed while the picture was taken.") }
      // Fields that are not known now may be in a picture that was taken already.
      let blind = after.blind.union(then.displays(of: slow))
      let done = try shots.filter { !blind.contains($0.display.id) }.map { ($0.display.id, try painted($0.image, of: $0.display.frame, black: before.black + after.black)) }
      let images = try packed(done.map(\.1), calls.pack)
      return answer(then, without: late, Dictionary(uniqueKeysWithValues: zip(done.map(\.0), images)))
    }
    throw Refused(.changed, "The windows changed while the picture was taken.")
  }

  private func go() throws {
    try check()
    guard nowNs() < endNs else { throw Refused(.helper, "The look took too long and was ended.") }
  }

  /// macOS draws the menu bar itself: no program, no password field, and it answers no question.
  private func isMacOS(_ w: Win) -> Bool { w.owner == "Window Server" && calls.places.program(w.pid) == nil }

  /// Every window is asked for anew, and `isNever` for each of them.
  private func round() throws -> Round {
    let places = calls.places, displays = places.displays(), running = places.running(), drawn = calls.drawn()
    guard !displays.isEmpty else { throw Refused(.locked, "No display is on.") }
    guard !running.isEmpty else { throw Refused(.helper, "macOS did not name its programs in time.") }
    var late: Set<pid_t> = [], asking = places
    func noting<T>(_ el: AXUIElement, _ read: () -> T) -> T {
      let before = Late.count, v = read()
      if Late.count != before { late.insert(axPid(el)) }
      return v
    }
    asking.running = { running }; asking.drawn = { drawn }
    asking.value = { el, name in noting(el) { places.value(el, name) } }
    asking.frame = { el in noting(el) { places.frame(el) } }
    let open = try Places(calls: asking, check: go).open(), allowed = Set(open.windows.map(\.win.id))
    var fine: [Win] = [], never = open.hidden, told: [pid_t: [(frame: CGRect, title: String)]] = [:]
    for w in drawn {
      // `open` has judged those that a person calls a window.
      if w.layer == 0 && min(w.frame.width, w.frame.height) >= windowMin && running.contains(where: { $0.pid == w.pid }) {
        if allowed.contains(w.id) { fine.append(w) }
        continue
      }
      try go()
      if places.never(w.pid, w.owner, [w.title]) { never += 1; continue }
      let own = isMacOS(w) ? [] : told[w.pid] ?? axElements(asking.value(AXUIElementCreateApplication(w.pid), kAXWindowsAttribute)).compactMap { el in
        asking.frame(el).map { ($0, asking.value(el, kAXTitleAttribute) as? String ?? "") }
      }
      told[w.pid] = own
      if places.never(w.pid, w.owner, own.filter { near($0.frame, w.frame) }.map(\.title)) { never += 1 } else { fine.append(w) }
    }
    return Round(displays: displays, drawn: drawn, open: open.windows, fine: fine, never: never, late: late)
  }

  /// Chrome and what is built like it may tell of no password field until it was asked for its whole tree. True when that took a while.
  private func waitedForPages(_ fine: [Win]) throws -> Bool {
    let pids = Set(fine.filter { !isMacOS($0) }.map(\.pid))
    for pid in pids { try world.whole.ask(pid, may: check) }
    let asked = pids.compactMap(world.whole.asked).max()
    var waited = false
    try untilWhole(asked: { _ in asked }, pause: { waited = true; try pause(50, go) }, {}, lacks: { _ in true })
    return waited
  }

  /// The password fields, the program in front first. `late`: programs whose fields were not all found in time. `blind`: displays where a
  /// password is typed at a place that nobody knows.
  private func secrets(_ now: Round, _ front: pid_t?, but known: Set<pid_t>) throws -> (black: [CGRect], late: Set<pid_t>, blind: Set<CGDirectDisplayID>) {
    let area = now.displays.reduce(CGRect.null) { $0.union($1.frame) }, tree = calls.places.tree, end = min(nowNs() + fieldsNs, endNs)
    var pids: [pid_t] = [], black: [CGRect] = [], late: Set<pid_t> = []
    for w in now.fine.filter({ $0.pid == front }) + now.fine where !pids.contains(w.pid) && !known.contains(w.pid) && !isMacOS(w) { pids.append(w.pid) }
    for pid in pids {
      try check()
      if world.whole.isChromeLike(pid) { for w in now.fine where w.pid == pid && nowNs() < end { refresh(pid, window: w.frame) } }
      // One that was never asked for its whole tree came while we waited for that of others.
      guard nowNs() < end, world.whole.chromeLike(pid) != nil else { late.insert(pid); continue }
      let before = Late.count, roots = axElements(calls.places.value(AXUIElementCreateApplication(pid), kAXWindowsAttribute))
      var placeless = false
      let whole = walk(roots, limit: .max, ms: (end - min(end, nowNs())) / 1_000_000, within: area, listing: Listing(.fields, tree)) {
        if $0.secure { if let f = $0.frame { black.append(f) } else { placeless = true } }
        return true
      }
      if !whole || placeless || Late.count != before { late.insert(pid) }
    }
    if let typed = calls.typed() { return (black + typed, late, []) }
    let blind = front.map { now.displays(of: [$0]) } ?? []
    return (black, late, blind.isEmpty ? Set(now.displays.map(\.id)) : blind)
  }

  private func answer(_ r: Round, without late: Set<pid_t>, _ images: [CGDirectDisplayID: String] = [:]) -> Json {
    let named = Set(r.open.map(\.win.id)), windows = r.open.filter { !late.contains($0.app.pid) }
    let slow = r.open.count - windows.count + r.fine.filter { late.contains($0.pid) && !named.contains($0.id) }.count
    return ["displays": r.displays.map { d in
      var v: Json = ["id": Int(d.id), "frame": rect(d.frame)]
      v["image"] = images[d.id]
      return v
    }, "windows": windows.map { o in
      var v: Json = ["app": o.app.app, "bundleId": o.app.bundleId, "title": o.title, "frame": rect(o.win.frame), "display": Int(Display.of(o.win.frame, in: r.displays)?.id ?? 0)]
      if o.away { v["away"] = true }
      return v
    }, "leftOut": r.never + slow]
  }
}

/// The pictures as text. Too large: once more with a lower quality, and then without the last ones.
private func packed(_ all: [CGImage], _ pack: (CGImage, Double) throws -> Data) throws -> [String] {
  var out: [String] = []
  for quality in [0.55, 0.35] {
    out = try all.map { try pack($0, quality).base64EncodedString() }
    if out.reduce(0, { $0 + $1.utf8.count }) <= picturesMax { return out }
  }
  while out.reduce(0, { $0 + $1.utf8.count }) > picturesMax { out.removeLast() }
  return out
}
