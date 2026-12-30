// A window for the trials of `find`, read anew each round from `window.json` beside the socket: { complete?, nodes: [{ role, name, … }] }.
// The real walk goes through it; only reading an element and pressing points are pretended.
import AppKit

extension Element {
  init(fake el: AXUIElement, role: String, subrole: String, name: String, frame: CGRect, kids: [AXUIElement], enabled: Bool, hint: String = "", help: String = "") {
    self.el = el; self.role = role; self.subrole = subrole; title = name; about = ""; self.help = help; self.hint = hint; self.frame = frame; self.kids = kids; trash = false; self.enabled = enabled
  }
}

/// Text fields, each holding "Old", that take what the hands post; the one the last look was about has the keys. Their texts go nowhere but to `sameText`.
/// The flags are what a page may do. `cuts-60-2`: field 2 keeps 3 characters, 60 ms after it was filled. `mutes-2`: it gives no text from 100 ms on, `goes-2`:
/// it is gone then.
final class FakeField {
  private var texts: [Int: String] = [:], filledNs: [Int: UInt64] = [:], now = 0, all = false, focus = false, secret = false, opened = 0, closed = false, gone = false, bar = 0.0
  private var text: String { get { texts[now] ?? "Old" } set { texts[now] = newValue; filledNs[now] = nowNs() } }
  private let flag: (String) -> Bool, lock = NSLock()
  init(_ flag: @escaping (String) -> Bool) { self.flag = flag }

  static func handle(_ ref: Int) -> AXUIElement { AXUIElementCreateApplication(ref == 0 ? 4242 : 4300 + pid_t(ref)) }
  static func ref(_ act: Act) -> Int { if case let .ref(n)? = act.at { return n } else { return 0 } }
  func look(at ref: Int) { lock.withLock { now = ref } }
  var target: AXUIElement { lock.withLock { Self.handle(now) } }
  private func isSince(_ ms: UInt64, _ ref: Int) -> Bool { filledNs[ref].map { nowNs() >= $0 + ms * 1_000_000 } == true }

  func take(_ e: CGEvent) {
    lock.lock(); defer { lock.unlock() }
    if e.type == .leftMouseDown { focus = !flag("moves-focus"); secret = flag("turns-secret") }
    if e.type == .leftMouseUp || e.type == .rightMouseUp { opened += 1 }
    if e.type == .scrollWheel { bar += 0.01 }
    guard e.type == .keyDown else { return }
    if e.flags.contains(.maskCommand) { all = true; if flag("leaves") { focus = false }; return }
    var n = 0, units = [UniChar](repeating: 0, count: 64)
    e.keyboardGetUnicodeString(maxStringLength: 64, actualStringLength: &n, unicodeString: &units)
    if all { text = ""; all = false }
    if e.getIntegerValueField(.keyboardEventKeycode) != 51 { text += String(decoding: units[0..<n], as: UTF16.self) }
  }
  /// As the engine for other windows enters a program's own field.
  func enter() { lock.lock(); defer { lock.unlock() }; focus = true; secret = flag("turns-secret") }
  /// As that engine fills it: without keys.
  func set(_ new: String) { lock.lock(); defer { lock.unlock() }; text = new; secret = flag("turns-secret") }
  func ready() throws -> Bool {
    lock.lock(); defer { lock.unlock() }
    if secret { throw Refused(.secure, "This is a password field.") }
    return focus && !flag("moves-focus")
  }
  private func shown(_ ref: Int) -> String? {
    lock.lock(); defer { lock.unlock() }
    let text = texts[ref] ?? "Old"
    if flag("mutes-\(ref)"), isSince(100, ref) { return nil }
    if [0, 60, 150].contains(where: { flag("cuts-\($0)-\(ref)") && isSince($0, ref) }) { return String(text.prefix(3)) }
    return flag("no-value") ? nil : flag("formats") ? text.replacingOccurrences(of: " ", with: "-") : flag("shows-other") ? text + " 2" : text
  }

