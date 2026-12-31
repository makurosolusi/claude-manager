// Drives the real BehindEngine, reader and judge on made-up controls, some of which lie about what they did. One line per check.
import AppKit
import Carbon.HIToolbox

/// A program made of attributes, also for StandsTrial.swift. By default it takes each write it allows and does nothing for an action.
final class Program {
  private static var last: pid_t = 5_000_000 // above every real one: these elements are only names
  static let pid: pid_t = 4242
  var has: [AXUIElement: [String: Any]] = [:], can: [AXUIElement: Set<String>] = [:], offers: [AXUIElement: [String]] = [:], frames: [AXUIElement: CGRect] = [:]
  var focused: AXUIElement?, sent: [String] = [], reads = 0, hands: [String] = []
  var onSet: ((AXUIElement, String, AnyObject) -> Void)?, onAct: (AXUIElement, String) -> Void = { _, _ in }, onKey: (String, CGKeyCode) -> Void = { _, _ in }
  var onHand: ((Hand) -> Void)?, onRead: () -> Void = {}
  /// `gone`: made anew meanwhile, so nothing can be written to it.
  var noFocus: Set<AXUIElement> = [], gone: Set<AXUIElement> = []
  /// Never say that they have the keyboard, though their program does.
  var mute: Set<AXUIElement> = []
  var menus: () -> [AXUIElement] = { [] }
  var hit: (CGPoint) -> AXUIElement? = { _ in nil }

  func add(_ role: String, _ more: [String: Any] = [:], kids: [AXUIElement] = [], can: Set<String> = [], offers: [String] = []) -> AXUIElement {
    Self.last += 1
    let el = AXUIElementCreateApplication(Self.last)
    has[el] = more.merging([kAXRoleAttribute: role, kAXChildrenAttribute: kids]) { $1 }
    self.can[el] = can; self.offers[el] = offers; frames[el] = CGRect(x: 100, y: 100, width: 220, height: 20)
    for kid in kids { has[kid]?[kAXParentAttribute] = el }
    return el
  }
  func show(_ el: AXUIElement, _ name: String, _ value: Any) { has[el]?[name] = value }
  func number(_ el: AXUIElement) -> Double { has[el]?[kAXValueAttribute] as? Double ?? .nan }
  /// All that went out, whatever way.
  var quiet: Bool { sent.isEmpty && hands.isEmpty }

  var calls: BehindCalls {
    BehindCalls(actions: { self.offers[$0] ?? [] }, act: { el, name in self.sent.append(name); self.onAct(el, name); return .success },
      settable: { el, name in self.can[el]?.contains(name) == true },
      set: { el, name, value in
        self.sent.append("\(name)=")
        if self.gone.contains(el) { return .invalidUIElement }
        if name == kAXFocusedAttribute, self.noFocus.contains(el) { return .failure }
        if name == kAXFocusedAttribute { self.focused = boolean(value) == false ? nil : el } else if let onSet = self.onSet { onSet(el, name, value) } else { self.show(el, name, value) }
        return .success // also when it did nothing
      },
      read: { el, name in self.reads += 1; self.onRead(); return name == kAXFocusedAttribute ? (self.focused == el && !self.mute.contains(el)) as CFBoolean : self.has[el]?[name] as AnyObject? },
      frame: { self.frames[$0] }, inDocument: { _ in false },
      post: { e, _ in
        guard e.type == .keyDown else { return }
        var n = 0, units = [UniChar](repeating: 0, count: 4)
        e.keyboardGetUnicodeString(maxStringLength: 4, actualStringLength: &n, unicodeString: &units)
        self.sent.append("key"); self.onKey(String(decoding: units[0..<n], as: UTF16.self), CGKeyCode(e.getIntegerValueField(.keyboardEventKeycode)))
      },
      asked: { _ in nil }, fresh: { _, _ in }, keys: { _, _ in self.focused.map(Keys.element) ?? .nobody }, words: { _ in [] },
      bounds: { _, range in CGRect(x: 100 + 10 * range.location, y: 100, width: 10 * range.length, height: 20) }, listing: listing, hit: { _, at in self.hit(at) })
  }
  var witness: WitnessCalls {
    WitnessCalls(windows: { [Win([kCGWindowNumber as String: 7, kCGWindowOwnerPID as String: Self.pid, kCGWindowBounds as String: CGRect(x: 0, y: 0, width: 1000, height: 800).dictionaryRepresentation] as Json)].compactMap { $0 } },
      role: { (.success, self.has[$0]?[kAXRoleAttribute] as? String) }, read: calls.read, actions: calls.actions, frame: { self.frames[$0] }, settable: { self.can[$0]?.contains($1) == true }, keys: { .nobody }, newest: { _ in },
      tiles: { _, _ in throw Refused(.permission, "") }, clipboard: { 0 }, pointer: { nil }, active: { nil })
  }

  /// What the helper does with one action. In front when there is an `onHand`.
  func run(_ v: Json, on el: AXUIElement, web: Bool = false, seconds: Double = 5, may: @escaping (BehindEngine) throws -> Void = { _ in }) -> (verdict: Verdict?, r: Refused?) {
    do {
      let asked = try Act(v.merging(["snap": "s", "at": ["ref": 0]]) { $1 }), engine = BehindEngine(calls: calls)
      var aim = Aim(pid: Self.pid, window: 7, role: has[el]?[kAXRoleAttribute] as? String ?? "", web: web, el: el)
      aim.menus = menus
      if let onHand {
        aim.hand = { move in
          switch move {
          case let .mark(a, b): self.hands.append("mark \(Int(a.x))-\(Int(b.x))")
          case let .drag(a, b): self.hands.append("drag \(Int(a.x))-\(Int(b.x))")
          case let .clicks(all): self.hands.append("clicks \(all.count)")
          case let .wheel(dx, dy): self.hands.append("wheel \(Int(dx)),\(Int(dy))")
          }
          onHand(move)
        }
      }
      let act = try asSent(asked, to: aim, read: calls.read)
      let watch = try Watched(Want(act), of: Subject(pid: Self.pid, window: 7, el: act.verb == .choose ? nil : el, web: web, behind: aim.hand == nil), calls: witness, ledgers: Ledgers()) {}
      let left = try engine.send(Deed(act, front: aim.hand != nil), to: aim, still: {}, may: { try may(engine) }, deadlineNs: nowNs() + UInt64(seconds * 1e9))
      if act.verb == .choose { return (left ? .sent : .failed, nil) } // what a menu item does shows elsewhere
      return (try watch.verdict(of: engine, left: left), nil)
    } catch let e as Refused { messages.append(e.message); return (nil, e) } catch { return (nil, Refused(.helper, "\(error)")) }
  }
}
private var messages: [String] = [], failed = false
private func check(_ name: String, _ parts: [(String, Bool)]) {
  let wrong = parts.filter { !$0.1 }.map(\.0)
  print(wrong.isEmpty ? "ok   \(name)" : "FAIL \(name): \(wrong.joined(separator: "; "))")
  if !wrong.isEmpty { failed = true }
}
private let reached = Verdict.done(.goal)
private func names(_ r: Refused?) -> [String] { (r?.near ?? []).compactMap { $0["name"] as? String } }

// MARK: text

private func text(_ s: String, takes: Bool = true, readable: Bool = true, role: String = kAXTextAreaRole, subrole: String = "") -> (mac: Program, el: AXUIElement) {
  let mac = Program()
  let el = mac.add(role, [kAXValueAttribute: s, kAXSubroleAttribute: subrole])
  func set(_ at: NSRange) { var r = CFRange(location: at.location, length: at.length); if readable { mac.show(el, kAXSelectedTextRangeAttribute, AXValueCreate(.cfRange, &r)!) } }
  set(NSRange(location: 0, length: 0))
  mac.onSet = { _, name, value in if takes, name == kAXSelectedTextRangeAttribute { mac.show(el, name, value) } }
  return (mac, el)
}
private func selected(_ mac: Program, _ el: AXUIElement) -> NSRange? { Control(el: el, read: mac.calls.read).range() }
private func select(_ s: String, _ more: Json = [:]) -> Json { ["verb": "select", "text": s, "mode": "mark"].merging(more) { $1 } }

