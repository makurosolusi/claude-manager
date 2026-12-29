// A drag that ends in another place than it began in: where it may end, and what tells that the thing arrived. Eyes.swift judges both ends with it.
import AppKit

/// How long a drag stays over the end before the button is let go: programs show there where the thing will land.
let dropRestMs = 400
/// The least height of a title bar, and the least side of a free part worth aiming at.
private let titleBar: CGFloat = 28, leastSide: CGFloat = 20
/// How far around the pointer something may light up only because it is there.
private let pointerMark: CGFloat = 16
/// How much of the end's window is read to see what arrived. A larger one is told by its picture.
private let heldMax = 1_500, heldMs: UInt64 = 400

/// The end of a drag, as `find` saw it. `middle`: nothing there was named. `across`: it is not the place the drag begins in.
struct DropEnd {
  let on: On, frame: CGRect, middle: Bool, across: Bool

  static func front(_ on: On) throws -> Front { try on.zone == nil ? Front(Pin(pid: on.pid, windowId: on.windowId), nil) : Front(nil, on) }
  /// Still the same one at the same place.
  func front() throws -> Front {
    do {
      let front = try Self.front(on)
      guard near(front.frame, frame) else { throw changed }
      return front
    } catch let e as Refused where e.code != .never { throw changed }
  }
}

/// What `find` looks through for the end. Its menu bar is no part of it.
struct EndSight: Sight {
  let of: ScreenSight
  func round(_ named: [Named], whole: Bool, check: () throws -> Void) throws -> Round { try of.round(named, whole: whole, check: check) }
  func reaches(_ s: Seen, _ place: Whereabouts, for use: Use?) -> Bool { of.reaches(s, place, for: use) }
  func same(_ s: Seen, _ place: Whereabouts) -> Bool { of.same(s, place) }
  func bring(_ s: Seen) { of.bring(s) }
}

/// The windows in front of the end's own, or over its place.
func windowsOver(_ end: Front) -> [Win] {
  let all = windows()
  guard let zone = end.zone else { return Array(all.prefix { $0.id != end.id }) }
  return all.filter { $0.layer > zone.layer && $0.pid != end.pid }
}

/// The largest part of `all` that no cover touches.
func freePart(of all: CGRect, minus covers: [CGRect]) -> CGRect? {
  let covers = covers.map { $0.intersection(all) }.filter { $0.width > 0 && $0.height > 0 }
  let xs = Set([all.minX, all.maxX] + covers.flatMap { [$0.minX, $0.maxX] }).sorted()
  var best: CGRect?
  for (i, left) in xs.enumerated() {
    for right in xs.dropFirst(i + 1) where right - left >= leastSide {
      var top = all.minY
      for c in covers.filter({ $0.minX < right && $0.maxX > left }).sorted(by: { $0.minY < $1.minY }) + [CGRect(x: left, y: all.maxY, width: 0, height: 0)] {
        let part = CGRect(x: left, y: top, width: right - left, height: c.minY - top)
        if c.minY - top >= leastSide, part.width * part.height > best.map({ $0.width * $0.height }) ?? 0 { best = part }
        top = max(top, c.maxY)
      }
    }
  }
  return best
}

/// The free part of the end's content, without title bar and toolbar. `start`: what is dragged, when it lies there too.
func freePart(of end: Front, start: CGRect?, _ calls: PlaceCalls = world.places) -> CGRect? {
  let floating = Int(CGWindowLevelForKey(.dockWindow)), over = windowsOver(end), displays = calls.displays()
  return (end.zone == nil ? Display.of(end.frame, in: displays).map { [$0] } ?? [] : displays).compactMap { display -> CGRect? in
    var all = end.frame.intersection(calls.free(display))
    if end.zone == nil {
      let bars = axElements(calls.value(end.window, kAXChildrenAttribute)).filter { calls.value($0, kAXRoleAttribute) as? String == kAXToolbarRole }.compactMap(calls.frame)
      let top = max(end.frame.minY + titleBar, bars.filter { $0.minY <= end.frame.minY + titleBar }.map(\.maxY).max() ?? 0)
      all = all.intersection(CGRect(x: all.minX, y: top, width: all.width, height: max(0, all.maxY - top)))
    }
    guard !all.isEmpty else { return nil }
    // The Dock, for one, has a clear window over all of the display.
    var covers = over.filter { $0.layer < floating || !$0.frame.contains(display.frame) }.map(\.frame) + (start.map { [$0] } ?? [])
    if end.bundleId == Zone.desktop.bundleId, let roots = try? end.parts(calls).all {
      walk(roots, limit: heldMax, ms: heldMs) { if $0.role == kAXImageRole, let f = $0.frame { covers.append(f) }; return true }
    }
    return freePart(of: all, minus: covers)
  }.max { $0.width * $0.height < $1.width * $1.height }
}

