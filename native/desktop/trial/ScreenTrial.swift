// The whole screen against a made-up Mac: no real window is read and no picture taken.
import AppKit

/// Each picture is white, one pixel for each point, so what was painted black can be told.
private final class MadeUpDisplays {
  typealias W = MadeUpMac.Window
  let mac: MadeUpMac
  /// Password fields by the id of their window; nil: the program does not say where it is.
  var fields: [Int: CGRect?] = [:]
  /// Programs that hang, those whose tree takes longer than there is time, and those that tell Accessibility of no window.
  var hangs: Set<pid_t> = [], drags: Set<pid_t> = [], silent: Set<pid_t> = []
  var typed: [[CGRect]?] = [[]], mayShoot = true, refused = false, size: (Double) -> Int = { _ in 10 }
  /// Windows of macOS itself, as [layer, id].
  var system: [(layer: Int, id: Int)] = []
  var onShot: (MadeUpDisplays, _ count: Int) -> Void = { _, _ in }
  /// What came out: the windows each picture was given, whether all their programs had been judged since the windows were last listed, the painted pictures and their qualities.
  var shots: [(display: Int, ids: [Int])] = [], judged = true, painted: [CGImage] = [], qualities: [Double] = [], ended = false
  private var asked: Set<pid_t> = []
  private static let fieldBase: pid_t = 34_000_000
  static let system: pid_t = 4_300_099

  init(_ windows: [W], front: pid_t = MadeUpMac.letter) { mac = MadeUpMac(windows); mac.front = front }

  private var calls: ScreenCalls {
    var places = mac.calls
    let never = places.never, value = places.value
    places.never = { [self] pid, app, titles in asked.insert(pid); return never(pid, app, titles) }
    places.value = { [self] el, name in
      if hangs.contains(axPid(el)) || axPid(el) == Self.system { Late.note(.cannotComplete); return nil }
      return silent.contains(axPid(el)) ? nil : value(el, name)
    }
    places.tree.value = { _, _ in nil }
    places.tree.read = { [self] el in
      let pid = axPid(el)
      if let id = fields.keys.first(where: { pid == Self.fieldBase + pid_t($0) }) {
        let at = fields[id]!, e = Element(fake: el, role: kAXTextFieldRole, subrole: kAXSecureTextFieldSubrole, name: "", frame: at ?? .zero, kids: [], enabled: true)
        return at == nil ? Element(nowhere: e) : e
      }
      guard let w = mac.windows.first(where: { CFEqual(MadeUpMac.el($0.id), el) }) else { return nil }
      if drags.contains(w.pid) { usleep(950_000) }
      return Element(fake: el, role: kAXWindowRole, subrole: "", name: w.title, frame: w.frame, kids: [AXUIElementCreateApplication(Self.fieldBase + pid_t(w.id))], enabled: true)
    }
    return ScreenCalls(places: places, drawn: { [self] in
      asked = []
      return system.compactMap { Win([kCGWindowNumber as String: $0.id, kCGWindowOwnerPID as String: Int(Self.system), kCGWindowOwnerName as String: "Window Server", kCGWindowLayer as String: $0.layer,
                                      kCGWindowBounds as String: CGRect(x: 0, y: 0, width: 1200, height: 24).dictionaryRepresentation] as Json) } + places.drawn()
    }, typed: { [self] in typed.count > 1 ? typed.removeFirst() : typed[0] }, mayShoot: { [self] in mayShoot }, picture: { [self] d, ids, _ in
      if refused { throw Refused(.permission, "Screen Recording is off.") }
      shots.append((Int(d.id), ids.map(Int.init)))
      judged = judged && ids.allSatisfy { id in asked.contains(mac.windows.first { $0.id == Int(id) }?.pid ?? Self.system) }
      let c = CGContext(data: nil, width: Int(d.frame.width), height: Int(d.frame.height), bitsPerComponent: 8, bytesPerRow: 0, space: CGColorSpace(name: CGColorSpace.sRGB)!, bitmapInfo: CGImageAlphaInfo.premultipliedFirst.rawValue | CGBitmapInfo.byteOrder32Little.rawValue)!
      c.setFillColor(CGColor(red: 1, green: 1, blue: 1, alpha: 1)); c.fill(d.frame.offsetBy(dx: -d.frame.minX, dy: -d.frame.minY))
      onShot(self, shots.count)
      return c.makeImage()!
    }, pack: { [self] image, quality in painted.append(image); qualities.append(quality); return Data(count: size(quality)) })
  }
  func look(ms: UInt64 = 7_500, pictures: Bool = true) throws -> Json {
    try WholeScreen(calls: calls, check: { [self] in if ended { throw Refused(.helper, "The look was ended.") } }, endNs: nowNs() + ms * 1_000_000).look(pictures: pictures)
  }
  /// Whether this point of the picture is black, in the picture's own pixels from its top left.
  func isBlack(_ picture: Int, _ x: Int, _ y: Int) -> Bool {
    guard painted.indices.contains(picture), let d = painted[picture].dataProvider?.data as Data? else { return false }
    return d[y * painted[picture].bytesPerRow + x * 4] == 0
  }
}
private extension Element {
  init(nowhere e: Element) {
    el = e.el; role = e.role; subrole = e.subrole; title = ""; about = ""; help = ""; hint = ""; frame = nil; kids = []; trash = false; enabled = true
  }
}

