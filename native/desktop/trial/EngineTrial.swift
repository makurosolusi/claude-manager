// Drives the real BehindEngine with a stand-in for macOS, so that nothing on the screen is touched. One line per check; exit 1 when one fails.
import AppKit

/// One program with one element in a scroll area. Notes in order whatever would have gone out.
private final class FakeMac {
  struct Key: Equatable { let code: Int64, down: Bool, text: String, flags: CGEventFlags }
  private let lock = NSLock()
  private var all: [String] = [], down: [Key] = [], last: UInt64 = 0
  var offers = [kAXPressAction, kAXShowMenuAction], canSet: Set<String> = [kAXValueAttribute, kAXSelectedTextAttribute], document = false, focused = true
  /// It does not say in time what can be done with the element, always or from then on.
  var silent = false, silentFrom = UInt64.max
  /// What the element answers, by action or attribute, and what it does meanwhile.
  var answers: [String: AXError] = [:], shown = "", takes = true, during: () -> Void = {}
  /// What is selected in the element; nil: the caret at the end. `readable`: it says what it shows.
  var selected: CFRange?, readable = true
  /// What the elements around it answer; an empty attribute is one that came too late.
  var around: [AXUIElement: [String: Any]] = [
    el: [kAXParentAttribute: page], page: [kAXRoleAttribute: "AXWebArea", kAXParentAttribute: area],
    area: [kAXRoleAttribute: kAXScrollAreaRole, kAXVerticalScrollBarAttribute: upright, kAXHorizontalScrollBarAttribute: flat, kAXContentsAttribute: [page] as CFArray],
    upright: [kAXRoleAttribute: kAXScrollBarRole, kAXValueAttribute: 0.0], flat: [kAXRoleAttribute: kAXScrollBarRole, kAXValueAttribute: 0.5]]
  var sizes = [el: CGSize(width: 100, height: 20), area: CGSize(width: 400, height: 500), page: CGSize(width: 1400, height: 2000), upright: CGSize(width: 15, height: 9000), flat: CGSize(width: 9000, height: 15)]
  var fixed: Set<AXUIElement> = [], barTakes = true
  /// Of a Chrome-like program: when it was asked for its whole tree. `offersFrom`, `focusedFrom`: only then it says so.
  var asked: UInt64?, offersFrom: UInt64 = 0, focusedFrom: UInt64 = 0
  /// What has the keyboard, one of `address`, `view` and `area` (nobody knows); nil: `el` when it is `focused`, which the program itself says. With `view` the page has it, and
  /// the field that got the caret takes the keys. `viewTakes`: asked for it, the view gets the keyboard. `back`: the caret gives it to the address bar again.
  var keyboard: AXUIElement?, viewTakes = true, back = false, typedAbove = ""
  /// Its own words for copy, cut and paste; nil: its menu bar is silent. And how often they were searched for.
  var words: Set<String>? = [], searches = 0

  private func note(_ s: String) { lock.withLock { all.append(s) } }
  var sent: [String] { lock.withLock { all } }
  var keys: [Key] { lock.withLock { down } }
  var letters: String { keys.filter { $0.down }.map(\.text).joined() }
  var lastKeyNs: UInt64 { lock.withLock { last } }

  var calls: BehindCalls {
    BehindCalls(
      actions: { _ in self.silent || nowNs() >= self.silentFrom ? nil : nowNs() < self.offersFrom ? [] : self.offers },
      act: { el, name in self.note(el == save ? "\(name) Save" : name); self.during(); return self.answers[name] ?? .success },
      settable: { of, name in self.silent ? nil : of == el ? self.canSet.contains(name) : !self.fixed.contains(of) },
      set: { of, name, value in
        var range = CFRange()
        if of != el, name == kAXFocusedAttribute {
          self.note("\(of == view ? "view" : self.around[of]?[kAXRoleAttribute] as? String ?? "?") \(name)=\(value as! Bool)")
          if of == view, self.viewTakes { self.keyboard = view }
          return .success
        }
        if of != el {
          let to = value as! Double
          self.note("\(of == upright ? "upright" : of == flat ? "flat" : "?")=\(to)")
          if self.barTakes { self.around[of]?[name] = to }
          return self.answers[name] ?? .success
        }
        let isRange = CFGetTypeID(value) == AXValueGetTypeID() && AXValueGetValue(value as! AXValue, .cfRange, &range)
        self.note("\(name)=\(isRange ? "{\(range.location),\(range.length)}" : CFGetTypeID(value) == CFBooleanGetTypeID() ? "\(value as! Bool)" : value as! String)")
        let answer = self.answers[name] ?? .success
        guard answer == .success, self.takes else { return answer }
        if isRange { self.selected = range; self.focused = self.focused || self.keyboard != nil; if self.back { self.keyboard = address } }
        if let text = value as? String { if name == kAXValueAttribute { self.shown = text } else { self.write(text) } }
        return answer
      },
      read: { of, name in
        if of == el, name == kAXValueAttribute { return self.readable ? self.shown as CFString : nil }
        if of == el, name == kAXFocusedAttribute { return (self.focused && nowNs() >= self.focusedFrom) as CFBoolean }
        if of == el, name == kAXSelectedTextRangeAttribute { return self.selected.flatMap { r in var r = r; return AXValueCreate(.cfRange, &r) } }
        let answer = self.around[of]?[name]
        if answer as? String == "" { Late.note(.cannotComplete); return nil }
        return answer as AnyObject?
      },
      frame: { of in self.sizes[of].map { CGRect(origin: .zero, size: $0) } },
      inDocument: { _ in self.document },
      post: { e, pid in
        guard [.keyDown, .keyUp].contains(e.type) else { return self.note("no key but event \(e.type.rawValue)") }
        let marked = e.getIntegerValueField(.eventSourceUserData) == ourMark
        var n = 0, units = [UniChar](repeating: 0, count: 40)
        e.keyboardGetUnicodeString(maxStringLength: 40, actualStringLength: &n, unicodeString: &units)
        let code = e.getIntegerValueField(.keyboardEventKeycode)
        let key = Key(code: code, down: e.type == .keyDown, text: code == 0 ? String(decoding: units[0..<n], as: UTF16.self) : "", flags: e.flags)
        self.note("key \(pid)\(marked ? "" : " without our mark")")
        self.lock.withLock { self.down.append(key); self.last = nowNs() }
        if key.down, self.takes { self.write(code == 51 ? "" : code == 36 ? "\n" : key.text) }
      },
      asked: { _ in self.asked }, fresh: { _, _ in },
      keys: { _, _ in
        guard let at = self.keyboard else { return .element(self.focused && nowNs() >= self.focusedFrom ? el : page) }
        return at == view ? .page : at == address ? .element(address) : .nobody
      },
      words: { _ in self.searches += 1; guard let words = self.words else { throw noAnswer }; return words })
  }
  /// Over what is selected, as a field does.
  func write(_ text: String) {
    if keyboard == address { typedAbove += text; return }
    guard let r = selected else { shown += text; return }
    shown = (shown as NSString).replacingCharacters(in: NSRange(location: r.location, length: r.length), with: text)
    selected = CFRange(location: r.location + text.utf16.count, length: 0)
  }
}

// No call ever reaches them.
private let el = AXUIElementCreateApplication(4242), save = AXUIElementCreateApplication(4243), page = AXUIElementCreateApplication(4244), area = AXUIElementCreateApplication(4245),
            upright = AXUIElementCreateApplication(4246), flat = AXUIElementCreateApplication(4247),
            address = AXUIElementCreateApplication(4250), view = AXUIElementCreateApplication(4251), inner = AXUIElementCreateApplication(4252), tabs = AXUIElementCreateApplication(4253), window = AXUIElementCreateApplication(4254)
private func aim(web: Bool = true, role: String = kAXTextFieldRole, _ command: Command? = nil) -> Aim {
  Aim(pid: 4242, window: 7, role: role, web: web, el: el, command: command)
}
private func unanswered(_ r: Refused?) -> Bool { r?.code == .helper && r?.began == false && r?.message == "The program did not answer in time." }
private func soon(_ seconds: Double = 5) -> UInt64 { nowNs() + UInt64(seconds * 1e9) }
private func started() -> (FakeMac, BehindEngine) { let mac = FakeMac(); return (mac, BehindEngine(calls: mac.calls)) }
private func refusal(_ f: () throws -> Any) -> Refused? { do { _ = try f(); return nil } catch { return error as? Refused } }
/// From what the dashboard sends.
private func keyDeed(_ keys: String) throws -> Deed { try Deed(Act(["verb": "key", "snap": "s", "keys": keys] as Json)) }
private let selectAll = Deed.key(parseChord("cmd+a")!, times: 1)
private let six: [Deed] = [.press, .menu, .fill("a"), .type("a"), selectAll, .scroll(dx: 0, dy: 3)]
/// Web page or not. A scroll on a web page is refused before anything else; check 19 has that.
private func places(_ deed: Deed) -> [Bool] { if case .scroll = deed { return [false] }; return [true, false] }