private func textCases() {
  let one = text("Dear Rina, see you"), marked = one.mac.run(select("Rina"), on: one.el), ends = text("a (b) c (d)"), both = ends.mac.run(select("(", ["end": ")", "nth": 2]), on: ends.el)
  check("C1 a word that stands once", [("done by the goal", marked.verdict == reached), ("marked", selected(one.mac, one.el) == NSRange(location: 5, length: 4)), ("text unchanged", one.mac.has[one.el]?[kAXValueAttribute] as? String == "Dear Rina, see you"),
    ("it has the keyboard", one.mac.focused == one.el), ("up to an end", both.verdict == reached && selected(ends.mac, ends.el) == NSRange(location: 8, length: 3))])

  func three(_ more: Json) -> (r: Refused?, verdict: Verdict?, at: NSRange?, quiet: Bool) { let t = text("no no no"), got = t.mac.run(select("no", more), on: t.el); return (got.r, got.verdict, selected(t.mac, t.el), t.mac.quiet) }
  let any = three([:]), second = three(["nth": 2]), ninth = three(["nth": 9])
  check("C2 a word that stands three times", [("ambiguous, nothing sent", any.r?.code == .ambiguous && any.quiet), ("the second", second.verdict == reached && second.at == NSRange(location: 3, length: 2)), ("no ninth", ninth.r?.code == .notFound && ninth.quiet)])

  let odd = "caf\u{e9} \u{1F469}\u{200D}\u{1F4BB} \u{1F1EE}\u{1F1E9}\u{1F1F2}\u{1F1E8} e\u{301}!" // é, a woman at a computer, two flags, e with its accent apart
  let spots = ["\u{e9}", "\u{1F469}\u{200D}\u{1F4BB}", "\u{1F1EE}\u{1F1E9}", "\u{1F1F2}\u{1F1E8}", "e\u{301}"].flatMap { s in ["before", "after"].map { mode -> (String, Bool) in
    let t = text(odd), got = t.mac.run(select(s, ["mode": mode]), on: t.el), at = (odd as NSString).range(of: s, options: .literal)
    return ("\(mode) \(s)", got.verdict == reached && selected(t.mac, t.el) == NSRange(location: mode == "before" ? at.location : NSMaxRange(at), length: 0))
  } }
  let split = [("half of a flag pair", "\u{1F1E9}\u{1F1F2}"), ("e without its accent", "e"), ("half an emoji", "\u{1F4BB}")].map { name, s -> (String, Bool) in let t = text(odd); return (name, t.mac.run(select(s, ["mode": "after"]), on: t.el).r?.code == .notFound && t.mac.quiet) }
  check("C3 the caret beside characters of several units", spots + split)

  let deaf = text("Dear Rina, see you", takes: false), refused = deaf.mac.run(select("Rina"), on: deaf.el), front = text("Dear Rina, see you", takes: false)
  front.mac.onHand = { _ in var r = CFRange(location: 5, length: 4); front.mac.show(front.el, kAXSelectedTextRangeAttribute, AXValueCreate(.cfRange, &r)!) }
  let helped = front.mac.run(select("Rina"), on: front.el), dead = text("Dear Rina, see you", takes: false)
  dead.mac.onHand = { _ in }
  let caret = text("Dear Rina", takes: false)
  caret.mac.onHand = { _ in }
  _ = caret.mac.run(select("Rina", ["mode": "after"]), on: caret.el)
  check("C4 a field that says yes and keeps its mark", [("behind: refused", refused.r?.message == "The program does not let text be marked from behind. Run it without --behind."), ("in front: by the pointer", helped.verdict == reached && front.mac.hands == ["mark 150-190"]),
    ("not even the pointer helps", dead.mac.run(select("Rina"), on: dead.el).verdict == .sent), ("a caret is one place", caret.mac.hands == ["mark 190-190"])])

  let mute = text("Dear Rina", readable: false)
  check("C5 a mark that cannot be read back", [("sent, not done", mute.mac.run(select("Rina"), on: mute.el).verdict == .sent)])

  let secret = text("abc", role: kAXTextFieldRole, subrole: kAXSecureTextFieldSubrole)
  check("C13 a password field", ["mark", "after"].map { ($0, secret.mac.run(select("b", ["mode": $0]), on: secret.el).r?.code == .secure && secret.mac.quiet) })
}

// MARK: numbers and dates

/// `steps`: how far an action moves it; `writes`: what becomes of a written number, nil when it is refused in silence.
private func slider(_ now: Double, _ min: Double, _ max: Double, steps: Double? = nil, writes: @escaping (Double) -> Double? = { $0 }) -> (mac: Program, el: AXUIElement) {
  let mac = Program()
  let el = mac.add(kAXSliderRole, [kAXValueAttribute: now, kAXMinValueAttribute: min, kAXMaxValueAttribute: max], can: [kAXValueAttribute], offers: [kAXIncrementAction, kAXDecrementAction])
  mac.onSet = { _, name, value in if name == kAXValueAttribute, let to = writes(value as! Double) { mac.show(el, name, to) } }
  mac.onAct = { _, name in if let steps { mac.show(el, kAXValueAttribute, Swift.min(max, Swift.max(min, mac.number(el) + (name == kAXIncrementAction ? steps : -steps)))) } }
  return (mac, el)
}
private func set(_ value: String) -> Json { ["verb": "set", "value": value] }

private func numberCases() {
  func at(_ value: String, _ s: (mac: Program, el: AXUIElement)) -> (now: Double, verdict: Verdict?, r: Refused?) { let got = s.mac.run(set(value), on: s.el); return (s.mac.number(s.el), got.verdict, got.r) }
  let plain = at("40%", slider(0, 0, 100)), below = at("40%", slider(0, -10, 10)), tens = at("40%", slider(0, 0, 100, steps: 10, writes: { _ in nil })), down = at("40%", slider(90, 0, 100, steps: 10, writes: { _ in nil }))
  let between = at("44", slider(0, 0, 100, steps: 10, writes: { _ in nil })), same = slider(40, 0, 100), far = slider(3, 0, 5), farther = at("7", far)
  let endless = Program(), stepper = endless.add(kAXIncrementorRole, [kAXValueAttribute: 1.0], can: [kAXValueAttribute])
  let share = endless.run(set("40%"), on: stepper)
  check("C6 a number and a percentage", [("0…100", plain.now == 40 && plain.verdict == reached), ("-10…10", below.now == -2 && below.verdict == reached), ("steps of 10", tens.now == 40 && tens.verdict == reached), ("steps down", down.now == 40 && down.verdict == reached),
    ("nearest step to 44: \(between.now)", between.now == 40 && between.verdict == reached), ("already there", same.mac.run(set("40"), on: same.el).verdict == reached && same.mac.quiet),
    ("out of range: \(farther.r?.message ?? "-")", farther.r?.code == .badInput && farther.r?.message.contains("0 to 5") == true && farther.now == 3 && far.mac.quiet), ("no range, no percentage", share.r?.code == .badInput && endless.quiet), ("no range, a number", endless.run(set("7"), on: stepper).verdict == reached)])

  let liar = slider(0, 0, 100, writes: { _ in nil }), stuck = liar.mac.run(set("40"), on: liar.el), front = slider(0, 0, 100, writes: { _ in nil })
  front.mac.offers[front.el] = []
  front.mac.onHand = { _ in front.mac.show(front.el, kAXValueAttribute, 40.4) }
  let dragged = front.mac.run(set("40"), on: front.el), lost = slider(0, 0, 100, writes: { _ in nil })
  lost.mac.onHand = { _ in }
  check("C7 a slider that says yes and does not move", [("not done", stuck.verdict == .sent), ("actions tried once", liar.mac.sent.filter { $0 == kAXIncrementAction }.count == 1), ("in front: the knob is drawn", dragged.verdict == reached && front.mac.hands == ["drag 100-188"]), ("which also fails", lost.mac.run(set("40"), on: lost.el).verdict == .sent)] + panelCases())
}