  // MARK: what a step leaves behind

  /// As that engine types into it.
  func add(_ new: String) { lock.lock(); defer { lock.unlock() }; text += new }
  /// The window itself.
  static let frame = AXUIElementCreateApplication(4246)
  /// Each press opens a window, with `closes` it ends the one that is there, with `target-goes` only what was pressed, and with `window-dies` beside it that
  /// window too, though macOS lists it still. Each scroll moves the bar.
  func pressed() { lock.lock(); defer { lock.unlock() }; if flag("closes") { closed = true } else if flag("target-goes") { gone = true } else { opened += 1 } }
  func scrolled() { lock.lock(); defer { lock.unlock() }; bar += 0.01 }
  /// `read`: the text was asked for.
  func witness(_ act: Act, _ read: @escaping () -> Void) -> WitnessCalls {
    let role = act.verb == .scroll ? kAXScrollAreaRole : act.verb == .fill || act.verb == .type ? kAXTextFieldRole : kAXButtonRole, upright = AXUIElementCreateApplication(4243), flat = AXUIElementCreateApplication(4244), ref = Self.ref(act)
    return WitnessCalls(windows: { [self] in
      lock.lock(); defer { lock.unlock() }
      // Number 8 is another program's: a list without any window is no answer.
      return ([8] + (closed ? [] : [7]) + (0..<opened).map { 100 + $0 }).compactMap { Win([kCGWindowNumber as String: $0, kCGWindowOwnerPID as String: $0 == 8 ? 4245 : 4242,kCGWindowBounds as String: CGRect(x: 0, y: 0, width: 1000, height: 800).dictionaryRepresentation] as Json) }
    }, role: { [self] of in lock.withLock { gone || flag("goes-\(ref)") && isSince(100, ref) } && (of != Self.frame || flag("window-dies")) ?(.invalidUIElement, nil) : (.success, role) }, read: { [self] of, name in
      if of == upright || of == flat { return lock.withLock { bar } as CFNumber }
      switch name {
      case kAXHorizontalScrollBarAttribute: return flat
      case kAXVerticalScrollBarAttribute: return upright
      case kAXSubroleAttribute: return lock.withLock { secret } ? kAXSecureTextFieldSubrole as CFString : nil
      case kAXValueAttribute: read(); return shown(ref) as CFString?
      default: return nil
      }
    }, frame: { _ in CGRect(x: 100, y: 100, width: 80, height: 20) }, settable: { _, _ in true }, keys: { .nobody }, newest: { _ in }, tiles: { _, _ in throw Refused(.permission, "") },
       clipboard: { 0 }, pointer: { nil }, active: { nil })
  }
}

/// A canvas at 100,50 in a window of 1000 × 800 with a button at its lower right. `popup`: a button on the canvas itself, at 700,100. `shape`: a drawn thing at 300,300.
/// `in-link`: the canvas lies in seven groups in a link; `deep`: only in the groups.
enum FakeCanvas {
  static let window = CGRect(x: 0, y: 0, width: 1000, height: 800), frame = CGRect(x: 100, y: 50, width: 700, height: 600)
  private static func handle(_ i: Int) -> AXUIElement { AXUIElementCreateApplication(9_500_000 + pid_t(i)) }
  static let canvas = handle(1)
  static func under(_ flag: @escaping (String) -> Bool) -> Below {
    let win = (handle(0), "AXWindow"), own = (canvas, "AXGroup"), button = (handle(2), "AXButton"), popup = (handle(3), "AXButton"), icon = (handle(4), "AXImage"), shape = (handle(5), "AXImage")
    let groups = flag("in-link") || flag("deep") ? (10...16).map { (handle($0), "AXGroup") } : []
    let out = groups + (flag("in-link") ? [(handle(17), "AXLink")] : []) + [win]
    let ways = [[win], [own] + out, [button, win], [popup, own] + out, [icon, popup, own] + out, [shape, own] + out]
    return Below(hit: { p in
      if CGRect(x: 900, y: 700, width: 80, height: 20).contains(p) { return button.0 }
      if flag("popup") && CGRect(x: 700, y: 100, width: 80, height: 20).contains(p) { return icon.0 }
      if flag("shape") && CGRect(x: 300, y: 300, width: 80, height: 20).contains(p) { return shape.0 }
      return frame.contains(p) ? own.0 : win.0
    }, up: { el in ways.first { CFEqual($0[0].0, el) }!.map { (el: $0.0, role: $0.1) } })
  }
}