private extension BehindEngine {
  /// For the checks where the brake lets everything go out.
  func send(_ deed: Deed, to aim: Aim, still: () throws -> Void, deadlineNs: UInt64) throws -> Bool { try send(deed, to: aim, still: still, may: {}, deadlineNs: deadlineNs) }
}

private var failed = false
private func check(_ name: String, _ parts: [(String, Bool)]) {
  let wrong = parts.filter { !$0.1 }.map(\.0)
  print(wrong.isEmpty ? "ok   \(name)" : "FAIL \(name): \(wrong.joined(separator: "; "))")
  if !wrong.isEmpty { failed = true }
}

private func stepCases() throws {
  var (mac, engine) = started(),parts: [(String, Bool)] = []
  for (deed, name) in [(Deed.press, kAXPressAction), (.menu, kAXShowMenuAction)] {
    (mac, engine) = started()
    let button = aim(role: kAXButtonRole)
    let done = try engine.send(deed, to: button, still: {}, deadlineNs: soon())
    parts.append(("\(name) once", done && mac.sent == [name]))
    for (i, answer) in [AXError.cannotComplete, .failure].enumerated() {
      mac.answers = [name: answer]
      parts.append(("\(name) answers \(answer.rawValue): sent all the same", try engine.send(deed, to: button, still: {}, deadlineNs: soon()) && engine.began && mac.sent.count == i + 2))
    }
    mac.offers = []
    let none = refusal { try engine.send(deed, to: button, still: {}, deadlineNs: soon()) }
    parts.append(("\(name) not offered", none?.code == .notFound && none?.began == false && mac.sent.count == 3))
    mac.silent = true
    parts.append(("\(name): no answer whether it is offered", unanswered(refusal { try engine.send(deed, to: button, still: {}, deadlineNs: soon()) }) && mac.sent.count == 3))
  }
  check("1 press and menu: once, or not offered", parts)

  parts = []
  for deed in six {
    for web in places(deed) {
      (mac, engine) = started()
      let r = refusal { try engine.send(deed, to: aim(web: web), still: { throw Refused(.changed, "") }, deadlineNs: soon()) }
      parts.append(("\(deed)", r?.code == .changed && r?.began == false && r?.typed ?? 0 == 0 && mac.sent.isEmpty))
      let late = refusal { try engine.send(deed, to: aim(web: web), still: { usleep(5_000) }, deadlineNs: soon(0.002)) }
      engine.cancel()
      let ended = refusal { try engine.send(deed, to: aim(web: web), still: {}, deadlineNs: soon()) }
      parts += [("\(deed) too late", late?.code == .helper && late?.began == false), ("\(deed) after cancel", ended?.code == .stopped && ended?.began == false), ("\(deed) nothing sent", mac.sent.isEmpty)]
    }
  }
  check("2 still throws, time up, cancelled before: nothing sent", parts)

  (mac, engine) = started()
  var asked: [Int] = []
  let web = try engine.send(.type("Ri\tBu"), to: aim(), still: { asked.append(mac.keys.count) }, deadlineNs: soon())
  parts = [("in order", mac.keys == both(0, "R") + both(0, "i") + both(48, "") + both(0, "B") + both(0, "u")), ("asked first and after the Tab, not \(asked)", asked == [0, 6]), ("sent", web),
    ("only marked keys to the program", mac.sent == Array(repeating: "key 4242", count: 10))]
  let mixed = "Rina ✓👩‍👩‍👧\n"
  (mac, engine) = started()
  _ = try engine.send(.type(mixed), to: aim(), still: {}, deadlineNs: soon())
  parts.append(("one letter each time", mac.keys == ["R", "i", "n", "a", " ", "✓", "👩‍👩‍👧"].flatMap { both(0, $0) } + both(36, "")))
  (mac, engine) = started()
  // Asked again right after the Enter. The family is five code points.
  let halted = refusal { try engine.send(.type(mixed + "x"), to: aim(), still: { if mac.keys.count == 16 { throw Refused(.changed, "") } }, deadlineNs: soon()) }
  parts.append(("stopped after the Enter: \(halted?.typed ?? -1) typed", halted?.code == .changed && mac.keys.count == 16 && halted?.typed == 12))
  // Calculator, for one, reads the first letter of a key and drops the rest.
  let noField = aim(web: false, role: kAXGroupRole), places = [("no field", noField), ("a text area", aim(web: false, role: kAXTextAreaRole)), ("a web field", aim()), ("a web page", aim(role: "AXWebArea"))]
  let singles: [(text: String, want: [String])] = [("10*9", ["1", "0", "*", "9"]), ("é👨‍👩‍👧a", ["é", "👨‍👩‍👧", "a"]), ("ab\n1\t2", ["a", "b", "key 36", "1", "key 48", "2"])]
  for (name, to) in places {
    for (text, want) in singles {
      (mac, engine) = started()
      mac.document = true
      let sent = try engine.send(.type(text), to: to, still: {}, deadlineNs: soon())
      let went: [String] = mac.keys.filter(\.down).map { $0.code == 0 ? $0.text : "key \($0.code)" }
      parts.append(("\(name): one letter each time, not \(went)", sent && went == want && mac.keys.count == 2 * want.count))
    }
  }
  let most = String((0..<3_000).map { Array("0123456789")[$0 % 10] }), some = String(most.prefix(120))
  (mac, engine) = started()
  let whole3 = try engine.send(.type(most), to: noField, still: {}, deadlineNs: soon(7))
  parts.append(("3,000 letters in time", whole3 && mac.letters == most && mac.keys.count == 6_000))
  (mac, engine) = started()
  let cut = engine
  TrialClock.after(0.2) { cut.cancel() }
  let ended = refusal { try engine.send(.type(some), to: noField, still: {}, deadlineNs: soon()) }, letters = mac.letters
  check("3 text goes out one letter each time", parts + [("stopped after \(letters.count), \(ended?.typed ?? -1) typed", ended?.code == .stopped && ended?.typed == letters.count && (2..<120).contains(letters.count) && some.hasPrefix(letters) && mac.keys.count == 2 * letters.count)])

  (mac, engine) = started()
  let shows = try engine.send(.type("Rina"), to: aim(web: false), still: {}, deadlineNs: soon())
  parts = [("sent", shows), ("one write", mac.sent == ["AXSelectedText=Rina"])]
  for (i, answer) in [AXError.cannotComplete, .failure, .invalidUIElement].enumerated() {
    mac.answers = [kAXSelectedTextAttribute: answer]
    parts.append(("answers \(answer.rawValue): no keys instead", try engine.send(.type("a"), to: aim(web: false), still: {}, deadlineNs: soon()) == (answer != .invalidUIElement) && mac.sent.count == i + 2 && mac.keys.isEmpty))
  }
  for (name, to, change) in [("document window", aim(web: false), { $0.document = true }), ("not settable", aim(web: false), { $0.canSet = [] }), ("no answer", aim(web: false), { $0.silent = true })] as [(String, Aim, (FakeMac) -> Void)] {
    (mac, engine) = started()
    change(mac)
    parts.append(("\(name): keys", try engine.send(.type("Rina"), to: to, still: {}, deadlineNs: soon()) && mac.letters == "Rina" && mac.sent == Array(repeating: "key 4242", count: 8)))
  }
  (mac, engine) = started()
  _ = try engine.send(.type("a\n"), to: aim(web: false), still: {}, deadlineNs: soon())
  check("4 a native field gets one write", parts + [("Enter is a key there too", mac.keys == both(0, "a") + both(36, ""))])

  parts = []
  let long = String((0..<2_000).map { Array("abcdefghij")[$0 % 10] })
  for i in 0..<20 {
    (mac, engine) = started()
    let typing = engine
    var returned: UInt64 = 0
    TrialClock.after(0.05 + Double(i) * 0.0007) { typing.cancel(); returned = nowNs() }
    let r = refusal { try engine.send(.type(long), to: aim(), still: {}, deadlineNs: soon()) }, over = nowNs()
    parts.append(("a wait ends at once", r?.code == .stopped && returned > 0 && over < returned + 100_000))
  }
  // The rest is about two threads, so here time is real: in the middle of a wait, and from inside a key going out, which holds the lock.
  TrialClock.stop()
  for i in 0..<20 {
    (mac, engine) = started()
    let typing = engine, program = mac, done = DispatchSemaphore(value: 0)
    var returned: UInt64 = 0, count = 0
    DispatchQueue.global(qos: .userInteractive).async {
      while program.lastKeyNs == 0 { usleep(200) }
      usleep(UInt32(i) * 700)
      typing.cancel(); returned = nowNs(); count = program.keys.count; done.signal()
    }
    let r = refusal { try engine.send(.type(long), to: aim(), still: {}, deadlineNs: soon()) }
    done.wait()
    usleep(5_000)
    parts += [("refused", r?.code == .stopped && r?.began == true), ("no key later", mac.lastKeyNs <= returned && mac.keys.count == count), ("typed", r?.typed == mac.letters.count && long.hasPrefix(mac.letters)),
      ("in the middle", !mac.letters.isEmpty && mac.letters.count < 2_000), ("no key left down", mac.keys.count % 2 == 0)]
  }
  check("5 cancel while it types: not one more key", parts)

  (mac, engine) = started()
  let pressing = engine, hangs = DispatchSemaphore(value: 0), cancelled = DispatchSemaphore(value: 0)
  var free = false
  mac.during = { hangs.signal(); free = cancelled.wait(timeout: .now() + 5) == .success }
  mac.answers = [kAXPressAction: .cannotComplete]
  DispatchQueue.global(qos: .userInteractive).async { hangs.wait(); pressing.cancel(); cancelled.signal() }
  let hung = try engine.send(.press, to: aim(role: kAXButtonRole), still: {}, deadlineNs: soon())
  check("6 cancel while a press hangs", [("does not wait for it", free), ("sent", hung), ("one press", mac.sent == [kAXPressAction])])
  TrialClock.start()

  (mac, engine) = started()
  let native = aim(web: false), web7 = aim()
  let full = try engine.send(.fill("a\nb"), to: web7, still: {}, deadlineNs: soon()), empty = try engine.send(.fill(""), to: web7, still: {}, deadlineNs: soon())
  parts = [("web: caret, then value", full && empty && mac.sent == ["AXSelectedTextRange={0,0}", "AXValue=a\nb", "AXSelectedTextRange={0,0}", "AXValue="])]
  for (answer, code) in [(AXError.cannotComplete, Reason.helper), (.failure, .helper)] {
    (mac, engine) = started()
    mac.answers = [kAXFocusedAttribute: answer]
    let r = refusal { try engine.send(.fill("a"), to: native, still: {}, deadlineNs: soon()) }
    parts.append(("no focus, no value", r?.code == code && r?.began == true && mac.sent == ["AXFocused=true"]))
  }
  mac.canSet = []
  let fixed = refusal { try engine.send(.fill("a"), to: native, still: {}, deadlineNs: soon()) }
  parts.append(("not settable", fixed?.code == .notFound && fixed?.began == false && fixed?.message == "This field cannot be filled from behind. Click it and type." && mac.sent.count == 1))
  mac.silent = true
  parts.append(("no answer whether it is settable", unanswered(refusal { try engine.send(.fill("a"), to: native, still: {}, deadlineNs: soon()) }) && mac.sent.count == 1))
  (mac, engine) = started()
  asked = []
  let secret = refusal { try engine.send(.fill("a"), to: native, still: { asked.append(mac.sent.count); if asked.count == 2 { throw Refused(.secure, "") } }, deadlineNs: soon()) }
  parts.append(("a password field once it has the focus", secret?.code == .secure && secret?.began == true && asked == [0, 1] && mac.sent == ["AXFocused=true"]))
  check("7 fill: no focus or no answer, no text", parts + [("no key", mac.keys.isEmpty)])

  (mac, engine) = started()
  let nothing = refusal { try engine.send(.type(""), to: aim(), still: {}, deadlineNs: soon()) }
  parts = [("empty", nothing?.code == .badInput && nothing?.began == false && mac.sent.isEmpty)]
  let odd = String(repeating: "ae\u{301}👩‍👩‍👧", count: 30)
  _ = try engine.send(.type(odd), to: aim(), still: {}, deadlineNs: soon())
  let whole8 = mac.keys.filter { $0.down }.map(\.text)
  parts += [("the same text", Array(whole8.joined().unicodeScalars) == Array(odd.unicodeScalars)), ("no letter cut", whole8.allSatisfy { $0.allSatisfy { ["a", "e\u{301}", "👩‍👩‍👧"].contains($0) } })]
  (mac, engine) = started()
  let slow = refusal { try engine.send(.type(String(repeating: "e\u{301}", count: 1_000)), to: aim(), still: {}, deadlineNs: soon(0.1)) }
  parts.append(("time up in the middle", slow?.code == .helper && slow?.began == true && slow?.typed == mac.letters.unicodeScalars.count && (1..<2_000).contains(slow?.typed ?? 0)))
  (mac, engine) = started()
  asked = []
  let lost = refusal { try engine.send(.type(long), to: aim(), still: { asked.append(mac.letters.count); if asked.count == 3 { throw Refused(.changed, "") } }, deadlineNs: soon()) }
  parts.append(("still throws in the middle", lost?.code == .changed && lost?.began == true && lost?.typed == mac.letters.count && asked.first == 0 && asked.last == mac.letters.count && mac.letters.count > 0))
  (mac, engine) = started()
  let start = nowNs()
  var looks: [UInt64] = []
  _ = try engine.send(.type(long), to: aim(), still: { looks.append(nowNs()) }, deadlineNs: soon(8))
  let gaps = zip(looks.dropFirst(), looks).map { $0 - $1 }.sorted()
  parts += [("2,000 letters in time", mac.letters == long && mac.keys.count == 4_000 && nowNs() - start < 8_000_000_000), ("asked every 40 ms", gaps.count > 20 && gaps[0] >= 39_000_000 && gaps[gaps.count / 2] < 55_000_000)]
  check("8 odd texts, and an end in the middle", parts)

  parts = []
  for (name, act) in [("cmd+s", "cmd+s"), ("down", "down"), ("shift+up", "shift+up"), ("esc", "esc"), ("delete", "delete"), ("backspace", "backspace"), ("cmd++", "cmd++"), ("cmd+alt+ctrl+f5", "cmd+alt+ctrl+f5")] {
    (mac, engine) = started()
    let want = parseChord(act), sent = try engine.send(keyDeed(act), to: aim(), still: {}, deadlineNs: soon())
    parts.append((name, want != nil && sent && mac.keys.map(\.down) == [true, false] && mac.keys.allSatisfy { $0.code == want.map { Int64($0.code) } } && mac.keys.map(\.flags) == [want?.flags, want?.flags.subtracting(.maskCommand)]))
    if act == "cmd+s" { parts.append(("exactly Command, and none on the way up", mac.keys.map(\.flags) == [.maskCommand, []])) }
  }
  let unknown = refusal { try keyDeed("nokey") }
  check("9 keys", parts + [("unknown", unknown?.code == .badInput)])
}