/// The slider of the sound in Control Centre: what is written into it moves the knob, and the Mac is as loud as before. `real`: how many points its knob
/// goes from end to end. It follows the pointer only from where the knob is. `of`: whose window it lies in.
private final class PanelSlider {
  static let centre = Zone.menubar.bundleId
  let mac = Program(), el: AXUIElement, root: AXUIElement, of: String
  var loud: Double, drags: [(from: CGPoint, to: CGPoint)] = []
  init(at loud: Double, real: CGFloat = 275, upright: Bool = false, knob: Bool = false, max: Double = 100, follows: Bool = true, front: Bool = true, of: String = PanelSlider.centre) {
    self.loud = loud; self.of = of
    let mac = mac, frame = upright ? CGRect(x: 100, y: 100, width: 40, height: 275) : CGRect(x: 100, y: 100, width: 275, height: 40)
    func place(_ n: Double) -> CGPoint { let part = CGFloat(n / max) - 0.5; return upright ? CGPoint(x: frame.midX, y: frame.midY - part * real) : CGPoint(x: frame.midX + part * real, y: frame.midY) }
    let handle = mac.add(kAXValueIndicatorRole)
    el = mac.add(kAXSliderRole, [kAXValueAttribute: loud, kAXMinValueAttribute: 0.0, kAXMaxValueAttribute: max], kids: knob ? [handle] : [], can: [kAXValueAttribute], offers: [kAXIncrementAction, kAXDecrementAction])
    root = mac.add(kAXWindowRole, kids: [mac.add(kAXGroupRole, kids: [el])])
    mac.frames[el] = frame
    let el = el
    func draw(_ n: Double) { mac.show(el, kAXValueAttribute, n); let p = place(n); mac.frames[handle] = CGRect(x: p.x - 20, y: p.y - 20, width: 40, height: 40) }
    draw(loud)
    mac.onSet = { _, _, value in draw(value as! Double) }
    guard front else { return }
    mac.onHand = { [unowned self] move in
      guard case let .drag(a, b) = move else { return }
      drags.append((a, b))
      let was = place(self.loud)
      guard follows, frame.contains(a), hypot(a.x - was.x, a.y - was.y) <= 20 else { return }
      self.loud = Swift.min(max, Swift.max(0, self.loud + Double((upright ? a.y - b.y : b.x - a.x) / real) * max))
      draw(self.loud)
    }
  }
  func set(_ value: String) -> (verdict: Verdict?, r: Refused?) {
    let old = world.places.program, pid = axPid(root), of = of
    defer { world.places.program = old }
    world.places.program = { $0 == pid ? Running(pid: pid, app: "", bundleId: of) : old($0) }
    return mac.run(["verb": "set", "value": value], on: el)
  }
}
private func panelCases() -> [(String, Bool)] {
  /// `drags`: how many it takes. `point`: how much one point of the pointer is.
  func goes(_ name: String, _ s: PanelSlider, _ value: String, to want: Double, drags: Int, point: Double = 100 / 235) -> (String, Bool) {
    let got = s.set(value)
    return ("\(name): loudness \(s.loud), \(s.drags), written \(s.mac.sent), \(got)", got.verdict == reached && s.mac.sent.isEmpty && s.drags.count == drags && abs(s.loud - want) <= point && s.mac.number(s.el) == s.loud)
  }
  let first = PanelSlider(at: 50), there = PanelSlider(at: 30), dead = PanelSlider(at: 50, follows: false), other = PanelSlider(at: 50, of: "com.example.player"), behind = PanelSlider(at: 50, front: false), still = PanelSlider(at: 30, front: false)
  let one = goes("the sound", first, "30%", to: 30, drags: 1, point: 100 / 275), same = there.set("30%"), stuck = dead.set("30%"), written = other.set("30%"), refused = behind.set("30%")
  return [one, ("from the knob to the goal", first.drags.first.map { $0.from == CGPoint(x: 237.5, y: 120) && abs($0.to.x - 182.5) < 0.01 && $0.to.y == 120 } == true),
    ("there already: nothing goes out", same.verdict == reached && there.mac.quiet), ("it does not follow the pointer: \(stuck)", stuck.verdict == .sent && dead.mac.sent.isEmpty && dead.drags.count == 2),
    ("a slider of any other program is written to: \(written)", written.verdict == reached && other.mac.sent == ["\(kAXValueAttribute)="] && other.mac.hands.isEmpty),
    goes("its knob goes less far than it is wide", PanelSlider(at: 50, real: 235), "30%", to: 30, drags: 2), goes("a long way down", PanelSlider(at: 90, real: 235), "10%", to: 10, drags: 2), goes("from the very end", PanelSlider(at: 100), "30%", to: 30, drags: 1), goes("to the very end", PanelSlider(at: 50, real: 235), "100%", to: 100, drags: 1),
    goes("with a knob of its own", PanelSlider(at: 50, real: 235, knob: true), "30%", to: 30, drags: 1), goes("upright", PanelSlider(at: 50, upright: true), "80%", to: 80, drags: 1), goes("upright, with a knob", PanelSlider(at: 20, real: 235, upright: true, knob: true), "80%", to: 80, drags: 1),
    goes("from 0 to 1", PanelSlider(at: 0.5, max: 1), "30%", to: 0.3, drags: 1, point: 1 / 275), ("behind: refused: \(refused)", refused.r?.code == .helper && refused.r?.message.contains("Run it without --behind.") == true && behind.mac.quiet), ("behind and there already", still.set("30%").verdict == reached && still.mac.quiet)]
}

/// A field at "3", on a page or a program's own. It takes text and nothing else; `becomes`: what it makes of that.
private func amount(_ role: String = kAXTextFieldRole, web: Bool, _ more: [String: Any] = [:], becomes: @escaping (String) -> String = { $0 }) -> (mac: Program, el: AXUIElement, text: () -> String?) {
  let mac = Program(), el = mac.add(role, [kAXValueAttribute: "3", kAXNumberOfCharactersAttribute: 1].merging(more) { $1 }, can: [kAXValueAttribute, kAXSelectedTextRangeAttribute, kAXSelectedTextAttribute])
  if web { mac.focused = mac.add("AXWebArea", kids: [el]) }
  mac.onSet = { el, name, value in
    if name == kAXSelectedTextRangeAttribute { mac.focused = el; mac.show(el, name, value) }
    if name == (web ? kAXValueAttribute : kAXSelectedTextAttribute), let s = value as? String { mac.show(el, kAXValueAttribute, becomes(s)) }
  }
  return (mac, el, { mac.has[el]?[kAXValueAttribute] as? String })
}
private func amountCases() {
  let shown = Verdict.done(.text)
  let all = [("a page's field", kAXTextFieldRole, true), ("a page's stepper", kAXIncrementorRole, true), ("a program's own field", kAXTextFieldRole, false)].map { name, role, web -> (String, Bool) in
    let f = amount(role, web: web), got = f.mac.run(set("7"), on: f.el, web: web)
    return ("\(name): \(f.text() ?? "-") \(got.r?.message ?? "")", f.text() == "7" && got.verdict == shown)
  }
  let odd = amount(web: true, becomes: { _ in "abc" }), stuck = amount(web: true, becomes: { _ in "3" }), ranged = amount(kAXIncrementorRole, web: true, [kAXMinValueAttribute: 0.0, kAXMaxValueAttribute: 5.0]), far = ranged.mac.run(set("7"), on: ranged.el, web: true)
  check("C18 a number set into a text field", all + [("abc in it afterwards", odd.mac.run(set("7"), on: odd.el, web: true).verdict == .other), ("the old number", stuck.mac.run(set("7"), on: stuck.el, web: true).verdict == .other),
    ("out of its range: nothing written", far.r?.code == .badInput && ranged.text() == "3" && ranged.mac.quiet)])

  /// What a refused `set` of a field says. `can`: what can be written into it.
  func refused(_ can: Set<String>, front: Bool, web: Bool = false) -> String? {
    let f = amount(web: web)
    f.mac.can[f.el] = can
    if front { f.mac.onHand = { _ in } }
    let r = f.mac.run(set("7"), on: f.el, web: web).r
    return r?.code == .notFound ? r?.message : nil
  }
  let here = "This control cannot be set. Click it and use the keys."
  check("C25 a refused set speaks of behind only behind", [
    ("in front", refused([], front: true) == here && refused([kAXValueAttribute], front: true) == here && refused([], front: true, web: true) == here),
    ("behind", refused([], front: false) == "This field cannot be filled from behind. Click it and type." && refused([kAXValueAttribute], front: false)?.contains("from behind") == true)])
}