struct FakeSight: Sight {
  let folder: URL
  private static let base: pid_t = 9_000_000 // above every real one: these elements are only names for numbers
  private static let window = CGRect(x: 0, y: 0, width: 1000, height: 800)
  private var nodes: [Json] {
    let v = (try? Data(contentsOf: folder.appendingPathComponent("window.json"))).flatMap { try? JSONSerialization.jsonObject(with: $0) } as? Json
    return v?["nodes"] as? [Json] ?? []
  }
  private func at(_ el: AXUIElement) -> Int { Int(axPid(el) - Self.base) - 1 } // -1 is the window
  private func handle(_ i: Int) -> AXUIElement { AXUIElementCreateApplication(Self.base + pid_t(i + 1)) }
  private func note(_ name: String) { FileManager.default.createFile(atPath: folder.appendingPathComponent(name).path, contents: nil) }
  private func has(_ name: String) -> Bool { FileManager.default.fileExists(atPath: folder.appendingPathComponent(name).path) }

  /// `up` names the element around it; without one it lies in the window. What is `far` comes into view once it was scrolled to.
  private func element(_ i: Int, _ all: [Json], _ kids: [Int: [Int]]) -> Element? {
    let inside = (kids[i] ?? []).map(handle)
    if i == -1 { return Element(fake: handle(i), role: "AXWindow", subrole: "", name: "Trial", frame: Self.window, kids: inside, enabled: true) }
    guard all.indices.contains(i) else { return nil }
    // `late`: the program does not answer for it, after 100 ms.
    if all[i]["late"] as? Bool == true { usleep(100_000); Late.note(.cannotComplete); return nil }
    let v = all[i], far = v["far"] as? Bool == true && !has("brought")
    let frame = CGRect(x: number(v["x"]) ?? 10, y: (number(v["y"]) ?? 10) + (far ? 5_000 : 0), width: 80, height: 20)
    return Element(fake: handle(i), role: v["role"] as? String ?? "AXButton", subrole: v["subrole"] as? String ?? "", name: v["name"] as? String ?? "", frame: frame, kids: inside, enabled: v["enabled"] as? Bool ?? true)
  }
  func round(_ named: [Named], whole: Bool, check: () throws -> Void) throws -> Round {
    note("looked")
    let all = nodes, kids = Dictionary(grouping: all.indices) { integer(all[$0]["up"]) ?? -1 }
    let root = Root(el: handle(-1), clip: whole ? .infinite : Self.window, first: false)
    let (seen, complete) = try gather([root], named, read: { element(at($0), all, kids) }, check: check)
    return Round(place: Whereabouts(pid: 4242, windowId: 7, frame: Self.window, bundleId: "com.example.trial"), seen: seen, complete: complete)
  }
  func reaches(_ s: Seen, _ place: Whereabouts, for use: Use?) -> Bool { nodes[at(s.el)]["covered"] as? Bool != true }
  /// `turns`: it gets that name between the round and the second look.
  func same(_ s: Seen, _ place: Whereabouts) -> Bool {
    let v = nodes
    return v.indices.contains(at(s.el)) && v[at(s.el)]["name"] as? String == s.name && v[at(s.el)]["turns"] == nil
  }
  func bring(_ s: Seen) { note("brought") }
}