/// Of all answers only "there is no such element" (-25202) tells that the step never went out.
private func answerCases() throws {
  let save7 = Command(el: save, title: "Save", enabled: true, ofMacOS: false)
  var parts: [(String, Bool)] = []
  // `more`: what had to go out before it.
  for (name, deed, web, more) in [("press", Deed.press, false, 0), ("menu", .menu, false, 0), ("menu command", .key(parseChord("cmd+s")!, times: 1), false, 0), ("fill", .fill("a"), true, 1), ("scroll", .scroll(dx: 0, dy: 300), false, 0)] {
    for answer in [AXError.success, .failure, .attributeUnsupported, .cannotComplete, .invalidUIElement] {
      let (mac, engine) = started(), gone = answer == .invalidUIElement
      mac.answers = [kAXPressAction: answer, kAXShowMenuAction: answer, kAXValueAttribute: answer]
      let left = try engine.send(deed, to: aim(web: web, role: more == 1 ? kAXTextFieldRole : kAXButtonRole, save7), still: {}, deadlineNs: soon())
      parts.append(("\(name) answers \(answer.rawValue)", left == !gone && engine.began == (!gone || more > 0) && mac.sent.count == more + 1))
    }
  }
  check("47 every answer but one means that it was sent, once", parts)

  let (mac, engine) = started()
  mac.shown = "abcde"; mac.takes = false; mac.canSet.insert(kAXSelectedTextRangeAttribute)
  check("48 cmd+a waits for no selection", [("sent", try engine.send(selectAll, to: aim(), still: {}, deadlineNs: soon()) && mac.sent == ["AXSelectedTextRange={0,5}"])])
}