/// A date of parts that takes keys only, in the order given. Parts by kind: how they look to a reader.
private func dateField(_ kinds: [DatePart]) -> (mac: Program, el: AXUIElement, now: () -> [Double]) {
  let mac = Program(), like: [DatePart: (Double, Double, Double)] = [.year: (2025, 1, 9999), .month: (1, 1, 12), .day: (5, 1, 31), .hour: (9, 0, 23), .hourOf12: (9, 1, 12), .minute: (0, 0, 59), .half: (0, 0, 1)]
  let parts = kinds.map { k -> AXUIElement in let (now, min, max) = like[k]!; return mac.add(kAXIncrementorRole, [kAXValueAttribute: now, kAXMinValueAttribute: min, kAXMaxValueAttribute: max]) }
  let el = mac.add("AXDateField", kids: parts)
  var typed = "", into: AXUIElement?
  mac.onKey = { s, code in
    guard let at = mac.focused, parts.contains(at) else { return }
    if code == CGKeyCode(kVK_UpArrow) { mac.show(at, kAXValueAttribute, 1 - mac.number(at)); return }
    if into != at { typed = ""; into = at }
    typed += s
    if let n = Double(typed) { mac.show(at, kAXValueAttribute, n) }
  }
  return (mac, el, { parts.map(mac.number) })
}

/// Digits that show late or change nothing, and parts that take the keyboard only from a click.
private func digitCases() {
  /// Each digit arrives after so many seconds. `leaves`: instead of the first one's showing, the keyboard goes on to the next field.
  func after(_ seconds: Double, leaves: Bool = false) -> (now: [Double], keys: Int, stray: String, ms: UInt64, verdict: Verdict?, r: Refused?) {
    let f = dateField([.year, .month, .day]), next = f.mac.add(kAXTextFieldRole), keys = f.mac.onKey
    var stray = ""
    f.mac.onKey = { s, code in
      if f.mac.focused == next { stray += s; return }
      TrialClock.after(seconds) { if leaves { f.mac.focused = next } else { keys(s, code) } }
    }
    let began = nowNs(), end = f.mac.run(set("2026-12-31"), on: f.el), ms = (nowNs() - began) / 1_000_000
    usleep(1_000_000) // whatever is on its way arrives
    return (f.now(), f.mac.sent.filter { $0 == "key" }.count, stray, ms, end.verdict, end.r)
  }
  let soon = after(0.05), late = after(0.3), never = after(60), left = after(0.2, leaves: true)
  check("C8 a digit that shows late is waited for, and one that never does is the last one", [("50 ms: \(soon)", soon.verdict == reached && soon.now == [2026, 12, 31] && soon.ms < 800), ("300 ms: \(late)", late.verdict == reached && late.now == [2026, 12, 31] && late.keys == 8),
    ("never: \(never)", never.keys == 1 && never.now == [2025, 1, 5] && never.r == nil && never.verdict == .sent), ("the keyboard leaves: \(left)", left.keys == 1 && left.stray.isEmpty && left.verdict == .sent),
    ("given up after 400 ms, where the keyboard left after 200", (190...230).contains(Int(never.ms) - Int(left.ms)))])

  /// `keepsZero`: a leading zero leaves what the part showed.
  func typed(_ date: String, day: Double, keepsZero: Bool) -> (now: [Double], verdict: Verdict?) {
    let f = dateField([.month, .day, .year]), keys = f.mac.onKey
    f.mac.show(axElements(f.mac.has[f.el]?[kAXChildrenAttribute] as AnyObject?)[1], kAXValueAttribute, day)
    f.mac.onKey = { s, code in
      guard let at = f.mac.focused else { return }
      let old = f.mac.number(at)
      keys(s, code)
      if keepsZero, f.mac.number(at) == 0 { f.mac.show(at, kAXValueAttribute, old) }
    }
    let got = f.mac.run(set(date), on: f.el)
    return (f.now(), got.verdict)
  }
  let same = [true, false].map { typed("2026-11-10", day: 1, keepsZero: $0) }, zero = [true, false].map { typed("2026-11-01", day: 5, keepsZero: $0) }
  check("C8 a digit that changes nothing by itself", [("11 over 1 and 10 over 1: \(same)", same.allSatisfy { $0.verdict == reached && $0.now == [11, 10, 2026] }), ("01: \(zero)", zero.allSatisfy { $0.verdict == reached && $0.now == [11, 1, 2026] })])

  /// In front, where no part takes the focus. `lands`: whether the click gives the part the keyboard, or another field.
  func clicked(lands: Bool) -> (now: [Double], keys: Int, verdict: Verdict?, r: Refused?) {
    let f = dateField([.month, .day, .year]), parts = axElements(f.mac.has[f.el]?[kAXChildrenAttribute] as AnyObject?), other = f.mac.add(kAXTextFieldRole)
    for (i, part) in parts.enumerated() { f.mac.frames[part] = CGRect(x: 100 + i * 50, y: 100, width: 40, height: 20) }
    f.mac.noFocus = Set(parts); f.mac.mute = Set(parts)
    f.mac.onHand = { if case let .clicks(at) = $0 { f.mac.focused = lands ? parts.first { f.mac.frames[$0]!.contains(at[0]) } : other } }
    let got = f.mac.run(set("2026-12-31"), on: f.el)
    return (f.now(), f.mac.sent.filter { $0 == "key" }.count, got.verdict, got.r)
  }
  let there = clicked(lands: true), elsewhere = clicked(lands: false)
  check("C8 a part that takes the keyboard only from a click", [("all digits: \(there)", there.verdict == reached && there.now == [12, 31, 2026] && there.keys == 8),
    ("the keyboard is elsewhere: \(elsewhere)", elsewhere.r?.message == "The parts of this date do not take the keyboard." && elsewhere.keys == 0 && elsewhere.now == [1, 5, 2025])])
}