/// The address a program tells, with the real path of the file. An Open or Save window gives a reference such as "/.file/id=…", which says nothing of the
/// folder it lies in. One that leads nowhere any more is no address, though Swift makes a URL of it that is no file and has an empty path.
func realURL(_ told: AnyObject?) -> URL? {
  guard let url = told as? NSURL, url.isFileReferenceURL() else { return told as? URL }
  return url.filePathURL
}
/// What a thing tells of its file. `gone`: a reference that leads nowhere any more, which is not the same as telling nothing.
enum Address {
  case url(URL), gone
  init?(_ told: AnyObject?) {
    if let url = realURL(told) { self = .url(url) } else if told is NSURL { self = .gone } else { return nil }
  }
}
/// The file or folder that something in a window of Finder or on the desktop stands for. In a list its row may tell it only in a part.
func itemAddress(_ el: AXUIElement, _ calls: PlaceCalls = world.places) -> Address? {
  for e in ancestors(el, max: 5) {
    let role = calls.value(e, kAXRoleAttribute) as? String ?? ""
    if listRoles.contains(role) || [kAXScrollAreaRole, kAXWindowRole, kAXApplicationRole].contains(role) { return nil }
    if let address = Address(calls.value(e, kAXURLAttribute)) { return address }
    if role == kAXRowRole {
      var address: Address?
      walk([e], limit: 20, ms: 100) { address = Address(calls.value($0.el, kAXURLAttribute)); return address == nil }
      return address
    }
  }
  return nil
}
func itemURL(_ el: AXUIElement, _ calls: PlaceCalls = world.places) -> URL? {
  if case let .url(url)? = itemAddress(el, calls) { return url } else { return nil }
}
private func isProgram(_ url: URL) -> Bool { url.pathExtension.lowercased() == "app" }
/// A thing let go here goes into something of its own, not into the window.
func takesDrops(_ el: AXUIElement, in end: Front) -> Bool {
  end.bundleId == Zone.desktop.bundleId && itemURL(el).map { $0.hasDirectoryPath || isProgram($0) } == true
}
/// `Opens` of a program's icon in Finder or on the desktop. Nil: it is none.
func programOpens(_ el: AXUIElement, in end: Front, _ calls: PlaceCalls = world.places) throws -> Json? {
  guard end.bundleId == Zone.desktop.bundleId, let url = itemURL(el, calls), isProgram(url) else { return nil }
  let it = try opens(url, calls)
  // Where a look inside is not allowed, only the name on the icon is known.
  return it["kind"] as? String == "program" ? it : ["kind": "program", "app": clean(url.deletingPathExtension().lastPathComponent)]
}

/// Both windows of a drag under watch: made right before the press, asked right after the release.
final class CrossingWatch {
  private let start: AXUIElement, end: Front, drop: Element, at: CGPoint, source: CGWindowID, calls: WitnessCalls, check: () throws -> Void
  /// What lies beside the start: a list that only scrolled moves both.
  private let beside: AXUIElement?
  private var before = Crossing(), beforeNs = nowNs(), windows: Set<CGWindowID> = [], isBehind = false, active: pid_t?

  init(start: AXUIElement, in source: CGWindowID, end: Front, drop: Element, at: CGPoint, calls: WitnessCalls, check: @escaping () throws -> Void) throws {
    self.start = start; self.source = source; self.end = end; self.drop = drop; self.at = at; self.calls = calls; self.check = check
    beside = axElement(calls.read(start, kAXParentAttribute)).flatMap { up in axElements(calls.read(up, kAXChildrenAttribute)).prefix(20).first { !CFEqual($0, start) && calls.frame($0) != nil } }
    let all = calls.windows()
    windows = ofEnd(all); isBehind = behind(all); active = calls.active()
    before = try look(whole: true, first: true)
  }

  func verdict(_ ledgers: Ledgers) throws -> Verdict {
    let lights = pressable.contains(drop.role) || [kAXRowRole, "AXCell", kAXImageRole, dockItemRole].contains(drop.role)
    let marked = [CGRect(origin: at, size: .zero).insetBy(dx: -pointerMark, dy: -pointerMark)] + (lights ? drop.frame.map { [$0] } ?? [] : [])
    return try ledgers.use(end.id, end.pid) { ledger in
      ledger.see(at: beforeNs, Witness(window: before.window, tiles: before.tiles))
      ledger.step(at: nowNs())
      return try crossed(before, marked: marked, &ledger, now: nowNs, sleep: { try pause($0 / 1_000_000, check) }, look: { try look(whole: $0, first: false) })
    }
  }

  private func ofEnd(_ all: [Win]) -> Set<CGWindowID> { Set(all.filter { $0.pid == end.pid }.map(\.id)) }
  private func behind(_ all: [Win]) -> Bool { all.first { $0.id == source || $0.id == end.id }?.id != end.id }

  private func look(whole: Bool, first: Bool) throws -> Crossing {
    try check()
    var now = Crossing()
    let all = calls.windows(), picture = end.id == kCGNullWindowID ? nil : Beside { [calls, end] in try calls.tiles(end.id, $0) }
    now.window = all.first { $0.id == end.id && $0.pid == end.pid }?.frame
    if whole {
      let answer = calls.role(start).0
      now.startThere = answer == .success ? true : answer == .invalidUIElement ? false : nil
      if now.startThere == true, let f = calls.frame(start) {
        let from = beside.map(calls.frame) ?? .zero
        now.start = from.map { f.offsetBy(dx: -$0.minX, dy: -$0.minY) }
      }
      if end.zone != .menubar, let roots = try? end.parts().all {
        var held: [Crossing.Kind: Int] = [:]
        let late = Late.count, all = walk(roots, limit: heldMax, ms: heldMs) { held[Crossing.Kind(role: $0.role, name: $0.label), default: 0] += 1; return true }
        if all, Late.count == late { now.holds = held }
      }
      if fieldRoles.contains(drop.role), !drop.secure { now.count = integer(calls.read(drop.el, kAXNumberOfCharactersAttribute)) }
      func sheets(_ of: Crossing) -> Int { of.holds?.reduce(0) { $0 + ($1.key.role == kAXSheetRole ? $1.value : 0) } ?? 0 }
      now.asks = !first && (!ofEnd(all).isSubset(of: windows) || sheets(now) > sheets(before))
    }
    // The owner's pointer lights up what it goes over, and a window that came to the front looks different.
    if let tiles = try picture?.wait(check), first || (calls.active() == active && behind(all) == isBehind && calls.pointer().map { hypot($0.x - at.x, $0.y - at.y) <= 1 } != false) { now.tiles = tiles }
    return now
  }
}