/// The bars of the area around the element are set. No mouse event ever goes out: FakeMac would note it.
private func scrollCases() {
  /// `asked`: how much had gone out each time `still` was asked.
  func scroll(_ dx: Double, _ dy: Double, web: Bool = false, still: (BehindEngine, Int) throws -> Void = { _, _ in }, _ change: (FakeMac) -> Void = { _ in }) -> (sent: [String], done: Bool?, r: Refused?, asked: [Int], took: UInt64) {
    let (mac, engine) = started(), from = nowNs()
    var done: Bool?, asked: [Int] = []
    change(mac)
    let r = refusal { done = try engine.send(.scroll(dx: dx, dy: dy), to: aim(web: web), still: { asked.append(mac.sent.count); try still(engine, asked.count) }, deadlineNs: soon()); return 0 }
    return (mac.sent, done, r, asked, nowNs() - from)
  }
  func at(_ value: Any) -> (FakeMac) -> Void { { $0.around[upright]?[kAXValueAttribute] = value } }
  func none(_ x: (sent: [String], done: Bool?, r: Refused?, asked: [Int], took: UInt64), _ message: String, _ code: Reason = .notFound) -> Bool {
    x.done == nil && x.sent.isEmpty && x.r?.code == code && x.r?.message == message && x.r?.began == false
  }
  let cannot = "This can't be scrolled from behind. Leave out --behind.", onPage = "A web page can't be scrolled from behind. Use `claude-manager browser` for the page, or leave out --behind in this window.", late = "The program did not answer in time."

  let down = scroll(0, 300), up = scroll(0, -300, at(0.5)), both = scroll(-100, 300), silent = scroll(0, 300) { $0.answers = [kAXValueAttribute: .cannotComplete] }
  let noBar: (FakeMac) -> Void = { $0.around[area]?[kAXVerticalScrollBarAttribute] = nil }
  check("19 a scroll sets the bar by the points asked for", [
    ("never on a web page: with bars, both ways", none(scroll(-100, 300, web: true), onPage)), ("without a bar", none(scroll(0, 300, web: true, noBar), onPage)),
    ("a Chrome-like program, with bars", none(scroll(-100, 300, web: true) { $0.asked = nowNs() }, onPage)), ("and without", none(scroll(0, 300, web: true) { noBar($0); $0.asked = nowNs() }, onPage)),
    ("nothing is read there", none(scroll(0, 300, web: true) { $0.around[page]?[kAXParentAttribute] = "" }, onPage)),("down", down.done == true && down.sent == ["upright=0.2"] && down.asked == [0]), ("up", up.done == true && up.sent == ["upright=0.3"]), ("far down", scroll(0, 100_000).sent == ["upright=1.0"]), ("far up", scroll(0, -100_000, at(0.5)).sent == ["upright=0.0"]),
    ("both ways, asked before each", both.done == true && both.sent == ["upright=0.2", "flat=0.4"] && both.asked == [0, 1]), ("no answer in time", silent.done == true),
    ("no contents named: the largest child, not a bar", scroll(0, 300) { $0.around[area]?[kAXContentsAttribute] = nil; $0.around[area]?[kAXChildrenAttribute] = [upright, el, page] as CFArray }.sent == ["upright=0.2"]),
    ("an area without this bar is passed over", scroll(0, 300) { $0.around[page]?[kAXRoleAttribute] = kAXScrollAreaRole }.sent == ["upright=0.2"]), ("the element is the area itself", scroll(0, 300) { $0.around[el] = $0.around[area]; $0.sizes[el] = $0.sizes[area] }.sent == ["upright=0.2"])])

  let farther = AXUIElementCreateApplication(4248)
  check("20 nothing is set where nothing can move", [
    ("at the end", none(scroll(0, 300, at(1.0)), "This is already scrolled all the way down.")), ("at the top", none(scroll(0, -300), "This is already scrolled all the way up.")),
    ("at the left", none(scroll(-5, 0) { $0.around[flat]?[kAXValueAttribute] = 0.0 }, "This is already scrolled all the way left.")), ("one of both at its end", none(scroll(5, -300), "This is already scrolled all the way up.")),
    ("all in view", none(scroll(0, 300) { $0.sizes[page] = CGSize(width: 400, height: 500) }, "There is nothing to scroll there: all of it is in view.")),
    ("no bar", none(scroll(0, 300) { $0.around[area]?[kAXVerticalScrollBarAttribute] = nil }, cannot)), ("a bar for the other way only", none(scroll(5, 300) { $0.around[area]?[kAXHorizontalScrollBarAttribute] = nil }, cannot)),
    ("not settable", none(scroll(0, 300) { $0.fixed = [upright] }, cannot)), ("no area", none(scroll(0, 300) { $0.around[page]?[kAXParentAttribute] = nil }, cannot)), ("an endless way up", none(scroll(0, 300) { $0.around[page]?[kAXParentAttribute] = el }, cannot)),
    ("a bar of another kind, and none farther out instead", none(scroll(0, 300) { $0.around[upright]?[kAXValueAttribute] = 40.0; $0.around[area]?[kAXParentAttribute] = farther; $0.around[farther] = [kAXRoleAttribute: kAXScrollAreaRole, kAXVerticalScrollBarAttribute: flat, kAXContentsAttribute: [page] as CFArray]; $0.sizes[farther] = $0.sizes[area] }, cannot)),
    ("what lies around it came too late", none(scroll(0, 300) { $0.around[page]?[kAXParentAttribute] = "" }, late, .helper)),
    ("no size", none(scroll(0, 300) { $0.sizes[area] = nil }, cannot)), ("the bar came too late", none(scroll(0, 300) { $0.around[area]?[kAXVerticalScrollBarAttribute] = "" }, late, .helper)), ("whether it is settable came too late", none(scroll(0, 300) { $0.silent = true }, late, .helper)),
    ("nowhere", none(scroll(0, 0), "There is nothing to scroll.", .badInput)), ("cancelled after the search", none(scroll(0, 300, still: { e, _ in e.cancel() }), "The engine was stopped.", .stopped))])

  let stuck = scroll(0, 300) { $0.barTakes = false }, broken = scroll(0, 300) { $0.answers = [kAXValueAttribute: .failure] }, gone = scroll(5, 300) { $0.answers = [kAXValueAttribute: .invalidUIElement] }
  let between = scroll(5, 300, still: { e, n in if n == 2 { e.cancel() } }), changed = scroll(5, 300, still: { _, n in if n == 2 { throw Refused(.changed, "") } })
  check("21 the engine waits for no bar, and stops at one that is gone", [
    ("the bar stays", stuck.done == true && stuck.sent == ["upright=0.2"] && stuck.took < 100_000_000), ("an error", broken.done == true && broken.sent.count == 1), ("the bar is gone", gone.done == false && gone.sent == ["upright=0.2"]),
    ("cancelled between the two", between.r?.code == .stopped && between.r?.began == true && between.sent == ["upright=0.2"]), ("changed between the two", changed.r?.code == .changed && changed.r?.began == true && changed.sent.count == 1)])
}

private func both(_ code: Int64, _ text: String) -> [FakeMac.Key] { [true, false].map { .init(code: code, down: $0, text: text, flags: []) } }

/// Programs behind get the keys of a shortcut, but their menus do not: the item that was judged is pressed instead.
private func menuCases() {
  func command(on: Bool = true, ofMacOS: Bool = false) -> Command { Command(el: save, title: "Save", enabled: on, ofMacOS: ofMacOS) }
  /// `asked`: how much had gone out each time `still` was asked.
  func press(_ keys: String, _ command: Command?, web: Bool = false, answer: AXError = .success, still: () throws -> Void = {}) -> (sent: [String], done: Bool?, r: Refused?, asked: [Int]) {
    let (mac, engine) = started()
    var done: Bool?, asked: [Int] = []
    mac.answers = [kAXPressAction: answer]
    let r = refusal { done = try engine.send(keyDeed(keys), to: aim(web: web, command), still: { asked.append(mac.sent.count); try still() }, deadlineNs: soon()); return 0 }
    return (mac.sent, done, r, asked)
  }
  let once = press("cmd+s", command()), lost = press("cmd+s", command(), still: { throw Refused(.changed, "") })
  check("10 the judged menu item is pressed, once", [("asked, then pressed", once.done == true && once.sent == ["AXPress Save"] && once.asked == [0]), ("changed meanwhile: nothing", lost.r?.code == .changed && lost.r?.began == false && lost.sent.isEmpty)])

  let off = press("cmd+s", command(on: false))
  check("11 not to be pressed: nothing goes out", [("switched off", off.r?.code == .disabled && off.r?.message == "This menu command is switched off now. Try it in front, without --behind." && off.r?.began == false && off.sent.isEmpty)] + [true, false].map { on in
    let x = press("cmd+shift+q", command(on: on, ofMacOS: true))
    return ("of macOS, on: \(on)", x.r?.code == .badInput && x.r?.message == "This command belongs to macOS, not to the program. Leave out --behind." && x.r?.began == false && x.sent.isEmpty)
  })

  let hung = press("cmd+s", command(), answer: .cannotComplete), failed = press("cmd+s", command(), answer: .failure)
  check("12 whatever a press answers: no keys instead", [("took too long", hung.done == true && hung.sent == ["AXPress Save"]), ("an error", failed.done == true && failed.sent == ["AXPress Save"])])

  check("13 what goes out as keys", [("cmd+s", nil, false), ("cmd+s", command(), true), ("cmd+s", command(on: false), true), ("cmd+enter", command(), false), ("cmd+fn+s", command(), false), ("ctrl+s", command(), false), ("alt+s", command(), false)].map { keys, command, web in
    let x = press(keys, command, web: web)
    return ("\(keys), web: \(web)", x.done == true && x.sent == ["key 4242", "key 4242"] && x.asked == [0])
  })
}