private func dateCases() {
  let day = dateField([.day, .month, .year]), month = dateField([.month, .day, .year]), time = dateField([.month, .day, .year, .hourOf12, .minute, .half]), night = dateField([.hour, .minute])
  let a = day.mac.run(set("2026-12-31"), on: day.el), b = month.mac.run(set("2026-12-31"), on: month.el), c = time.mac.run(set("2026-12-31 14:30"), on: time.el), d = night.mac.run(set("00:05"), on: night.el)
  let page = Program(), field = page.add("AXDateField", [kAXValueAttribute: "2026-01-05"], can: [kAXValueAttribute]), own = Program()
  let whole = own.add("AXDateTimeArea", [kAXValueAttribute: Calendar(identifier: .gregorian).date(from: DateComponents(year: 2025, month: 2, day: 3, hour: 7, minute: 15))!], can: [kAXValueAttribute])
  let e = page.run(set("2026-12-31"), on: field, web: true), f = own.run(set("2026-12-31"), on: whole), kept = own.has[whole]?[kAXValueAttribute] as? Date
  let deaf = Program(), dead = deaf.add("AXDateField", [kAXValueAttribute: "2026-01-05"], can: [kAXValueAttribute])
  deaf.onSet = { _, _, _ in }
  let behind = dateField([.day, .month, .year])
  // The program gives the keyboard to its next field after two digits of the year.
  let hasty = dateField([.year, .month, .day]), next = hasty.mac.add(kAXTextFieldRole), keys = hasty.mac.onKey
  var stray = "", took = 0
  hasty.mac.onKey = { s, code in
    if hasty.mac.focused == next { stray += s; return }
    keys(s, code); took += 1
    if took == 2 { hasty.mac.focused = next }
  }
  let left = hasty.mac.run(set("2026-12-31"), on: hasty.el)
  check("C8 the keyboard leaves on the way", [("no digit lands elsewhere: \(stray)", stray.isEmpty && hasty.now() == [20, 1, 5]), ("not told as done", left.r == nil && [.sent, .other].contains(left.verdict))])
  check("C8 a date", [("day first: \(day.now())", a.verdict == reached && day.now() == [31, 12, 2026]), ("month first: \(month.now())", b.verdict == reached && month.now() == [12, 31, 2026]), ("with an afternoon: \(time.now())", c.verdict == reached && time.now() == [12, 31, 2026, 2, 30, 1]),
    ("midnight: \(night.now())", d.verdict == reached && night.now() == [0, 5]), ("of a page", e.verdict == reached && page.has[field]?[kAXValueAttribute] as? String == "2026-12-31"),
    ("a date of macOS keeps its time", f.verdict == reached && kept.map { Calendar(identifier: .gregorian).dateComponents([.hour, .minute], from: $0) } == DateComponents(hour: 7, minute: 15)), ("a page that ignores it", deaf.run(set("2026-12-31"), on: dead, web: true).verdict == .sent),
    ("no time in it", day.mac.run(set("14:30"), on: day.el).r?.code == .badInput), ("parts of a page from behind", behind.mac.run(set("2026-12-31"), on: behind.el, web: true).r?.code == .notFound && behind.mac.quiet)])
}

// MARK: rows, pop-ups and menus

/// Each row holds a cell with its name in it. `by`: the attribute that takes a selection, nil when each row takes its own.
private func list(_ titles: [String], chosen: [Int] = [], by: String? = kAXSelectedRowsAttribute, seen: Range<Int>? = nil) -> (mac: Program, el: AXUIElement, rows: [AXUIElement], chosen: () -> [Int]) {
  let mac = Program(), rows = titles.map { t in mac.add(kAXRowRole, kids: [mac.add("AXCell", kids: [mac.add(kAXStaticTextRole, [kAXValueAttribute: t])])], can: by == nil ? [kAXSelectedAttribute] : []) }
  let el = mac.add(kAXTableRole, [kAXRowsAttribute: rows, kAXSelectedRowsAttribute: chosen.map { rows[$0] }], kids: rows, can: Set([by].compactMap { $0 }))
  if let seen { mac.show(el, kAXVisibleRowsAttribute, Array(rows[seen])) }
  mac.onSet = { of, name, value in
    guard of != el else { return mac.show(el, kAXSelectedRowsAttribute, value) }
    let rest = axElements(mac.has[el]?[kAXSelectedRowsAttribute] as AnyObject?).filter { $0 != of }
    mac.show(el, kAXSelectedRowsAttribute, name == kAXSelectedAttribute && value as! Bool ? rest + [of] : rest)
  }
  mac.frames[el] = CGRect(x: 0, y: 0, width: 400, height: 400)
  return (mac, el, rows, { axElements(mac.has[el]?[kAXSelectedRowsAttribute] as AnyObject?).compactMap { rows.firstIndex(of: $0) }.sorted() })
}
private func pick(_ rows: String...) -> Json { ["verb": "pick", "rows": rows] }

private func rowCases() {
  let four = ["Ada", "Ben", "Cid", "Dee"], ways = [kAXSelectedRowsAttribute, kAXSelectedChildrenAttribute, nil].map { by -> (String, Bool) in
    let l = list(four, chosen: [0, 1], by: by), got = l.mac.run(pick("Dee", "Cid"), on: l.el)
    return (by ?? "each row", got.verdict == reached && l.chosen() == [2, 3])
  }
  let deaf = list(four, chosen: [0, 1]), keeps = list(four, chosen: [0, 1], by: nil), twice = list(["Ada", "Ben", "Ada"], chosen: [1]), front = list(four, chosen: [0, 1], by: "")
  deaf.mac.onSet = { _, _, _ in }
  keeps.mac.onSet = { _, _, value in if value as! Bool { keeps.mac.show(keeps.el, kAXSelectedRowsAttribute, keeps.rows) } }
  front.mac.onHand = { _ in front.mac.show(front.el, kAXSelectedRowsAttribute, [front.rows[2], front.rows[3]]) }
  let both = twice.mac.run(pick("Ada"), on: twice.el), by = front.mac.run(pick("Cid", "Dee"), on: front.el), already = list(four, chosen: [2]), one = list(four, chosen: [0])
  let press = Aim(pid: Program.pid, window: 7, role: kAXStaticTextRole, web: false, el: axElements(one.mac.has[axElements(one.mac.has[one.rows[1]]?[kAXChildrenAttribute] as AnyObject?)[0]]?[kAXChildrenAttribute] as AnyObject?)[0])
  let clicked = try? BehindEngine(calls: one.mac.calls).send(.press, to: press, still: {}, may: {}, deadlineNs: nowNs() + 5_000_000_000)
  check("C9 exactly the rows that were asked for", ways + [("it says yes and does nothing", deaf.mac.run(pick("Cid"), on: deaf.el).verdict == .sent), ("others stay selected", keeps.mac.run(pick("Cid"), on: keeps.el).verdict == .sent), ("two of one name", both.r?.code == .ambiguous && twice.mac.quiet),
    ("in front: clicks", by.verdict == reached && front.mac.hands == ["clicks 2"]), ("already so", already.mac.run(pick("Cid"), on: already.el).verdict == reached && already.mac.quiet), ("a click on a row from behind", clicked == true && one.chosen() == [1])])

  /// Its rows are made anew after the first of several writes; `then`: what it shows as chosen.
  func anew(_ then: [Int]) -> (verdict: Verdict?, r: Refused?, writes: Int) {
    let l = list(four, chosen: [0, 1], by: nil), take = l.mac.onSet!
    l.mac.onSet = { take($0, $1, $2); l.mac.gone = Set(l.rows); l.mac.show(l.el, kAXSelectedRowsAttribute, then.map { l.rows[$0] }) }
    let end = l.mac.run(pick("Cid", "Dee"), on: l.el)
    return (end.verdict, end.r, l.mac.sent.count)
  }
  let half = anew([2]), full = anew([2, 3]), never = list(four, chosen: [0, 1], by: nil)
  never.mac.gone = Set(never.rows)
  let nothing = never.mac.run(pick("Cid", "Dee"), on: never.el)
  check("C25 a list that is made anew between two writes", [("a part went out, so it is not told as not done: \(half)", half.r == nil && [.sent, .other].contains(half.verdict) && half.writes == 2), ("it shows the rows all the same: \(full)", full.verdict == reached),
    ("before the first: not done: \(nothing)", nothing.verdict == .failed)])

  let many = (0..<3_000).map { "Row \($0)" }, long = list(many, chosen: [1], seen: 0..<30), far = long.mac.run(pick("Row 2900"), on: long.el), reads = long.mac.reads
  let gone = list(many, chosen: [1], seen: 0..<30), missing = gone.mac.run(pick("Row 29000"), on: gone.el)
  check("C10 a row far down a list of 3,000", [("found with \(reads) reads", far.verdict == reached && long.chosen() == [2_900] && reads < 3_000 * 10), ("a missing one", missing.r?.code == .notFound && names(missing.r).contains("Row 2900") && names(missing.r).count <= 8), ("nothing changed", gone.chosen() == [1] && gone.mac.quiet)])
}