func screenTest() -> Never {
  var out: [String: Bool] = [:]
  // Every program runs and none is like Chrome.
  world.whole = WholeTree(calls: WholeTreeCalls(started: { _ in 1 }, chromeLike: { _ in false }, isOn: { _, _ in false }, set: { _, _, _ in .success }))
  typealias W = MadeUpMac.Window
  let left = CGRect(x: 100, y: 100, width: 400, height: 300), right = CGRect(x: 1300, y: 0, width: 500, height: 400)
  let letter = W(id: 10, pid: MadeUpMac.letter, title: "Letter", frame: left), ideas = W(id: 11, pid: MadeUpMac.notes, title: "Ideas", frame: right)
  func windows(_ v: Json?) -> [Json] { v?["windows"] as? [Json] ?? [] }
  func titles(_ v: Json?) -> [String] { windows(v).compactMap { $0["title"] as? String } }
  func leftOut(_ v: Json?) -> Int { integer(v?["leftOut"]) ?? -1 }
  /// The displays that have a picture.
  func pictured(_ v: Json?) -> [Int] { (v?["displays"] as? [Json] ?? []).filter { $0["image"] is String }.compactMap { integer($0["id"]) } }
  func text(_ v: Json?) -> String { v.flatMap { try? JSONSerialization.data(withJSONObject: $0) }.map { String(decoding: $0, as: UTF8.self) } ?? "" }

  // 1: two displays
  let two = MadeUpDisplays([letter, ideas]), both = try? two.look()
  out["1 each display has its picture, and each window its display"] = pictured(both) == [1, 2] && two.shots.map(\.ids) == [[10], [11]] && windows(both).map { integer($0["display"]) } == [1, 2] && titles(both) == ["Letter", "Ideas"]
  let firstWindow = windows(both).first, firstDisplay = (both?["displays"] as? [Json])?.last
  out["1 the answer has the form that was agreed"] = NSDictionary(dictionary: firstWindow ?? [:]) == ["app": "TextEdit", "bundleId": "com.apple.TextEdit", "title": "Letter", "frame": ["x": 100, "y": 100, "w": 400, "h": 300], "display": 1]
    && firstDisplay?["frame"] as? NSDictionary == ["x": 1200, "y": -100, "w": 1601, "h": 1000] && leftOut(both) == 0 && both?.count == 3
  out["1 every window in a picture was judged in the same round"] = two.judged && two.shots.count == 2
  let away = MadeUpDisplays([letter, ideas, W(id: 12, pid: MadeUpMac.letter, title: "Small", frame: left, minimised: true), W(id: 13, pid: MadeUpMac.letter, title: "Far", frame: left, elsewhere: true)])
  away.mac.hidden = [MadeUpMac.notes]
  let put = try? away.look()
  out["1 minimised, hidden and those on another desktop are listed as away, and in no picture"] = Dictionary(uniqueKeysWithValues: zip(titles(put), windows(put).map { boolean($0["away"]) })) == ["Letter": nil, "Ideas": true, "Small": true, "Far": true] && away.shots.map(\.ids) == [[10], []]

  // 2, 3: what agents may never see
  let secret = W(id: 20, pid: MadeUpMac.never, title: "Vault of Ann", frame: left), over = MadeUpDisplays([secret, letter]), seen = try? over.look()
  out["2 a forbidden window over another is counted, and the picture was given only the other"] = leftOut(seen) == 1 && titles(seen) == ["Letter"] && over.shots.map(\.ids) == [[10], []] && over.judged
  out["2 nothing in the answer names it"] = !text(seen).isEmpty && !["Vault", "SecurityAgent"].contains(where: text(seen).contains)
  let page = MadeUpDisplays([W(id: 21, pid: MadeUpMac.notes, title: "Mouse & keyboard - claude-manager", frame: right, drawnTitle: "Tab"), letter]), hiddenPage = try? page.look()
  out["2 the title the program tells is enough, also when macOS draws another"] = leftOut(hiddenPage) == 1 && titles(hiddenPage) == ["Letter"] && page.shots.map(\.ids) == [[10], []]
  let turns = MadeUpDisplays([ideas, letter])
  turns.onShot = { s, n in if n == 1 { s.mac.windows[0] = W(id: 11, pid: MadeUpMac.notes, title: "Mouse & keyboard - claude-manager", frame: right) } }
  let turned = try? turns.look()
  out["2 one that becomes forbidden while the picture is taken is not in the one that is sent"] = turns.shots.map(\.ids) == [[10], [11], [10], []] && leftOut(turned) == 1 && titles(turned) == ["Letter"]
  let more = MadeUpDisplays([secret, letter, W(id: 22, pid: MadeUpMac.never, title: "Second", frame: right, minimised: true)]), second = try? more.look()
  out["3 a second window of it that is minimised is counted too, and not listed"] = leftOut(second) == 2 && titles(second) == ["Letter"] && !text(second).contains("Second")

  // 4: password fields
  let form = MadeUpDisplays([letter, ideas])
  form.fields = [11: CGRect(x: 1400, y: 50, width: 200, height: 30)]
  _ = try? form.look()
  out["4 a password field in a window behind is black at its place on the right display"] = form.isBlack(1, 300, 165) && !form.isBlack(1, 300, 300) && !form.isBlack(1, 150, 165) && !form.isBlack(0, 300, 165) && form.painted.count == 2
  let comes = MadeUpDisplays([letter])
  comes.onShot = { s, _ in s.fields = [10: CGRect(x: 150, y: 150, width: 100, height: 20)] }
  _ = try? comes.look()
  out["4 also one that was only there after the picture"] = comes.isBlack(0, 200, 160) && !comes.isBlack(0, 400, 160)
  let nowhere = MadeUpDisplays([letter, ideas])
  nowhere.fields = [11: nil]
  let lost = try? nowhere.look()
  out["4 a program with a field that has no place is left out"] = nowhere.shots.map(\.ids) == [[10], []] && leftOut(lost) == 1 && titles(lost) == ["Letter"]

  // 5: programs that are too slow
  let icon = W(id: 14, pid: MadeUpMac.icons, title: "", frame: CGRect(x: 900, y: 0, width: 30, height: 24), layer: 25), aside = W(id: 15, pid: MadeUpMac.notes, title: "Aside", frame: right, minimised: true)
  for (how, set) in [("does not answer", { $0.hangs = [MadeUpMac.notes] }), ("takes too long", { $0.drags = [MadeUpMac.notes] })] as [(String, (MadeUpDisplays) -> Void)] {
    let s = MadeUpDisplays([ideas, letter, aside])
    set(s)
    let start = nowNs(), v = try? s.look()
    out["5 a program that \(how) is left out with all its windows and counted, and the rest is there"] = titles(v) == ["Letter"] && leftOut(v) == 2 && s.shots.map(\.ids) == [[10], []] && pictured(v) == [1, 2] && !text(v).contains("Notes") && nowNs() - start < 2_000_000_000
  }
  let stalls = MadeUpDisplays([ideas, letter])
  stalls.onShot = { s, n in if n == 1 { s.hangs = [MadeUpMac.notes] } }
  let stalled = try? stalls.look()
  out["5 one that stops to answer during the picture is not in the next one"] = stalls.shots.map(\.ids) == [[10], [11], [10], []] && titles(stalled) == ["Letter"] && leftOut(stalled) == 1
  let each = MadeUpDisplays([ideas, letter, icon])
  each.onShot = { s, n in s.hangs = n < 3 ? [MadeUpMac.notes] : [MadeUpMac.notes, MadeUpMac.icons] }
  let halted = try? each.look()
  out["5 when it happens again the picture that has such a program is not sent"] = pictured(halted) == [2] && leftOut(halted) == 2 && titles(halted) == ["Letter"]

  // 6: a password that is typed somewhere
  let blind = MadeUpDisplays([ideas, letter])
  blind.typed = [nil]
  let dark = try? blind.look()
  out["6 a display where a password is typed at an unknown place has no picture, and its windows are listed"] = pictured(dark) == [2] && blind.shots.map(\.display) == [2] && titles(dark) == ["Ideas", "Letter"]
  let late = MadeUpDisplays([ideas, letter])
  late.typed = [[], nil]
  out["6 also when the typing began during the picture"] = pictured(try? late.look()) == [2]
  let bare = MadeUpDisplays([ideas], front: MadeUpMac.letter)
  bare.typed = [nil]
  out["6 and none at all when the program in front has no window"] = pictured(try? bare.look()) == [] && bare.shots.isEmpty
  let known = MadeUpDisplays([letter])
  known.typed = [[CGRect(x: 150, y: 150, width: 100, height: 20)]]
  out["6 a known place is only black"] = pictured(try? known.look()) == [1, 2] && known.isBlack(0, 200, 160) && !known.isBlack(0, 400, 160)

  // 7: Screen Recording off
  for (how, set) in [("is off", { $0.mayShoot = false }), ("goes off meanwhile", { $0.refused = true })] as [(String, (MadeUpDisplays) -> Void)] {
    let s = MadeUpDisplays([secret, letter, ideas])
    set(s)
    let v = try? s.look()
    out["7 when Screen Recording \(how) the windows and frames are there without pictures"] = titles(v) == ["Letter", "Ideas"] && (v?["displays"] as? [Json])?.count == 2 && pictured(v) == [] && leftOut(v) == 1 && s.shots.isEmpty
  }

  // 8: what moves meanwhile
  let once = MadeUpDisplays([letter, ideas])
  once.onShot = { s, n in if n == 1 { s.mac.windows[1].frame.origin.x += 200 } }
  let moved = try? once.look()
  out["8 a window that moves once costs a second try, and the answer has its new place"] = once.shots.count == 4 && (windows(moved).last?["frame"] as? Json)?["x"] as? CGFloat == 1500 && pictured(moved) == [1, 2]
  for (what, change) in [("moves", { s, _ in s.mac.windows[1].frame.origin.x += 20 }), ("comes", { s, n in s.mac.windows.append(W(id: 50 + n, pid: MadeUpMac.notes, title: "New", frame: right)) }), ("goes", { s, _ in s.mac.windows.removeLast() })] as [(String, (MadeUpDisplays, Int) -> Void)] {
    let s = MadeUpDisplays([letter, ideas] + (0..<4).map { W(id: 30 + $0, pid: MadeUpMac.letter, title: "Page \($0)", frame: left.offsetBy(dx: CGFloat($0) * 20, dy: 0)) })
    s.onShot = change
    let no = refusal { _ = try s.look() }
    out["8 when one \(what) in both tries it is refused, without a name"] = no?.code == .changed && s.shots.count == 4 && no?.message == "The windows changed while the picture was taken." && no?.near == nil && no?.app == nil
  }

  // 9: no window
  let empty = MadeUpDisplays([]), nothing = try? empty.look()
  out["9 without any window the displays have their pictures and the list is empty"] = pictured(nothing) == [1, 2] && nothing?["windows"] is [Json] && windows(nothing).isEmpty && leftOut(nothing) == 0

  // 10: sizes
  let mib = 1024 * 1024, large = MadeUpDisplays([letter])
  large.size = { $0 > 0.5 ? 7 * mib : mib }
  let smaller = try? large.look()
  out["10 pictures that are too large are packed once more, smaller, and all fit in one frame"] = large.qualities == [0.55, 0.55, 0.35, 0.35] && pictured(smaller) == [1, 2] && text(smaller).utf8.count < frameMax
  let huge = MadeUpDisplays([letter])
  huge.size = { _ in 4 * mib }
  out["10 still too large: the last one is not sent"] = pictured(try? huge.look()) == [1]
  huge.size = { _ in 7 * mib }
  let none = try? huge.look()
  out["10 one that never fits is not sent, and the list still is"] = pictured(none) == [] && titles(none) == ["Letter"]
  let fits = MadeUpDisplays([letter])
  _ = try? fits.look()
  out["10 what fits is packed once"] = fits.qualities == [0.55, 0.55]

  // 11: across two displays
  for (x, home) in [(900.0, 1), (1100.0, 2)] {
    let s = MadeUpDisplays([W(id: 10, pid: MadeUpMac.letter, title: "Letter", frame: CGRect(x: x, y: 100, width: 500, height: 300))]), v = try? s.look()
    out["11 a window across two belongs to display \(home), which has most of it, and is in both pictures"] = integer(windows(v).first?["display"]) == home && s.shots.map(\.ids) == [[10], [10]]
  }

  // 12: what lies on other layers
  let shade = CGRect(x: 0, y: 0, width: 1200, height: 900)
  let layers = MadeUpDisplays([W(id: 40, pid: MadeUpMac.never, title: "", frame: CGRect(x: 950, y: 0, width: 30, height: 24), layer: 25), icon, W(id: 41, pid: MadeUpMac.never, title: "", frame: shade, layer: 23), letter,
                             W(id: 42, pid: MadeUpMac.icons, title: "", frame: shade, layer: -2_147_483_624)])
  layers.system = [(24, 60)]
  layers.silent = [MadeUpMac.never]
  let judged = try? layers.look()
  out["12 icons, shades and the desktop without a title are judged by their program"] = layers.shots.first?.ids == [60, 14, 10, 42] && leftOut(judged) == 2 && titles(judged) == ["Letter"] && layers.judged
  out["12 the menu bar of macOS itself, which answers nobody, is not taken for a slow program"] = layers.shots.first?.ids.contains(60) == true && layers.shots.count == 2

  // It ends when nobody waits any more
  let cancelled = MadeUpDisplays([letter, ideas])
  cancelled.onShot = { s, _ in s.ended = true }
  out["a cancel between two displays ends it"] = refusal { _ = try cancelled.look() }?.code == .helper && cancelled.shots.count == 1
  let short = MadeUpDisplays([letter, ideas])
  short.onShot = { _, _ in usleep(250_000) }
  out["it ends when its time is over"] = refusal { _ = try short.look(ms: 200) }?.code == .helper && short.shots.count == 1

  // 13: only the list is asked for
  let listed = MadeUpDisplays([letter, ideas]), only = try? listed.look(pictures: false)
  out["13 without pictures the windows, frames and displays are there, and no picture is taken"] = titles(only) == ["Letter", "Ideas"] && NSDictionary(dictionary: windows(only).first ?? [:]) == NSDictionary(dictionary: firstWindow ?? [:])
    && windows(only).map { integer($0["display"]) } == [1, 2] && (only?["displays"] as? [Json])?.count == 2 && pictured(only) == [] && leftOut(only) == 0 && listed.shots.isEmpty
  let unseen = MadeUpDisplays([secret, letter]), without = try? unseen.look(pictures: false)
  out["13 without pictures a forbidden window is counted and not named"] = leftOut(without) == 1 && titles(without) == ["Letter"] && !["Vault", "SecurityAgent"].contains(where: text(without).contains)
  let hung = MadeUpDisplays([ideas, letter, aside])
  hung.hangs = [MadeUpMac.notes]
  let partly = try? hung.look(pictures: false)
  out["13 without pictures a program that hangs is left out and counted, and the rest is listed"] = titles(partly) == ["Letter"] && leftOut(partly) == 2 && !text(partly).contains("Notes")

  // A Chrome-like program is asked for its whole page first, once
  var set = 0
  world.whole = WholeTree(calls: WholeTreeCalls(started: { _ in 1 }, chromeLike: { $0 == MadeUpMac.notes }, isOn: { _, _ in false }, set: { _, _, _ in set += 1; return .success }))
  let quick = MadeUpDisplays([letter, ideas]), asked = nowNs(), list = try? quick.look(pictures: false)
  out["13 without pictures a program like Chrome is not asked and not waited for"] = titles(list) == ["Letter", "Ideas"] && set == 0 && nowNs() - asked < 500_000_000
  let chrome = MadeUpDisplays([letter, ideas]), begun = nowNs(), whole = try? chrome.look(), took = nowNs() - begun, again = nowNs()
  let twice = try? chrome.look()
  out["a program like Chrome gets the time to tell its fields, and only once"] = pictured(whole) == [1, 2] && pictured(twice) == [1, 2] && set == 1 && took > 2_500_000_000 && nowNs() - again < 1_500_000_000

  print(String(decoding: try! JSONSerialization.data(withJSONObject: out, options: .sortedKeys), as: UTF8.self))
  exit(0)
}