/// The keyboard goes into a field of a web page by its caret alone, since AXFocused would bring the browser to the front.
private func fieldCases() throws {
  let range = "AXSelectedTextRange", cannot = "This field cannot be used from behind. Leave out --behind."
  var (mac, engine) = started(), asked: [Int] = []
  let filled = try engine.send(.fill("x"), to: aim(), still: { asked.append(mac.sent.count) }, deadlineNs: soon())
  check("14 fill in a web page: caret, asked, value", [("in order", filled && mac.sent == ["\(range)={0,0}", "AXValue=x"] && asked == [0, 1])])

  var parts: [(String, Bool)] = []
  for (web, first) in [(true, "\(range)={0,0}"), (false, "AXFocused=true")] {
    (mac, engine) = started()
    mac.focused = false
    let r = refusal { try engine.send(.fill("x"), to: aim(web: web), still: {}, deadlineNs: soon()) }
    parts.append(("web: \(web)", r?.code == .notFound && r?.message == cannot && r?.began == true && mac.sent == [first]))
  }
  check("15 the field does not get the keyboard: nothing written", parts)

  parts = []
  for (name, web, role, want) in [("web field", true, kAXTextFieldRole, ["\(range)={3,0}"]), ("web area", true, kAXTextAreaRole, ["\(range)={3,0}"]),
                                  ("native field", false, kAXTextFieldRole, ["AXFocused=true", "\(range)={3,0}"]), ("web button", true, kAXButtonRole, [kAXPressAction])] {
    (mac, engine) = started()
    mac.shown = "é😀"
    mac.canSet.insert(range)
    let done = try engine.send(.press, to: aim(web: web, role: role), still: {}, deadlineNs: soon())
    parts.append((name, done && mac.sent == want))
  }
  check("16 a click on a field puts the caret at its end, on a button presses", parts)

  parts = []
  let off = Command(el: save, title: "Select All", enabled: false, ofMacOS: false)
  for (name, keys, settable, want) in [("cmd+a", "cmd+a", true, ["\(range)={0,5}"]), ("cmd+shift+a", "cmd+shift+a", true, ["key 4242", "key 4242"]), ("no range to set", "cmd+a", false, ["key 4242", "key 4242"])] {
    (mac, engine) = started()
    mac.shown = "abcde"
    if settable { mac.canSet.insert(range) }
    _ = try engine.send(keyDeed(keys), to: aim(), still: {}, deadlineNs: soon())
    parts.append((name, mac.sent == want))
  }
  (mac, engine) = started()
  mac.shown = "abcde"
  mac.canSet.insert(range)
  let all = try engine.send(selectAll, to: aim(web: false, off), still: {}, deadlineNs: soon())
  check("17 cmd+a in a field selects, whatever the menu says", parts + [("native, menu item off", all && mac.sent == ["\(range)={0,5}"])])

  (mac, engine) = started()
  asked = []
  let cut = refusal { try engine.send(.fill("x"), to: aim(), still: { asked.append(mac.sent.count); if asked.count == 2 { engine.cancel() } },deadlineNs: soon()) }
  check("18 cancel between the caret and the value", [("nothing written", cut?.code == .stopped && cut?.began == true && mac.sent == ["\(range)={0,0}"])])
}

/// In a program's own field the old text is selected and typed over. It holds "abc" before.
private func nativeFillCases() {
  let focus = "AXFocused=true", all = "AXSelectedTextRange={0,3}", unselected = "The old text cannot be selected from behind, so nothing was typed. Leave out --behind."
  /// `asked`: how much had gone out each time `still` was asked.
  func fill(_ text: String, still: (BehindEngine, Int) throws -> Void = { _, _ in }, _ change: (FakeMac) -> Void = { _ in }) -> (mac: FakeMac, done: Bool?, r: Refused?, asked: [Int]) {
    let (mac, engine) = started()
    var done: Bool?, asked: [Int] = []
    mac.shown = "abc"
    mac.canSet.insert(kAXSelectedTextRangeAttribute)
    change(mac)
    let r = refusal { done = try engine.send(.fill(text), to: aim(web: false), still: { asked.append(mac.sent.count); try still(engine, asked.count) }, deadlineNs: soon()); return 0 }
    return (mac, done, r, asked)
  }
  func kept(_ x: (mac: FakeMac, done: Bool?, r: Refused?, asked: [Int]), _ sent: [String], _ code: Reason, _ message: String) -> Bool {
    x.done == nil && x.mac.shown == "abc" && x.mac.sent == sent && x.r?.code == code && x.r?.message == message && x.r?.began == true && x.r?.typed == 0
  }
  let own = fill("tiga"), empty = fill(""), keys = fill("tiga") { $0.document = true }, unread = fill("tiga") { $0.readable = false; $0.around[el]?[kAXNumberOfCharactersAttribute] = 3 }
  check("22 a program's own field holds exactly the new text", [
    ("written over", own.done == true && own.mac.shown == "tiga" && own.mac.sent == [focus, all, "AXSelectedText=tiga"] && own.asked == [0, 1, 2]),
    ("emptied by the key", empty.done == true && empty.mac.shown == "" && empty.mac.sent == [focus, all, "key 4242", "key 4242"] && empty.mac.keys == both(51, "") && empty.asked == [0, 1, 2]),
    ("typed over in a document", keys.done == true && keys.mac.shown == "tiga" && keys.mac.sent.prefix(2) == [focus, all] && keys.mac.letters == "tiga" && keys.mac.keys.count == 8), ("empty before", fill("tiga") { $0.shown = "" }.mac.shown == "tiga"),
    ("its text cannot be read", unread.done == true && unread.mac.shown == "tiga" && unread.mac.sent == [focus, all, "AXSelectedText=tiga"])])

  let secret: (Int) -> (BehindEngine, Int) throws -> Void = { n in { _, i in if i == n { throw Refused(.secure, "secret") } } }
  check("23 nothing is typed into the old text", [
    ("no range to set", kept(fill("tiga") { $0.canSet.remove(kAXSelectedTextRangeAttribute) }, [focus], .notFound, unselected)), ("the selection does not come", kept(fill("tiga") { $0.takes = false }, [focus, all], .notFound, unselected)),
    ("no length", kept(fill("tiga") { $0.readable = false }, [focus], .notFound, unselected)), ("refused by the program", kept(fill("tiga") { $0.answers = [kAXSelectedTextRangeAttribute: .failure] }, [focus, all], .helper, "The program did not do the step (error -25200).")),
    ("a password field after the focus", kept(fill("tiga", still: secret(2)), [focus], .secure, "secret")), ("after the selection", kept(fill("tiga", still: secret(3)), [focus, all], .secure, "secret")), ("the same when it is to be emptied", kept(fill("", still: secret(3)), [focus, all], .secure, "secret")),
    ("cancelled after the selection", kept(fill("tiga", still: { e, n in if n == 3 { e.cancel() } }), [focus, all], .stopped, "The engine was stopped."))])
}