private let click: Json = ["verb": "click"]
/// The first of what lies in it, so many levels down.
private func inside(_ mac: Program, _ el: AXUIElement, _ depth: Int = 1) -> AXUIElement {
  (0..<depth).reduce(el) { at, _ in axElements(mac.has[at]?[kAXChildrenAttribute] as AnyObject?)[0] }
}

private func clickedRowCases() {
  let ten = (1...10).map { "Row \($0)" }
  let ways = [kAXSelectedRowsAttribute, nil].flatMap { by in (0...2).map { depth -> (String, Bool) in
    let l = list(ten, chosen: [0, 1], by: by), got = l.mac.run(click, on: inside(l.mac, l.rows[6], depth))
    return ("\(by ?? "each row"), \(depth) deep: \(got)", got.verdict == reached && l.chosen() == [6] && !l.mac.sent.contains(kAXPressAction))
  } }
  let again = list(ten, chosen: [6]), chosen = again.mac.run(click, on: again.rows[6])
  let deaf = list(ten, chosen: [0]), forgets = list(ten, chosen: [0]), other = list(ten, chosen: [0])
  deaf.mac.onSet = { _, _, _ in }
  // Its list says yes right away, and by our own look it is the old one again.
  forgets.mac.onSet = { _, name, value in
    forgets.mac.show(forgets.el, name, value)
    let from = forgets.mac.reads
    forgets.mac.onRead = { if forgets.mac.reads > from + 2 { forgets.mac.show(forgets.el, name, [forgets.rows[0]]) } }
  }
  other.mac.onSet = { _, name, _ in other.mac.show(other.el, name, [other.rows[6], other.rows[7]]) }
  check("C19 a click from behind on a row that takes no press chooses it alone", ways + [("again: nothing goes out", chosen.verdict == reached && again.mac.quiet), ("the list ignores it", deaf.mac.run(click, on: deaf.rows[6]).verdict == .sent),
    ("it takes it and forgets it: \(forgets.mac.run(click, on: forgets.rows[6]))", forgets.chosen() == [0] && forgets.mac.run(click, on: forgets.rows[6]).verdict == .sent), ("another row too", other.mac.run(click, on: other.rows[6]).verdict == .sent)])

  let l = list(["Ada", "Ben"], chosen: [0]), button = l.mac.add(kAXButtonRole, offers: [kAXPressAction]), dead = l.mac.add(kAXButtonRole), text = inside(l.mac, l.rows[1], 2)
  for el in [button, dead] { l.mac.show(el, kAXParentAttribute, l.rows[1]) }
  l.mac.show(l.rows[1], kAXChildrenAttribute, axElements(l.mac.has[l.rows[1]]?[kAXChildrenAttribute] as AnyObject?) + [button, dead])
  let beside = l.mac.run(click, on: text), alone = l.chosen() == [1] && !l.mac.sent.contains(kAXPressAction)
  let refused = l.mac.run(click, on: dead), pressed = l.mac.run(click, on: button)
  check("C20 a text in a row with a button beside it", [("the row is chosen, the button not pressed", beside.verdict == reached && alone), ("a button that takes no press is no row", refused.r?.code == .notFound), ("the button itself is pressed: that the row is chosen proves nothing", pressed.verdict == .sent && l.mac.sent.filter { $0 == kAXPressAction }.count == 1)])

  let own = list(["Ada", "Ben"], chosen: [0]); own.mac.offers[own.rows[1]] = [kAXPressAction]
  let press = own.mac.run(click, on: own.rows[1])
  let right = list(["Ada", "Ben"], chosen: [0]), twice = list(["Ada", "Ben"], chosen: [0])
  check("C21 a row that offers a press, and other clicks", [("pressed once, not chosen by us", press.r == nil && own.mac.sent == [kAXPressAction] && own.chosen() == [0]), ("not claimed", press.verdict == .sent),
    ("a right click", right.mac.run(["verb": "click", "button": "right"], on: right.rows[1]).r?.code == .notFound && right.mac.quiet), ("a double click", twice.mac.run(["verb": "click", "count": 2], on: twice.rows[1]).r != nil && twice.mac.quiet)])

  // A list of other things than rows: an entry of it is chosen only where that can be.
  func entries(_ role: String, can: Set<String>) -> (mac: Program, el: AXUIElement, entry: AXUIElement) {
    let mac = Program(), entry = mac.add(role), el = mac.add(kAXListRole, [kAXSelectedChildrenAttribute: [AXUIElement]()], kids: [entry], can: can)
    return (mac, el, entry)
  }
  let plain = entries(kAXStaticTextRole, can: [kAXSelectedChildrenAttribute]), fixed = entries(kAXStaticTextRole, can: []), field = entries(kAXTextFieldRole, can: [kAXSelectedChildrenAttribute])
  _ = field.mac.run(click, on: field.entry)
  check("C22 an entry of a list without rows", [("chosen", plain.mac.run(click, on: plain.entry).verdict == reached && axElements(plain.mac.has[plain.el]?[kAXSelectedChildrenAttribute] as AnyObject?) == [plain.entry]), ("a list where nothing can be chosen", fixed.mac.run(click, on: fixed.entry).r?.code == .notFound && fixed.mac.quiet),
    ("a field in it is a field", axElements(field.mac.has[field.el]?[kAXSelectedChildrenAttribute] as AnyObject?).isEmpty)])

  /// What a click of the real mouse is judged by.
  func front(_ l: (mac: Program, el: AXUIElement, rows: [AXUIElement], chosen: () -> [Int]), on el: AXUIElement, plain: Bool = true, _ then: () -> Void = {}) -> Verdict? {
    do {
      let watch = try Watched(.press, of: Subject(pid: Program.pid, window: 7, el: el, choosesRow: plain), calls: l.mac.witness, ledgers: Ledgers()) {}
      then()
      return try watch.verdict(left: true)
    } catch { log("no verdict: \(error)"); return nil }
  }
  let three = ["Ada", "Ben", "Cid"], a = list(three, chosen: [0]), b = list(three, chosen: [1]), c = list(three, chosen: [0]), d = list(three, chosen: [1])
  let dull = d.mac.add(kAXButtonRole); d.mac.show(dull, kAXParentAttribute, d.rows[1])
  let offering = list(three, chosen: [1]); offering.mac.offers[offering.rows[1]] = [kAXPressAction]
  check("C23 a click of the real mouse on a row: the choice proves it", [("chosen by it", front(a, on: inside(a.mac, a.rows[1], 2)) { a.mac.show(a.el, kAXSelectedRowsAttribute, [a.rows[1]]) } == reached), ("chosen already", front(b, on: b.rows[1]) == reached), ("nothing happened", front(c, on: c.rows[1]) == .sent),
    ("a dead button in the chosen row", front(d, on: dull) == .sent), ("a row that takes a press", front(offering, on: offering.rows[1]) == .sent), ("with a key held or twice", front(b, on: b.rows[1], plain: false) == .sent)])
  check("C23 which clicks those are", [("a click", (try? Act(["verb": "click", "snap": "s", "at": ["ref": 0]]))?.isPlainClick == true)] + ([["button": "right"], ["count": 2], ["hold": ["cmd"]], ["ms": 500]] as [Json]).map { more in
    ("\(more)", (try? Act((["verb": "click", "snap": "s", "at": ["ref": 0]] as Json).merging(more) { $1 }))?.isPlainClick == false) })
}