private func brakeCases() throws {
  let paused = Refused(.paused, "")
  var parts: [(String, Bool)] = []
  for deed in six + [.fill(""), .type("ab\nc"), .scroll(dx: 3, dy: 3)] {
    for web in places(deed) {
      func go(_ may: @escaping (FakeMac) throws -> Void) -> (mac: FakeMac, r: Refused?) {
        let (mac, engine) = started()
        mac.shown = "abc"
        mac.canSet.insert(kAXSelectedTextRangeAttribute)
        return (mac, refusal { try engine.send(deed, to: aim(web: web), still: {}, may: { try may(mac) }, deadlineNs: soon()) })
      }
      var asked: [Int] = []
      let whole = go { asked.append($0.sent.count) }.mac.sent
      // A key goes down and up as one thing.
      parts.append(("\(deed) \(web): asked before each thing, not \(asked) of \(whole)", !asked.isEmpty && asked.first == 0 && zip(asked, asked.dropFirst() + [whole.count]).allSatisfy { a, b in b - a == (whole[a].hasPrefix("key") ? 2 : 1) }))
      for (i, out) in asked.enumerated() {
        var n = 0
        let end = go { _ in n += 1; if n > i { throw paused } }
        // A press on a field is out with the focus: a caret that may not follow takes nothing back.
        let pressed = { if case .press = deed { return !web && i == 1 } else { return false } }()
        parts.append(("\(deed) \(web): refused at \(i)", (pressed ? end.r == nil : end.r?.code == .paused && end.r?.began == (i > 0)) && end.mac.sent == Array(whole.prefix(out))))
      }
    }
  }
  let (mac, engine) = started()
  var n = 0
  let some = refusal { try engine.send(.type("Rina"), to: aim(), still: {}, may: { n += 1; if n == 3 { throw paused } }, deadlineNs: soon()) }
  parts.append(("says how much went out", some?.typed == 2 && mac.letters == "Ri"))
  check("24 the brake is asked right before every single thing", parts)

  let (quiet, halted) = started(), done = DispatchSemaphore(value: 0)
  var free = false
  let r = refusal { try halted.send(.press, to: aim(role: kAXButtonRole), still: {}, may: {
    DispatchQueue.global(qos: .userInteractive).async { halted.cancel(); done.signal() }
    free = done.wait(timeout: .now() + 5) == .success
  }, deadlineNs: soon()) }
  check("25 a cancel does not wait for the brake's answer, and counts", [("free", free), ("nothing sent", r?.code == .stopped && r?.began == false && quiet.sent.isEmpty)])
}

/// A Chrome-like program says only some time after it was asked what can be pressed, and a page a moment later where the keyboard is.
private func waitCases() throws {
  let ms: UInt64 = 1_000_000, button = aim(role: kAXButtonRole)
  /// `asked`: so long ago; nil: no Chrome-like program. `offers`: in so long; nil: never.
  func press(_ deed: Deed = .press, asked: UInt64?, offers: UInt64?, to aim: Aim = button, still: () throws -> Void = {}, end: ((BehindEngine) -> Void)? = nil) -> (sent: [String], done: Bool?, r: Refused?, took: UInt64, looks: [UInt64]) {
    let (mac, engine) = started(), from = nowNs()
    var done: Bool?, looks: [UInt64] = []
    mac.asked = asked.map { from - $0 }
    mac.offersFrom = offers.map { from + $0 } ?? .max
    if let end { TrialClock.after(0.2) { end(engine) } }
    let r = refusal { done = try engine.send(deed, to: aim, still: { looks.append(nowNs() - from); try still() }, deadlineNs: soon()); return 0 }
    return (mac.sent, done, r, nowNs() - from, looks)
  }
  func missing(_ x: (sent: [String], done: Bool?, r: Refused?, took: UInt64, looks: [UInt64]), _ message: String = "The element cannot be pressed.") -> Bool { x.sent.isEmpty && x.r?.code == .notFound && x.r?.message == message && x.r?.began == false }
  let later = press(asked: 0, offers: 2_000 * ms), menu = press(.menu, asked: 0, offers: 200 * ms), never = press(asked: 0, offers: nil), rest = press(.menu, asked: 2_300 * ms, offers: nil), long = press(asked: 9_000 * ms, offers: 100 * ms)
  check("26 a press waits until the page offers it", [
    ("once, after it was offered", later.done == true && later.sent == [kAXPressAction] && later.looks.count == 1 && later.looks[0] >= 2_000 * ms && later.took < 2_400 * ms), ("the menu too", menu.done == true && menu.sent == [kAXShowMenuAction]),
    ("offered already: no wait", press(asked: 0, offers: 0).took < 20 * ms)])
  check("27 never offered: refused, and nobody waits longer than the page needs", [
    ("2.6 s after it was asked", missing(never) && (2_550 * ms..<2_800 * ms).contains(never.took)), ("counted from then", missing(rest, "The element has no menu.") && rest.took < 450 * ms), ("asked long ago", missing(long) && long.took < 20 * ms)])
  let safari = press(asked: nil, offers: 100 * ms), native = press(asked: 0, offers: 100 * ms, to: aim(web: false, role: kAXButtonRole))
  check("28 other programs never wait", [("another browser", missing(safari) && safari.took < 20 * ms), ("not on a page", missing(native) && native.took < 20 * ms)])
  let stopped = press(asked: 0, offers: 250 * ms, end: { $0.cancel() }), changed = press(asked: 0, offers: 200 * ms, still: { throw Refused(.changed, "") })
  check("29 an end or a change while it waits: nothing is pressed", [("Stop", stopped.sent.isEmpty && stopped.r?.code == .stopped && stopped.r?.began == false && stopped.took < 230 * ms), ("changed", changed.sent.isEmpty && changed.r?.code == .changed && changed.r?.began == false)])

  let (mute, waiting) = started()
  mute.asked = nowNs(); mute.offersFrom = .max; mute.silentFrom = nowNs() + 120 * ms
  check("49 no answer while it waits is not \"cannot be pressed\"", [("the sentence", unanswered(refusal { try waiting.send(.press, to: button, still: {}, deadlineNs: soon()) }) && mute.sent.isEmpty && nowNs() >= mute.silentFrom)])

  var parts: [(String, Bool)] = []
  for web in [true, false] {
    let (mac, engine) = started()
    mac.canSet.insert(kAXSelectedTextRangeAttribute)
    mac.focusedFrom = nowNs() + 60 * ms
    parts.append(("web: \(web)", try engine.send(.fill("x"), to: aim(web: web), still: {}, deadlineNs: soon()) && nowNs() >= mac.focusedFrom))
  }
  check("30 a field may tell a moment later that it has the keyboard, and is filled then", parts)
}

/// Who gets the keys while a WebKit browser is behind. Around the page as in Safari: a scroll area, a group that takes no keyboard, the browser's view, its tabs, the window.
private func keyboardCases() throws {
  let caret = "AXSelectedTextRange={0,0}", asksView = "view AXFocused=true", two = ["key 4242", "key 4242"], cannot = "This field cannot be used from behind. Leave out --behind."
  /// `asked`: how much had gone out each time `still` was asked.
  func run(_ deeds: [Deed], keyboard: AXUIElement, to aim: Aim = aim(), _ change: (FakeMac) -> Void = { _ in }) -> (mac: FakeMac, done: [Bool], r: Refused?, asked: [Int]) {
    let (mac, engine) = started()
    mac.around[area]?[kAXParentAttribute] = inner
    mac.around.merge([inner: [kAXRoleAttribute: kAXGroupRole, kAXParentAttribute: view], view: [kAXRoleAttribute: kAXGroupRole, kAXParentAttribute: tabs], tabs: [kAXRoleAttribute: kAXTabGroupRole, kAXParentAttribute: window],
                      window: [kAXRoleAttribute: kAXWindowRole], address: [kAXRoleAttribute: kAXTextFieldRole, kAXParentAttribute: window]]) { $1 }
    mac.fixed = [inner, tabs]; mac.focused = false; mac.keyboard = keyboard
    change(mac)
    var done: [Bool] = [], asked: [Int] = []
    let r = refusal { for d in deeds { done.append(try engine.send(d, to: aim, still: { asked.append(mac.sent.count) }, deadlineNs: soon())) }; return 0 }
    return (mac, done, r, asked)
  }
  func refused(_ x: (mac: FakeMac, done: [Bool], r: Refused?, asked: [Int]), _ sent: [String]) -> Bool {
    x.done.isEmpty && x.r?.code == .notFound && x.r?.message == cannot && x.r?.began == !sent.isEmpty && x.mac.sent == sent && x.mac.keys.isEmpty && x.mac.shown + x.mac.typedAbove == ""
  }

  let paged = run([.press, .type("z")], keyboard: view)
  check("40 the page has the keyboard: the caret alone, then the letters", [("in order, not \(paged.mac.sent)", paged.mac.sent == [caret] + two), ("done and typed", paged.done == [true, true] && paged.mac.shown == "z" && paged.mac.typedAbove == "")])

  let taken = run([.press, .type("z")], keyboard: address), filled = run([.fill("x")], keyboard: address)
  check("41 the address bar has it: the browser's view first, then the caret", [("in order, not \(taken.mac.sent)", taken.mac.sent == [asksView, caret] + two), ("asked before each", taken.asked == [0, 1, 2]),
    ("typed into the field only", taken.done == [true, true] && taken.mac.shown == "z" && taken.mac.typedAbove == ""), ("fill", filled.done == [true] && filled.mac.sent == [asksView, caret, "AXValue=x"]), ("nobody known: the same", run([.press], keyboard: area).mac.sent == [asksView, caret])])

  let past = run([.press], keyboard: address) { $0.viewTakes = false }
  check("42 the page does not get the keyboard: a fill is refused, and a press left to the judge", [("press", past.done == [true] && past.mac.sent == [asksView, caret]),
    ("fill", refused(run([.fill("x"), .type("z")], keyboard: address) { $0.viewTakes = false }, [asksView]))] + [Deed.press, .fill("x")].flatMap { deed in [
    ("\(deed): no view", refused(run([deed, .type("z")], keyboard: address) { $0.fixed.insert(view) }, [])),
    ("\(deed): only the page itself could take it", refused(run([deed], keyboard: address) { $0.around[area]?[kAXParentAttribute] = window }, [])),
    ("\(deed): what lies around it did not answer", { let x = run([deed], keyboard: address) { $0.around[area]?[kAXParentAttribute] = "" }; return unanswered(x.r) && x.mac.sent.isEmpty }())] })

  // The field says that it has the keyboard, and the keys go to the address bar.
  let lost = run([.fill("x"), .type("z")], keyboard: view) { $0.back = true }
  check("43 what the field says of itself is not enough for a fill", [("refused", refused(lost, [caret]) && lost.mac.focused), ("a program's own field too", refused(run([.fill("x")], keyboard: address, to: aim(web: false)), ["AXFocused=true"]))])

  let named = run([.press, .type("z")], keyboard: address) { $0.keyboard = nil; $0.focused = true }
  check("44 a program that names the field: no view", [("in order", named.mac.sent == [caret] + two && named.done == [true, true] && named.mac.shown == "z")])
  let above = run([.type("z")], keyboard: address, to: Aim(pid: 4242, window: 7, role: kAXTextFieldRole, web: false, el: address, command: nil)) { $0.document = true }
  check("45 judged for the address bar, it goes there", [("only keys", above.mac.sent == two && above.mac.typedAbove == "z" && above.mac.shown == "")])
}

/// The clipboard is the owner's.
private func clipboardCases() {
  let sentence = "The clipboard is the owner's. From behind, put text in with fill or type, and read with see."
  /// By a click on the item, or by keys that press it.
  func press(_ char: String?, _ modifiers: Any?, _ identifier: String? = nil, keys: String? = nil) -> (sent: [String], r: Refused?) {
    let (mac, engine) = started()
    mac.around[keys == nil ? el : save, default: [:]].merge([kAXMenuItemCmdCharAttribute: char as Any?, kAXMenuItemCmdModifiersAttribute: modifiers, kAXIdentifierAttribute: identifier].compactMapValues { $0 }) { $1 }
    let r = refusal {
      guard let keys else { return try engine.send(.press, to: aim(web: false, role: kAXMenuItemRole), still: {}, deadlineNs: soon()) }
      return try engine.send(keyDeed(keys), to: aim(web: false, Command(el: save, title: "Item", enabled: true, ofMacOS: false)), still: {}, deadlineNs: soon())
    }
    return (mac.sent, r)
  }
  func kept(_ r: Refused?) -> Bool { r?.code == .badInput && r?.message == sentence && r?.began == false }
  let clicked: (String?) -> (sent: [String], r: Refused?) = { press(nil, nil, $0) }, byKeys: (String?) -> (sent: [String], r: Refused?) = { press("B", 0, $0, keys: "cmd+b") }
  check("50 an item without a shortcut is known by its command", [("a click", clicked, kAXPressAction), ("keys that press it", byKeys, "\(kAXPressAction) Save")].flatMap { name, item, pressed in
    ["paste:", "pasteAsPlainText:", "copy:", "Cut:", "copyLink:"].map { i in ("\(name): \(i)", { let x = item(i); return kept(x.r) && x.sent.isEmpty }()) }
      + ["print:", "selectAll:", "executeCut:", nil].map { i in ("\(name): \(i ?? "none")", { let x = item(i); return x.r == nil && x.sent == [pressed] }()) }
      + [("\(name): it did not answer", { let x = item(""); return unanswered(x.r) && x.sent.isEmpty }())]
  })
  check("46 no copy, cut or paste", ["cmd+c", "cmd+x", "cmd+v", "Command+C", "cmd+shift+v", "cmd+opt+c", "ctrl+cmd+x"].map { k in (k, kept(refusal { try keyDeed(k) })) } + ["C", "x", "V"].map { c in ("the item \(c)", { let x = press(c, 0); return kept(x.r) && x.sent.isEmpty }()) }
    + [("it names no modifiers", kept(press("V", nil).r)), ("it did not answer", unanswered(press("V", "").r) && press("V", "").sent.isEmpty), ("other keys go", ["cmd+b", "c", "ctrl+c", "shift+v"].allSatisfy { k in refusal { try keyDeed(k) } == nil }),
       ("with more modifiers", [("V", 1), ("c", 2), ("X", 4), ("V", 3)].allSatisfy { let x = press($0, $1); return kept(x.r) && x.sent.isEmpty }),
       ("other items go", [("S", 0), ("C", 8), ("V", 9)].allSatisfy { let x = press($0, $1); return x.r == nil && x.sent == [kAXPressAction] })])
}

/// The menu of a web page: its items have no shortcut, and identifiers of the browser's own.
private func wordCases() {
  let english: Set<String> = ["Cut", "Copy", "Paste"]
  func press(_ titles: [String], _ words: Set<String>?, _ more: [String: Any] = [:], window: (Int) -> CGWindowID = { _ in 7 }, keys: String? = nil) -> (mac: FakeMac, r: [Refused?]) {
    let (mac, engine) = started()
    mac.words = words
    return (mac, titles.enumerated().map { i, title in
      mac.around[keys == nil ? el : save, default: [:]].merge([kAXTitleAttribute: title, kAXIdentifierAttribute: "WKMenuItemIdentifierPaste"].merging(more) { $1 }) { $1 }
      let command = keys.map { _ in Command(el: save, title: title, enabled: true, ofMacOS: false) }
      let to = Aim(pid: 4242, window: window(i), role: keys == nil ? kAXMenuItemRole : kAXTextFieldRole, web: false, el: el, command: command)
      return refusal { try engine.send(keys.map(keyDeed) ?? .press, to: to, still: {}, deadlineNs: soon()) }
    })
  }
  func kept(_ x: (mac: FakeMac, r: [Refused?])) -> Bool { x.mac.sent.isEmpty && x.r.allSatisfy { $0?.code == .badInput && $0?.message == clipboardOnly.message && $0?.began == false } }
  func pressed(_ x: (mac: FakeMac, r: [Refused?])) -> Bool { x.mac.sent == x.r.map { _ in kAXPressAction } && x.r.allSatisfy { $0 == nil } }

  let styled = press(["Paste and Match Style"], english, [kAXMenuItemCmdCharAttribute: "V", kAXMenuItemCmdModifiersAttribute: 3]), silent = press(["Paste", "Look Up"], nil)
  let two = press(["Copy Link", "Look Up"], english), others = press(["Look Up", "Look Up"], english, window: { CGWindowID($0) })
  let (mac, engine) = started()
  let plain = refusal { for d in [Deed.press, .fill("a"), .type("b"), try keyDeed("down")] { _ = try engine.send(d, to: aim(), still: {}, deadlineNs: soon()) }; return 0 }
  func item(_ char: String, _ modifiers: Int?) -> String? { MenuKeys(char: char, code: nil, modifiers: modifiers, enabled: false).clipboardKey }
  check("54 an item is known by the program's own words for copy, cut and paste", [
    ("refused", kept(press(["Paste", "Copy Link", "COPY", "Cut…"], english))), ("Indonesian", kept(press(["Salin Tautan"], ["Salin"]))), ("German", kept(press(["Link kopieren"], ["Kopieren"]))), ("Japanese", kept(press(["リンクをコピー"], ["コピー"]))),
    ("other words", pressed(press(["Shortcuts…", "Execute", "Look Up", "AutoFill", "Écut"], english))), ("a word is no pattern", pressed(press(["Copy it"], ["C.py", "Copy (all)"]))), ("keys that press it", kept(press(["Copy Link"], english, keys: "cmd+l"))),
    ("by its shortcut, without a search", kept(styled) && styled.mac.searches == 0), ("silent: nothing, and asked again", silent.r.allSatisfy(unanswered) && silent.mac.sent.isEmpty && silent.mac.searches == 2),
    ("no menu bar", pressed(press(["Paste"], []))), ("one search for a window", two.mac.searches == 1 && two.r[0] != nil && two.r[1] == nil), ("another window: another", others.mac.searches == 2 && pressed(others)),
    ("other steps: none", plain == nil && mac.searches == 0), ("whose titles are the words", item("C", 0) == "c" && item("x", 0) == "x" && item("V", 0) == "v" && [item("V", 3), item("C", 8), item("S", 0), item("C", nil)].allSatisfy { $0 == nil })])
}