private func moreCases() {
  /// The first line of a page's details. `can`: its state can be written.
  func more(_ role: String, open: Bool = false, can: Bool = true, offers: [String] = []) -> (mac: Program, el: AXUIElement, isOpen: () -> Bool?) {
    let mac = Program(), el = mac.add(role, [kAXExpandedAttribute: open, kAXTitleAttribute: "More"], can: can ? [kAXExpandedAttribute] : [], offers: offers)
    return (mac, el, { mac.has[el]?[kAXExpandedAttribute] as? Bool })
  }
  let ways = [kAXDisclosureTriangleRole, kAXButtonRole].flatMap { role in [false, true].map { open -> (String, Bool) in
    let m = more(role, open: open), got = m.mac.run(click, on: m.el, web: true)
    return ("\(role), open \(open): \(got)", got.verdict == .done(.state) && m.isOpen() == !open && m.mac.sent == ["\(kAXExpandedAttribute)="])
  } }
  let deaf = more(kAXDisclosureTriangleRole), fixed = more(kAXDisclosureTriangleRole, can: false), plain = more(kAXButtonRole, offers: [kAXPressAction]), text = more(kAXStaticTextRole)
  deaf.mac.onSet = { _, _, _ in }
  let ignored = deaf.mac.run(click, on: deaf.el, web: true)
  _ = plain.mac.run(click, on: plain.el, web: true)
  check("C24 the line that opens more of a page", ways + [("it takes it and does nothing: \(ignored)", ignored.verdict == .sent && deaf.isOpen() == false), ("neither offered: refused", fixed.mac.run(click, on: fixed.el, web: true).r?.code == .notFound && fixed.mac.quiet),
    ("one that takes a press is pressed", plain.mac.sent == [kAXPressAction]), ("something else is left alone", text.mac.run(click, on: text.el, web: true).r?.code == .notFound && text.mac.quiet)])
  /// The triangle of a program's own window in front, whose place nobody says.
  func fold(open: Bool, works: Bool = true) -> (verdict: Verdict?, sent: [String], hands: [String], isOpen: Bool) {
    let mac = Program(), el = mac.add(kAXDisclosureTriangleRole, [kAXValueAttribute: open ? 1.0 : 0.0,kAXTitleAttribute: "Options"], offers: [kAXPressAction])
    mac.onHand = { _ in }
    mac.onAct = { of, _ in if works { mac.show(of, kAXValueAttribute, mac.number(of) == 0 ? 1.0 : 0.0) } }
    let got = mac.run(click, on: el)
    return (got.verdict, mac.sent, mac.hands, (mac.has[el]?[kAXValueAttribute] as? NSNumber)?.boolValue == true)
  }
  let opens = fold(open: false), closes = fold(open: true), dead = fold(open: false, works: false)
  check("C25 a part that opens in front is pressed without the pointer", [("it opens: \(opens)", opens.verdict == .done(.state) && opens.isOpen), ("it closes: \(closes)", closes.verdict == .done(.state) && !closes.isOpen),
    ("a dead one: \(dead)", dead.verdict == .sent), ("no hand", [opens, closes, dead].allSatisfy { $0.sent == [kAXPressAction] && $0.hands.isEmpty })])
}

/// `opens`: the menu comes up; `takes`: an item becomes its value; `apart`: the menu hangs nowhere in the tree, as in a page.
/// `shadow`: as Chrome has it, a second menu under the button whose items have no title, and which nothing closes. `lateNs`: the real one comes that much after it.
/// `blank`: the items of the menu have no title.
private func popUp(opens: Bool = true, takes: Bool = true, apart: Bool = false, shadow: Bool = false, lateNs: UInt64 = 0, blank: Bool = false) -> (mac: Program, el: AXUIElement, isOpen: () -> Bool) {
  let mac = Program(), items = [("Red", true), ("Green", true), ("Blue", false)].map { mac.add(kAXMenuItemRole, [kAXTitleAttribute: blank ? "" : $0.0, kAXEnabledAttribute: $0.1]) }
  let menu = mac.add(kAXMenuRole, kids: items), el = mac.add(kAXPopUpButtonRole, [kAXValueAttribute: "Red"], offers: [kAXPressAction])
  let shade = mac.add(kAXMenuRole, kids: ["Red", "Green", "Blue"].map { mac.add(kAXMenuItemRole, [kAXTitleAttribute: "", kAXValueAttribute: $0]) })
  var up: UInt64 = 0
  var open: [AXUIElement] = [] { didSet { if !apart || (shadow && open.isEmpty) { mac.show(el, kAXChildrenAttribute, open) } } }
  if apart {
    let older = mac.add(kAXMenuRole, kids: [mac.add(kAXMenuItemRole, [kAXTitleAttribute: "Green"])]) // another menu, open all the time
    mac.menus = { (nowNs() >= up ? open : []) + [older] }
  }
  mac.onAct = { of, name in
    if of == el, name == kAXPressAction {
      if shadow { mac.show(el, kAXChildrenAttribute, [shade]) }
      if opens { up = nowNs() + lateNs; open = [menu] }
      return
    }
    guard of == menu || items.contains(of) else { return }
    if name == kAXPressAction, takes, items.contains(of) { mac.show(el, kAXValueAttribute, mac.has[of]![kAXTitleAttribute]!) }
    open = []
  }
  return (mac, el, { !open.isEmpty })
}

private func popUpCases() {
  let same = popUp(), other = popUp(), none = popUp(), off = popUp(), liar = popUp(takes: false)
  let a = same.mac.run(pick("Red"), on: same.el), b = other.mac.run(pick("Green"), on: other.el), c = none.mac.run(pick("Gree"), on: none.el), d = off.mac.run(pick("Blue"), on: off.el)
  check("C11 a pop-up", [("already chosen: not opened", a.verdict == reached && same.mac.quiet), ("another value", b.verdict == reached && other.mac.sent == [kAXPressAction, kAXPressAction]), ("missing: closed again", c.r?.code == .notFound && names(c.r).first == "Green" && !none.isOpen() && none.mac.sent.last == kAXCancelAction),
    ("switched off: closed again", d.r?.code == .disabled && !off.isOpen()), ("it says yes and keeps its value", liar.mac.run(pick("Green"), on: liar.el).verdict == .sent)])

  let page = popUp(apart: true), lacks = popUp(apart: true), dead = popUp(opens: false, apart: true)
  let e = page.mac.run(pick("Green"), on: page.el, web: true), f = lacks.mac.run(pick("Gree"), on: lacks.el, web: true), g = dead.mac.run(pick("Green"), on: dead.el, web: true)
  check("C17 a pop-up whose menu hangs nowhere under it", [("picked in its own menu", e.verdict == reached && page.mac.has[page.el]?[kAXValueAttribute] as? String == "Green" && !page.isOpen()), ("missing: closed again", f.r?.code == .notFound && !lacks.isOpen() && lacks.mac.sent.last == kAXCancelAction),
    ("a menu that was open before is not taken for it", g.r?.code == .helper && dead.mac.sent == [kAXPressAction, kAXCancelAction])])

  let two = popUp(apart: true, shadow: true), gone = popUp(apart: true, shadow: true), slow = popUp(apart: true, shadow: true, lateNs: 200_000_000), only = popUp(opens: false, apart: true, shadow: true)
  let h = two.mac.run(pick("Green"), on: two.el, web: true), i = gone.mac.run(pick("Gree"), on: gone.el, web: true), j = slow.mac.run(pick("Green"), on: slow.el, web: true), k = only.mac.run(pick("Green"), on: only.el, web: true)
  let bare = popUp(blank: true), n = bare.mac.run(pick("Green"), on: bare.el)
  func green(_ p:(mac: Program, el: AXUIElement, isOpen: () -> Bool)) -> Bool { p.mac.has[p.el]?[kAXValueAttribute] as? String == "Green" && !p.isOpen() }
  check("C26 a pop-up of a page with a second menu under it, without titles", [("picked in the real menu", h.verdict == reached && green(two)),
    ("missing: the names of the real menu, which is closed", i.r?.message == "Nothing there has this name." && names(i.r).first == "Green" && !gone.isOpen() && gone.mac.sent.last == kAXCancelAction),
    ("the real menu comes late", j.verdict == reached && green(slow)), ("the second one alone: nothing pressed", k.r?.message == "The menu of the pop-up did not come up." && only.mac.sent == [kAXPressAction, kAXCancelAction]),
    ("a native one without titles is closed", n.r?.message == "The menu of the pop-up did not come up." && !bare.isOpen() && bare.mac.sent == [kAXPressAction, kAXCancelAction])])
}