/// A press from behind that its program answered with an error, which is not told as done, and keys to one place.
private func sentCases() {
  var parts: [(String, Bool)] = []
  for (name, end) in [("his hand", Refused(.paused, "")), ("Stop", Refused(.stopped, "")), ("the deadline", nil)] {
    let (mac, engine) = started()
    mac.canSet.insert(kAXSelectedTextRangeAttribute)
    var asked = 0
    let due = soon(end == nil ? 0.05 : 5), r = refusal {
      guard try engine.send(.press, to: aim(web: false), still: {}, may: { asked += 1; if asked == 2 { if let end { throw end }; usleep(60_000) } }, deadlineNs: due) else { throw noAnswer }
      return 0
    }
    parts.append(("\(name), not \(r as Any) \(mac.sent)", r == nil && engine.began && mac.sent == ["AXFocused=true"]))
  }
  check("72 what comes between the focus and the caret leaves a press on a field sent", parts)

  let steps = try? Deed(Act(["verb": "key", "snap": "s", "keys": "right", "times": 5] as Json))
  let (mac, engine) = started(), pressedAll = refusal { try engine.send(steps!, to: aim(), still: {}, deadlineNs: soon()) }
  let (cutMac, cutEngine) = started()
  let cut = refusal { try cutEngine.send(steps!, to: aim(), still: { if cutMac.keys.count == 4 { throw Refused(.stopped, "") } }, deadlineNs: soon()) }
  let (windowMac, windowEngine) = started()
  let toWindow = refusal { try windowEngine.send(keyDeed("cmd+k"), to: Aim(pid: 4242, window: 7, role: kAXWindowRole, web: true, el: window), still: {}, deadlineNs: soon()) }
  check("76 a key five times from behind, and a shortcut to the window itself", [("five pairs", pressedAll == nil && mac.keys.map(\.code) == [Int64](repeating: 124, count: 10) && mac.keys.map(\.down) == (0..<10).map { $0 % 2 == 0 }),("Stop after two: two are named", cut?.code == .stopped && cut?.typed == 2 && cut?.began == true && cutMac.keys.count == 4),
    ("the keys go to the program, not \(toWindow as Any) \(windowMac.sent)", toWindow == nil && windowMac.sent == ["key 4242", "key 4242"] && windowMac.keys.first?.flags.contains(.maskCommand) == true)])
}

/// The quick look before keys, of the same parts as `Eyes.still`. An Enter lets the next letter be looked at anew.
private func lookCases() {
  let judged = Keyed(.element(el), entered: nil, says: { _ in false }) { nil }!
  /// After so many key events `moves` puts the keyboard elsewhere, which a refresh tells, and `subrole` is what the field answers from then on.
  func send(_ deed: Deed, chromeLike: Bool = true, after n: Int = 6, moves: Bool = false, subrole: @escaping () -> AnyObject? = { nil }) -> (mac: FakeMac, r: Refused?, looks: Int, refreshed: Int) {
    let (mac, engine) = started()
    var told = el, looks = 0, refreshed = 0
    let r = refusal { try engine.send(deed, to: aim(), still: {
      looks += 1
      let gets = newestKeys(behind: true, chromeLike: { chromeLike }, refresh: { refreshed += 1; if moves, mac.keys.count >= n { told = address } }) { .element(told) }
      if try isSecret([told], subrole: { _ in mac.keys.count >= n ? subrole() : nil }) { throw Refused(.secure, "") }
      guard judged.stands(gets, says: { _ in false }) else { throw Refused(.changed, "") }
    }, deadlineNs: soon()) }
    return (mac, r, looks, refreshed)
  }
  let late: () -> AnyObject? = { Late.note(.cannotComplete); return nil }, secret: () -> AnyObject? = { kAXSecureTextFieldSubrole as CFString }, text = Deed.type("ab\ncd")
  func halted(_ x: (mac: FakeMac, r: Refused?, looks: Int, refreshed: Int), _ code: Reason) -> Bool { x.r?.code == code && x.r?.began == true && x.r?.typed == 3 && x.mac.letters == "ab" && x.mac.keys.count == 6 }

  let key = send(.key(parseChord("down")!, times: 1), after: 0, subrole: late), first = send(text, after: 0, subrole: late), later = send(text, subrole: late)
  check("51 a field that does not say in time what it is gets nothing", [("a key", unanswered(key.r) && key.mac.sent.isEmpty), ("the first letter", unanswered(first.r) && first.mac.sent.isEmpty), ("the next letter", halted(later, .helper) && later.r?.message == noAnswer.message),
    ("during a fill", unanswered(refusal { try isSecret([nil, el], subrole: { _ in late() }) })), ("a fill: either of both", (try? isSecret([address, el], subrole: { $0 == el ? secret() : nil })) == true), ("another field, or none", (try? isSecret([el], subrole: { _ in kAXSearchFieldSubrole as CFString })) == false && (try? isSecret([nil], subrole: { _ in late() })) == false)])
  check("52 a password field between two letters: the rest is not typed", [("refused", halted(send(text, subrole: secret), .secure))])

  /// Tab five times. `gets`: who has the keyboard after so many presses.
  func tabs(in window: [AXUIElement], key: Bool = true, found: AXUIElement? = nil, secret: AXUIElement? = nil, _ gets: @escaping (Int) -> Keys) -> (r: Refused?, presses: Int) {
    let (mac, engine) = started(), first = Keyed(gets(0), entered: nil, says: { _ in true }) { area }
    let r = refusal { try engine.send(.key(parseChord("tab")!, times: 5), to: aim(), still: {
      let n = mac.keys.count / 2
      let now = n == 0 ? first?.el : try keyAgain(gets(n), was: first, isIn: window.contains, isKeyWindow: { key }, says: { _ in n < 1 }, inPage: { found })
      if try isSecret([now], subrole: { $0 == secret ? kAXSecureTextFieldSubrole as CFString : nil }) { throw Refused(.secure, "") }
    }, deadlineNs: soon()) }
    return (r, mac.keys.count / 2)
  }
  func ended(_ x: (r: Refused?, presses: Int), _ code: Reason, _ n: Int) -> Bool { x.r?.code == code && x.presses == n && x.r?.typed == n }
  let five = [el, address, view, inner, save, area]
  let through = tabs(in: five) { .element(five[$0]) }, page5 = tabs(in: five, found: view) { _ in .page }, nobody = tabs(in: five) { $0 < 2 ? .element(el) : .nobody }
  check("77 a Tab five times from behind goes on in the same window only", [("five fields", through.r == nil && through.presses == 5), ("fields of a page", page5.r == nil && page5.presses == 5), ("nobody in the window has the keyboard", nobody.r == nil && nobody.presses == 5),
    ("another window after two", ended(tabs(in: five, key: false) { $0 < 2 ? .element(five[$0]) : .nobody }, .changed, 2) && ended(tabs(in: [el, address]) { .element(five[$0]) }, .changed, 2)), ("not known who", ended(tabs(in: five) { $0 < 2 ? .element(el) : .unknown }, .changed, 2)),
    ("the third is a password field", ended(tabs(in: five, secret: view) { .element(five[$0]) }, .secure, 2)), ("one in a page", ended(tabs(in: five, found: view, secret: view) { _ in .page }, .secure, 1)), ("one in a page that is not found", ended(tabs(in: five) { _ in .page }, .changed, 1))])

  let moved = send(text, moves: true), safari = send(text, chromeLike: false)
  var front = 0
  _ = newestKeys(behind: false, chromeLike: { true }, refresh: { front += 1 }) { .nobody }
  check("53 a Chrome-like page is asked for the newest before each look at who gets the keys", [("moved: refused, nothing more", halted(moved, .changed)), ("once each look", moved.looks == 2 && moved.refreshed == 2),
    ("another program: not asked", safari.r == nil && safari.refreshed == 0 && safari.looks == 2 && safari.mac.letters == "abcd"), ("nor in front", front == 0)])
}

/// On a queue like the one the helper works on.
func engineTest() -> Never {
  DispatchQueue(label: "work", qos: .userInteractive).async {
    TrialClock.start()
    do { try stepCases(); try answerCases(); menuCases(); try fieldCases(); scrollCases(); nativeFillCases(); try brakeCases(); try waitCases(); try keyboardCases(); clipboardCases(); wordCases(); lookCases(); sentCases(); if !controlCases() { failed = true } } catch { print("FAIL stopped early: \(error)"); failed = true }
    exit(failed ? 1 : 0)
  }
  dispatchMain()
}