/// File > Export > PDF…, Print…, and two items named Twin; Recent is filled only once File is open. What gets pressed is noted by title.
private func menus() -> (mac: Program, item: ([String]) throws -> MenuHit, pressed: () -> [String], isOpen: () -> Bool) {
  let mac = Program()
  func item(_ title: String, on: Bool = true, _ kids: [AXUIElement]? = nil) -> AXUIElement { mac.add(kAXMenuItemRole, [kAXTitleAttribute: title, kAXEnabledAttribute: on], kids: kids.map { [mac.add(kAXMenuRole, kids: $0)] } ?? []) }
  let old = item("letter"), recent = item("Recent", []), file = item("File", [item("Export", [item("PDF\u{2026}"), item("Picture", on: false)]), item("Print to Office\u{2026}"), item("Twin"), item("Twin"), item("Gone", on: false, [item("Deep")]), recent])
  let bar = mac.add(kAXMenuBarRole, kids: [item("Apple", [item("Sleep")]), file])
  mac.has[AXUIElementCreateApplication(Program.pid)] = [kAXMenuBarAttribute: bar]
  var pressed: [String] = [], open = false
  mac.onAct = { of, name in
    if name == kAXCancelAction { open = false; return }
    pressed.append(mac.has[of]?[kAXTitleAttribute] as? String ?? "?")
    if of == file { open = true } else if of == recent { mac.show(axElements(mac.has[recent]?[kAXChildrenAttribute] as AnyObject?)[0], kAXChildrenAttribute, [old]) } else { open = false }
  }
  return (mac, { try menuItem($0, in: bar, read: mac.calls.read) }, { pressed }, { open })
}
private func refusal(_ f: () throws -> Any) -> Refused? { do { _ = try f(); return nil } catch { return error as? Refused } }

private func menuCases() {
  func choose(_ path: [String], may: @escaping (BehindEngine) throws -> Void = { _ in }) -> (verdict: Verdict?, r: Refused?, pressed: [String], isOpen: Bool, closed: Bool) {
    let m = menus()
    guard let hit = try? m.item(path) else { return (nil, nil, [], false, false) }
    let got = m.mac.run(["verb": "choose", "path": path], on: hit.el, may: may)
    return (got.verdict, got.r, m.pressed(), m.isOpen(), m.mac.sent.contains(kAXCancelAction))
  }
  let m = menus(), pdf = choose(["File", "Export", "PDF\u{2026}"]), begins = choose(["File", "Print\u{2026}"]), off = choose(["File", "Export", "Picture"]), deep = choose(["File", "Recent", "letter"]), lacks = choose(["File", "Recent", "nothing"]), sleep = choose(["Apple", "Sleep"])
  let twin = refusal { try m.item(["File", "Twin"]) }, unknown = refusal { try m.item(["File", "Exp"]) }, far = try? m.item(["File", "Recent", "letter"]), gone = try? m.item(["File", "Gone", "Deep"])
  check("C12 an item of a menu", [("pressed", pdf.verdict == .sent && pdf.pressed == ["PDF\u{2026}"]), ("by how it begins", begins.pressed == ["Print to Office\u{2026}"]), ("switched off", off.r?.code == .disabled && off.pressed.isEmpty && (try? m.item(["File", "Export", "Picture"]))?.enabled == false), ("off on the way", gone?.enabled == false && gone?.depth == 2),
    ("two of one title", twin?.code == .ambiguous), ("unknown", unknown?.code == .notFound && names(unknown).first == "Export"), ("a menu filled only when open", far?.depth == 2 && deep.pressed == ["File", "Recent", "letter"] && deep.verdict == .sent), ("not in it: closed again", lacks.r?.code == .notFound && names(lacks.r) == ["letter"] && !lacks.isOpen && lacks.closed),
    ("of macOS, from behind", sleep.r?.code == .badInput && sleep.pressed.isEmpty), ("looking for it touches nothing", m.mac.quiet)])

  // The brake lets so many things go out, then Stop.
  func stop(after n: Int, _ code: Reason = .stopped) -> (BehindEngine) throws -> Void { var left = n; return { _ in left -= 1; if left < 0 { throw Refused(code, "Stopped.") } } }
  let steps = slider(0, 0, 1_000, steps: 10, writes: { _ in nil }), rows = list((0..<3_000).map { "Row \($0)" }, chosen: [1]), box = popUp(), late = popUp(opens: false), ends = popUp(), deepStop = choose(["File", "Recent", "letter"], may: stop(after: 1))
  let a = steps.mac.run(set("900"), on: steps.el, may: stop(after: 4)), b = rows.mac.run(pick("Row 2900"), on: rows.el, may: stop(after: 100)), c = box.mac.run(pick("Green"), on: box.el, may: stop(after: 1, .paused))
  let began = nowNs(), d = late.mac.run(pick("Green"), on: late.el, seconds: 0.2), ms = Int((nowNs() - began) / 1_000_000)
  ends.mac.onSet = nil
  var asked = 0
  let e = ends.mac.run(pick("Green"), on: ends.el, may: { engine in asked += 1; if asked == 2 { engine.cancel() } })
  check("C14 Stop, the owner's hand and the end of the time", [("in the steps of a slider", a.r?.code == .stopped && a.r?.began == true && steps.mac.number(steps.el) == 30), ("in a search for rows", b.r?.code == .stopped && rows.mac.quiet), ("his hand, with a pop-up open", c.r?.code == .paused && !box.isOpen() && box.mac.sent.last == kAXCancelAction),
    ("the time, after \(ms) ms", d.r?.code == .helper && ms < 600 && late.mac.sent.last == kAXCancelAction), ("the engine ended", e.r?.code == .stopped && !ends.isOpen()), ("a menu that was opened", deepStop.r?.code == .stopped && !deepStop.isOpen && deepStop.pressed == ["File"])])
}

// MARK: what the dashboard sends

private func wireCases() {
  func said(_ v: Json) -> String? { refusal { try Act(v.merging(["snap": "s", "at": ["ref": 0]]) { a, _ in a }) }?.message }
  let wrong: [Json] = [set("abc"), set("101%"), set("2026-02-30"), set("24:00"), set("1e5"), ["verb": "set", "value": 5], select(""), select("a", ["nth": 0]), select("a", ["mode": "all"]), select("a", ["mode": "before", "end": "b"]), ["verb": "pick", "rows": [String]()], pick("A", " A"), pick(String(repeating: "x", count: 201)),
    ["verb": "choose", "path": ["File"]], ["verb": "choose", "path": ["File", "\u{2026}"]], ["verb": "choose", "path": ["File", ""]]]
  let right: [Json] = [set("-5.5"), set("40%"), set("2028-02-29"), set("2026-12-31 14:30"), select("a", ["end": "b", "nth": 999]), pick("A", "B"), ["verb": "choose", "path": ["File", "Print\u{2026}"]]]
  let days = dateParts([(1, 31), (1, 12), (1, 9999)]), clock = dateParts([(1, 12), (0, 59), (0, 59), (0, 1)])
  check("C15 what is not allowed is refused before anything happens", wrong.enumerated().map { ("wrong \($0)", said($1) != nil) } + right.enumerated().map { ("right \($0)", said($1) == nil) } + [("parts of a date", days == [.day, .month, .year]), ("of a time", clock == [.hourOf12, .minute, .second, .half]), ("two alike tell nothing", dateParts([(1, 12), (1, 12)]) == nil)])
}

/// Whether all went well.
func controlCases() -> Bool {
  textCases(); numberCases(); amountCases(); dateCases(); digitCases(); rowCases(); clickedRowCases(); moreCases(); popUpCases(); menuCases(); wireCases()
  let told = ["Rina", "Ada", "Cid", "Row 29", "Green", "Gree", "Blue", "letter", "Export", "Picture", "Twin"].filter { word in messages.contains { $0.contains(word) } }
  check("C16 no refusal quotes a text or a name", [("\(told)", told.isEmpty && messages.count > 15)])
  return !failed
}
