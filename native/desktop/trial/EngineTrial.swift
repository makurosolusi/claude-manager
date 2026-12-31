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

/// The pretended Mac as the reader of the result sees it: a window of 832 x 640 points with 13 x 10 squares, and the element at its upper left.
private final class SeenMac {
  static let clockTile = 120, farTile = 100
  let mac = FakeMac()
  /// `readMs`: how long each answer takes, which is not too late yet.
  var ledgers = Ledgers(), web = true, readMs: UInt32 = 0
  var place = CGRect(x: 10, y: 10, width: 80, height: 20), windows: [Int] = [7], gone = false, hangs = false, role = kAXButtonRole, secret = false, shows: (String) -> String? = { $0 }, clip = 1, pointer = CGPoint(x: 1, y: 1), active: pid_t = 1
  /// Where any other element lies; where none is given, all lie at `place`.
  var places: [AXUIElement: CGRect] = [:]
  /// Where a menu is open, which has a window of its own and is in no picture of this one.
  var menu: CGRect?
  /// What lies under the pointer once no menu does.
  var under: AXUIElement?
  var focus: (() -> Keys)?, tiles = [Int](repeating: 0, count: 130), shade = 0, clock = false, noScreen = false, lasting = 5.0
  /// How often it was asked: for the window list, for pictures, through Accessibility after it began to hang, and for which attributes of the element.
  private(set) var looks = 0, pictures = 0, late = 0, asked: Set<String> = []
  private let lock = NSLock()

  private func slow() -> Bool {
    if readMs > 0 { usleep(readMs * 1_000) }
    guard hangs else { return false }
    late += 1; usleep(500_000); Late.note(.cannotComplete)
    return true
  }
  func list(_ id: Int) -> Win? { win(id, CGRect(x: 0, y: 0, width: 832, height: 640), 0) }
  private func win(_ id: Int, _ frame: CGRect, _ layer: Int) -> Win? {
    Win([kCGWindowNumber as String: id, kCGWindowOwnerPID as String: 4242, kCGWindowBounds as String: frame.dictionaryRepresentation, kCGWindowLayer as String: layer] as Json)
  }
  func picture(_ ns: UInt64) -> Tiles {
    var now = tiles
    if clock { now[SeenMac.clockTile] = Int(ns / 100_000_000) }
    return SeenMac.painted(now, shade: shade)
  }
  /// Two numbers in a row are two colours far apart. Made once, since that is slow in this build.
  private static let parts = (0...255).map { Tiles.Part(repeating: UInt8($0)) }
  static func painted(_ colours: [Int], shade: Int = 0) -> Tiles { Tiles(width: 52, height: 40, parts: colours.map { parts[($0 &* 40 + shade) & 255] }) }
  /// As `see` and `settle` feed the ledger, for the last 3 seconds.
  func stood() { for ago in stride(from: UInt64(3_000), to: 0, by: -200) { let ns = nowNs() - ago * 1_000_000; ledgers.saw([list(7)!], 7, 4242, picture(ns), at: ns) } }

  var calls: WitnessCalls {
    WitnessCalls(windows: { self.looks += 1; return [self.menu.flatMap { self.win(20, $0, Int(CGWindowLevelForKey(.popUpMenuWindow))) }].compactMap { $0 } + self.windows.compactMap(self.list) + [self.list(900)!] },
      role: { of in
        if self.slow() { return (.cannotComplete, nil) }
        if of == el { return self.gone ? (.invalidUIElement, nil) : (.success, self.role) }
        return (.success, self.mac.around[of]?[kAXRoleAttribute] as? String ?? kAXTextFieldRole)
      },
      read: { of, name in
        if self.slow() { return nil }
        guard of == el else { return self.mac.calls.read(of, name) }
        self.asked.insert(name)
        if name == kAXSubroleAttribute { return self.secret ? kAXSecureTextFieldSubrole as CFString : nil }
        if name == kAXValueAttribute, self.role == kAXCheckBoxRole { return Int(self.mac.shown).map { $0 as CFNumber } }
        if name == kAXValueAttribute { return self.shows(self.mac.shown) as CFString? }
        return self.mac.calls.read(of, name)
      },
      frame: { of in self.slow() ? nil : self.places[of] ?? self.place }, settable: { _, _ in !self.slow() },
      keys: { self.slow() ? .unknown : self.focus?() ?? .element(el) }, newest: { _ in _ = self.slow() },
      tiles: { _, _ in
        if self.noScreen { throw Refused(.permission, "") }
        return self.lock.withLock { self.pictures += 1; return self.picture(nowNs()) }
      },
      clipboard: { self.clip }, pointer: { self.pointer }, active: { self.active }, hit: { _, _ in self.menu == nil ? self.under : el })
  }

  /// One step through the engine or our own hands, then through the reader and the judge. `effect`: what the program does with it. `away`: once it went out.
  /// `took`: from then on, or from the Stop, since a sleeping Mac lets timers come late.
  func step(_ v: Json, front: Bool = false, answers: [String: AXError] = [:], stopAfter: Double? = nil, away: (() -> Void)? = nil, _ effect: @escaping () -> Void = {}) -> (verdict: Verdict?, r: Refused?, sent: Int, began: Bool, took: UInt64) {
    let b = Brake(), run = b.run(ms: 5_000), engine = BehindEngine(calls: mac.calls), sentBefore = mac.sent.count
    var verdict: Verdict?, out = 0, began = false, went: UInt64 = 0
    mac.answers = answers; mac.during = effect
    let r = refusal {
      let act = try Act(v.merging(["snap": "s"]) { $1 }), check = { try b.check(run) }
      func watch() throws -> Watched { try Watched(Want(act), of: Subject(pid: 4242, window: 7, el: el, behind: !front), calls: calls, ledgers: ledgers, check: check) }
      var before: Watched?, left: Bool?
      if front {
        let folder = FileManager.default.temporaryDirectory.appendingPathComponent("cm-desktop-engine-\(getpid())")
        try FileManager.default.createDirectory(at: folder, withIntermediateDirectories: true)
        defer { do { try FileManager.default.removeItem(at: folder) } catch { log("trial folder: \(error)") } }
        let hands = Hands(brake: b, held: Held(folder: folder), renew: { false }) { e in
          b.handle(e.type, e)
          if [.leftMouseUp, .rightMouseUp, .keyDown].contains(e.type) { out += 1; effect() }
          guard e.type == .keyDown, self.mac.takes else { return }
          if e.flags.contains(.maskCommand) { self.mac.selected = CFRange(location: 0, length: self.mac.shown.utf16.count); return } // Select all
          var n = 0, units = [UniChar](repeating: 0, count: 40)
          e.keyboardGetUnicodeString(maxStringLength: 40, actualStringLength: &n, unicodeString: &units)
          self.mac.write(String(decoding: units[0..<n], as: UTF16.self))
        }
        try hands.perform(act, at: act.at == nil ? nil : CGPoint(x: 50, y: 20), to: nil, run: run, again: { before = try watch() }, still: { _ in if before == nil { before = try watch() } }, field: Field(ready: { true }))
        began = hands.began
      } else {
        before = try watch()
        do { left = try engine.send(Deed(act), to: aim(web: web && act.verb != .scroll, role: role), still: {}, may: check, deadlineNs: run.deadlineNs) } catch { began = engine.began; throw error }
        began = engine.began; out = mac.sent.count - sentBefore
      }
      if let stopAfter { TrialClock.after(stopAfter) { went = nowNs(); b.set(stopped: true) } }
      away?()
      went = nowNs()
      verdict = try left.map { try before!.verdict(of: engine, left: $0) } ?? before!.verdict(left: true)
      return 0
    }
    return (verdict, r, out, began, nowNs() - went)
  }
}

/// One rule for every step: what is different after it. Through the real reader and the real judge, behind with the real engine, in front with the real hands.
private func ruleCases() {
  let ms: UInt64 = 1_000_000, click: Json = ["verb": "click", "at": ["ref": 0]], other = address
  func fresh(_ role: String = kAXButtonRole, _ change: (SeenMac) -> Void = { _ in }) -> SeenMac { let s = SeenMac(); s.role = role; change(s); return s }
  func text(_ verb: String, _ text: String) -> Json { ["verb": verb, "text": text].merging(verb == "fill" ? ["at": ["ref": 0]] : [:]) { $1 } }
  func key(_ keys: String) -> Json { ["verb": "key", "keys": keys] }
  var parts: [(String, Bool)] = []

  for number in [0, -25200, -25204, -25205].compactMap({ AXError(rawValue: $0) }) {
    let s = fresh(), x = s.step(click, answers: [kAXPressAction: number]) { s.gone = true }, same = fresh().step(click, answers: [kAXPressAction: number])
    parts += [("\(number.rawValue), gone", x.verdict == .done(.targetGone) && x.sent == 1 && s.looks == 2 && x.took < 100 * ms), ("\(number.rawValue), nothing changed", same.verdict == .sent && same.r == nil && same.sent == 1 && same.began)]
  }
  let goneFront = fresh(), front = goneFront.step(click, front: true) { goneFront.gone = true }, sameFront = fresh().step(click, front: true)
  check("55 one press, one judgement, whatever the program answered", parts + [("in front, gone", front.verdict == .done(.targetGone) && front.sent == 1), ("in front, nothing changed, not \(sameFront)", sameFront.verdict == .sent && sameFront.r == nil && sameFront.sent == 1)])

  let refused = fresh().step(click, answers: [kAXPressAction: .invalidUIElement]) , web = fresh(kAXTextFieldRole).step(text("fill", "x"), answers: [kAXValueAttribute: .invalidUIElement])
  check("56 only -25202 means that it never went out", [("press", refused.verdict == .failed && !refused.began && refused.sent == 1), ("after the focus of a fill it did, and is told by what the field shows: \(web)", web.verdict == .other && web.began)])

  let hung = fresh(), hang = hung.step(click, answers: [kAXPressAction: .cannotComplete]) { hung.hangs = true; usleep(500_000) }
  let closing = fresh(), closed = closing.step(click, answers: [kAXPressAction: .cannotComplete]) { closing.hangs = true; closing.windows = []; usleep(500_000) }
  check("57 a program that hangs is asked once more, and then only macOS", [("sent, not \(hang)", hang.verdict == .sent && hang.began && hang.took < 1_300 * ms && hung.late == 1), ("its window went", closed.verdict == .done(.windowGone) && closing.late == 0 && closed.took < 100 * ms)])

  parts = []
  for front in [false, true] {
    let fine = fresh(kAXTextFieldRole) { $0.mac.shown = "old"; $0.mac.canSet.insert(kAXSelectedTextRangeAttribute) }, x = fine.step(text("fill", "Rina"), front: front)
    let changed = fresh(kAXTextFieldRole) { $0.shows = { $0 + " 2" } }.step(text("fill", "Rina"), front: front), mute = fresh(kAXTextFieldRole) { $0.shows = { _ in nil } }.step(text("fill", "Rina"), front: front)
    parts += [("shown, front \(front), not \(x.verdict as Any) \(fine.pictures) \(fine.mac.shown)", x.verdict == .done(.text) && fine.pictures == 0 && fine.mac.shown == "Rina"), ("another text, front \(front)", changed.verdict == .other), ("not to be read, front \(front)", mute.verdict == .sent)]
    let typed = fresh(kAXTextFieldRole).step(text("type", "ab"), front: front), deaf = fresh(kAXTextFieldRole) { $0.mac.takes = false }.step(text("type", "ab"), front: front)
    let tab = fresh(kAXTextFieldRole)
    var posted = 0
    tab.focus = { (front ? posted > 1 : tab.mac.keys.contains { $0.code == 48 }) ? .element(other) : .element(el) }
    let moved = tab.step(text("type", "a\tb"), front: front) { posted += 1 }
    parts += [("typed, front \(front)", typed.verdict == .done(.text)), ("ignored, front \(front)", deaf.verdict == .sent), ("a Tab, front \(front), not \(moved)", moved.verdict == .done(.keys))]
    let password = fresh(kAXTextFieldRole) { $0.secret = true; $0.mac.shown = "geheim" }
    for v in [click, text("fill", "x"), text("type", "x"), text("type", "a\tb"), key("down")] + (front ? [click.merging(["count": 3]) { $1 }] : []) { _ = password.step(v, front: front) }
    parts.append(("a password is never asked for, front \(front)", password.asked.contains(kAXSubroleAttribute) && password.asked.isDisjoint(with: [kAXValueAttribute, kAXNumberOfCharactersAttribute, kAXTitleAttribute, kAXDescriptionAttribute, kAXSelectedTextRangeAttribute])))
  }
  check("58 what a field shows proves a fill and typing", parts)

  let copying = fresh(), copied = copying.step(key("cmd+c"), front: true) { copying.clip = 2 }, empty = fresh(), nothing = empty.step(key("cmd+c"), front: true)
  check("59 a copy is judged by the number of the clipboard", [("changed", copied.verdict == .done(.clipboard)), ("not changed", nothing.verdict == .sent), ("nothing else is read", copying.asked.isEmpty && empty.asked.isEmpty)])

  let down: Json = ["verb": "scroll", "at": ["ref": 0], "dx": 0, "dy": 300], rolls = fresh().step(down), stuck = fresh { $0.mac.barTakes = false }.step(down)
  let slant: Json = ["verb": "scroll", "at": ["ref": 0], "dx": 5, "dy": 300], back = fresh(), half = back.step(slant, away: { back.mac.around[flat]?[kAXValueAttribute] = 0.5 })
  check("60 a scroll is judged by its bars", [("moved", rolls.verdict == .done(.bar) && rolls.took < 100 * ms), ("stays", stuck.verdict == .sent && stuck.r == nil && stuck.took < 550 * ms),
    ("both ways", fresh().step(slant).verdict == .done(.bar)), ("both ways, one stays", half.verdict == .sent && half.r == nil)])

  let far: (SeenMac) -> Void = { $0.tiles[SeenMac.farTile] += 1 }
  func ticking() -> SeenMac { let s = fresh { $0.clock = true }; s.stood(); return s }
  let dead = ticking().step(click), alive = ticking(), works = alive.step(click) { far(alive) }
  let box = fresh(kAXCheckBoxRole) { $0.mac.shown = "0" }
  box.stood()
  let unticked = box.step(click) { far(box) }, tick = box.step(click) { box.mac.shown = "1" }
  let blind = fresh { $0.noScreen = true }, unseen = blind.step(click) { far(blind) }, opens = blind.step(click) { blind.windows.append(8) }
  check("61 a picture proves only what stood still before", [("a clock beside a dead button, not \(dead)", dead.verdict == .sent), ("beside one that works", works.verdict == .done(.picture) && works.took < 200 * ms), ("a check box that stays", unticked.verdict == .sent), ("one that turns", tick.verdict == .done(.state)),
    ("no permission", unseen.verdict == .sent && unseen.r == nil), ("a window needs none", opens.verdict == .done(.newWindow))])

  let still = fresh(), hand = fresh(), switched = fresh()
  for s in [still, hand, switched] { s.stood() }
  let calm = still.step(click) { far(still) }, moving = hand.step(click, away: { hand.pointer = CGPoint(x: 300, y: 300) }) { far(hand) }, elsewhere = switched.step(click, away: { switched.active = 2 }) { far(switched) }
  check("62 what the owner may have done proves nothing", [("nobody", calm.verdict == .done(.picture)), ("his pointer", moving.verdict == .sent), ("another program in front", elsewhere.verdict == .sent)])

  /// A right click on a card, which opens a menu and draws a ring around the card, and then a click on an item of that menu, which closes it
  /// and takes the ring away. `before`: whether somebody saw the window without the menu. `own`: whether the menu has a window of its own.
  let ringTile = 0, underItem = 14
  /// `popUp`: the menu is that of a pop-up button, which shows this and has "Green" for the item. `closes`: seconds after the press, since a menu blinks
  /// first, and only then does the item do anything. Nil: never.
  func item(front: Bool = false, before: Bool = true, own: Bool = true, popUp: String? = nil, closes: Double? = 0, away: ((SeenMac) -> Void)? = nil, _ effect: @escaping (SeenMac) -> Void = { _ in }) -> (opened: Verdict?, verdict: Verdict?) {
    let s = fresh(), at = CGRect(x: 64, y: 0, width: 128, height: 128)
    s.mac.around[save] = [kAXRoleAttribute: kAXPopUpButtonRole as CFString, kAXValueAttribute: (popUp ?? "") as CFString]
    if popUp != nil { s.mac.around[el, default: [:]].merge([kAXParentAttribute: save, kAXTitleAttribute: "Green" as CFString]) { $1 } }
    func opens() { if own { s.menu = at }; s.tiles[ringTile] = 1 }
    var opened: Verdict?
    if before { s.stood(); opened = s.step(["verb": "click", "at": ["ref": 0], "button": "right"], front: front, opens).verdict } else { opens() }
    s.role = kAXMenuItemRole; s.place = CGRect(x: 70, y: 70, width: 110, height: 20); s.mac.around[el, default: [:]][kAXSelectedAttribute] = kCFBooleanTrue
    func shuts() { s.menu = nil; s.mac.around[el, default: [:]][kAXSelectedAttribute] = kCFBooleanFalse; s.tiles[ringTile] = 0; effect(s) }
    let told = s.step(click, front: front, away: away.map { away in { away(s) } }) { if closes == 0 { shuts() } else if let closes { TrialClock.after(closes, shuts) } }
    return (opened, told.verdict)
  }
  for front in [false, true] {
    let underIt = item(front: front) { $0.tiles[underItem] = 1 }, besideIt = item(front: front, far), deadItem = item(front: front), itemGone = item(front: front) { $0.gone = true }
    let fades = item(front: front, away: { s in TrialClock.after(0.15) { s.tiles[ringTile] = 0 } }) { $0.tiles[ringTile] = 3 }
    let keysBack = item(front: front) { s in s.focus = { .element(other) } }, itemOpens = item(front: front) { $0.windows.append(8) }, itemCloses = item(front: front) { $0.windows = [] }
    let unseenUnder = item(front: front, before: false) { $0.tiles[underItem] = 1 }, unseenBeside = item(front: front, before: false, far), inWindow = item(front: front, own: false)
    let comesLate = item(front: front, away: { s in TrialClock.after(1) { s.tiles[underItem] = 1 } })
    check("79 an item of a menu, front \(front), is told by what it did, never by its menu that closes", [("the menu opens, not \(underIt)", underIt.opened == .done(.newWindow)), ("a label under it, not \(underIt)", underIt.verdict == .done(.picture)),
      ("a label beside it, not \(besideIt)", besideIt.verdict == .done(.picture)), ("one that does nothing, not \(deadItem)", deadItem.verdict == .sent), ("and is gone with its menu, not \(itemGone)", itemGone.verdict == .sent),
      ("the ring fades, not \(fades)", fades.verdict == .sent), ("the keys go back to a field, not \(keysBack)", keysBack.verdict == .sent), ("a window opens, not \(itemOpens)", itemOpens.verdict == .done(.newWindow)),
      ("the window closes, not \(itemCloses)", itemCloses.verdict == .done(.windowGone)), ("a second later, not \(comesLate)", [.sent, .done(.picture)].contains(comesLate.verdict)),
      ("nobody saw it without the menu: under it, not \(unseenUnder)", unseenUnder.verdict == .sent), ("beside it, not \(unseenBeside)", unseenBeside.verdict == .done(.picture)), ("a menu drawn in the window, not \(inWindow)", inWindow.verdict == .done(.state))])

    let picks: (SeenMac) -> Void = { $0.mac.around[save]?[kAXValueAttribute] = "Green" as CFString; $0.gone = true }
    let picked = item(front: front, popUp: "Red", picks), same = item(front: front, popUp: "Green", picks), refused = item(front: front, popUp: "Red"), another = item(front: front, popUp: "Red") { $0.mac.around[save]?[kAXValueAttribute] = "Blue" as CFString }
    check("80 the choice of a pop-up button, front \(front), is told by what the button shows", [("chosen, not \(picked)", picked.verdict == .done(.state)), ("chosen already, not \(same)", same.verdict == .sent),
      ("refused, not \(refused)", refused.verdict == .sent), ("it shows something else, not \(another)", another.verdict == .sent)])

    let soon = 0.1, blinked = item(front: front, closes: 0.45) { s in TrialClock.after(soon) { s.tiles[underItem] = 1 } }, blinkedOnly = item(front: front, closes: 0.45), stays = item(front: front, closes: nil)
    let shown = item(front: front, popUp: "Red", closes: 0.45) { s in TrialClock.after(soon) { picks(s) } }, shownAlready = item(front: front, popUp: "Green", closes: 0.45) { s in TrialClock.after(soon) { picks(s) } }
    let drawn = item(front: front, closes: 0.45) { s in TrialClock.after(soon) { far(s) } }, opensAfter = item(front: front, closes: 0.45) { s in TrialClock.after(soon) { s.windows.append(8) } }
    check("82 the time for what an item does begins when its menu has closed, front \(front)", [("a label under it, not \(blinked)", blinked.verdict == .done(.picture)), ("beside it, not \(drawn)", drawn.verdict == .done(.picture)),
      ("a pop-up button, not \(shown)", shown.verdict == .done(.state)), ("one that shows it already, not \(shownAlready)", shownAlready.verdict == .sent), ("a window, not \(opensAfter)", opensAfter.verdict == .done(.newWindow)),
      ("nothing but the menu, not \(blinkedOnly)", blinkedOnly.verdict == .sent), ("a menu that stays, not \(stays)", stays.verdict == .sent)])
  }
  /// The real pointer rests where the item was, so what lies there lights up as the menu closes.
  func lightsUp(_ role: String, inside: Bool = false) -> Verdict? {
    item(front: true) { s in
      s.mac.around[page] = [kAXRoleAttribute: role as CFString]; s.places[page] = CGRect(x: 70, y: 70, width: 50, height: 50)
      s.mac.around[area] = [kAXRoleAttribute: kAXStaticTextRole as CFString, kAXParentAttribute: page]
      s.under = inside ? area : page; s.tiles[underItem] = 1
    }.verdict
  }
  let lit = lightsUp(kAXButtonRole), litInside = lightsUp("AXLink", inside: true), written = lightsUp(kAXStaticTextRole)
  check("81 what lights up under the pointer as a menu closes proves nothing", [("a button, not \(lit)", lit == .sent), ("the text of a link, not \(litInside)", litInside == .sent), ("a label is no such thing, not \(written)", written == .done(.picture))])

  parts = [false, true].map { front in let x = fresh().step(click, front: front, stopAfter: 0.1);return ("front \(front), not \(x)", x.r?.code == .stopped && x.began && x.took < 50 * ms) }
  let slow = fresh(), held = slow.step(click, stopAfter: 0.05) { slow.readMs = 100 }
  check("63 Stop ends the look after a step", parts + [("between two answers of a slow program, not \(held)", held.r?.code == .stopped && held.began && held.took < 150 * ms)])

  let books = Ledgers(), then = nowNs() - 10_000 * ms, one = Weak.tile(SeenMac.farTile)
  func see(_ id: Int, _ colour: UInt64, _ after: UInt64) { books.saw([fresh().list(id)!], CGWindowID(id), 4242, SeenMac.painted([Int](repeating: Int(colour), count: 130)), at: then + after * ms) }
  func knows(_ id: Int, _ pid: pid_t = 4242) -> Bool { books.use(CGWindowID(id), pid) { $0.proven(one, at: nowNs()) } }
  for t in stride(from: UInt64(0), to: 1_600, by: 200) { see(1, 5, t); see(2, t / 200, t) }
  let own = knows(1) && !knows(2)
  for id in 3...4 { see(id, 0, 0) }
  let four = knows(1)
  for id in 2...5 { see(id, 0, 2_000) }
  let fifth = knows(1)
  for t in stride(from: UInt64(0), through: 1_200, by: 200) { see(1, 5, t) }
  check("64 each window has its own ledger", [("used in turn", own), ("four are kept", four), ("a fifth drops the oldest", !fifth), ("the same number in another program", knows(1) && !knows(1, 99))])

  let list = fresh()
  list.stood()
  let five = (0..<5).map { _ in list.step(click) { far(list) } }
  check("65 a list of steps that only the picture shows", [("each at once, not \(five.map { $0.took / ms }) ms", five.allSatisfy { $0.verdict == .done(.picture) && $0.took < 500 * ms })])

  parts = []
  for (web, asks) in [(true, kAXSelectedTextRangeAttribute), (false, kAXFocusedAttribute)] {
    func entered(_ answer: AXError, has: AXUIElement) -> (verdict: Verdict?, r: Refused?, sent: Int, began: Bool, took: UInt64) {
      fresh(kAXTextFieldRole) { $0.web = web; $0.focus = { .element(has) } }.step(click, answers: [asks: answer])
    }
    let gets = entered(.failure, has: el), late = entered(.cannotComplete, has: el), elsewhere = entered(.failure, has: other), never = entered(.invalidUIElement, has: el)
    parts += [("an error, web \(web), not \(gets)", gets.verdict == .done(.keys)), ("no answer in time, web \(web)", late.verdict == .done(.keys)), ("never went out, web \(web)", never.verdict == .failed && !never.began),
      ("the keys are elsewhere, web \(web)", elsewhere.verdict == .sent && elsewhere.r == nil && elsewhere.began)]
  }
  check("66 a press on a field is judged by who has the keys then, whatever the program answered", parts)

  /// The keys go from one to the other with the press, and something else in the window changes too.
  func pressed(_ from: AXUIElement, _ to: AXUIElement, _ change: @escaping (SeenMac) -> Void = { _ in }) -> Verdict? {
    let s = fresh(kAXTextFieldRole) { $0.web = false }
    s.stood()
    s.focus = { .element(s.mac.sent.isEmpty ? from : to) }
    return s.step(click, away: { far(s); change(s) }).verdict
  }
  check("71 a press on a field behind is done only when it has the keys", [("another field gets them", pressed(page, other) == .sent), ("another field had them", pressed(other, other) == .sent), ("it gets them", pressed(other, el) == .done(.keys)), ("it had them", pressed(el, el) == .done(.keys)),
    ("a new window", pressed(other, other) { $0.windows.append(8) } == .done(.newWindow)), ("the field is gone", pressed(other, other) { $0.gone = true } == .done(.targetGone))])

  /// Clicks of the real mouse. The keys go from a button far off, whose ring goes out with that, to what is clicked or to `to`.
  func clicked(_ role: String, _ more: Json, from: AXUIElement = save, to: AXUIElement = el, had: CFRange? = CFRange(location: 0, length: 0), prepare: (SeenMac) -> Void = { _ in }, _ change: @escaping (SeenMac) -> Void = { _ in }) -> Verdict? {
    let s = fresh(role)
    var isDown = false
    s.mac.around[save] = [kAXRoleAttribute: kAXButtonRole]; s.places[save] = CGRect(x: 580, y: 455, width: 50, height: 40) // over `farTile`
    s.mac.selected = had; prepare(s)
    s.focus = { .element(isDown ? to : from) }
    s.stood()
    return s.step(click.merging(more) { $1 }, front: true) { if !isDown, !CFEqual(from, to) { far(s) }; isDown = true; change(s) }.verdict
  }
  let two: Json = ["count": 2], three: Json = ["count": 3], shift: Json = ["hold": ["shift"]], labelTile = 3
  func mark(_ at: Int, _ length: Int) -> (SeenMac) -> Void { { $0.mac.selected = CFRange(location: at, length: length) } }
  parts = []
  for (name, more) in [("two", two), ("three", three), ("one with shift", shift)] {
    for role in [kAXTextAreaRole, kAXTextFieldRole] {
      let dead = clicked(role, more), had = clicked(role, more, from: el), caret = clicked(role, more, mark(4, 0)), same = clicked(role, more, had: CFRange(location: 4, length: 6)), marks = clicked(role, more, mark(4, 6))
      parts += [("\(name) on \(role), only the keys came, not \(dead as Any)", dead == .sent), ("\(name) on \(role), it had them, not \(had as Any)", had == .sent), ("\(name) on \(role), only the caret moved, not \(caret as Any)", caret == .sent),
        ("\(name) on \(role), the same was marked before, not \(same as Any)", same == .sent), ("\(name) on \(role), a text is marked, not \(marks as Any)", marks == .done(.caret))]
    }
    let only = clicked(kAXButtonRole, more, to: other), shown = clicked(kAXButtonRole, more) { $0.tiles[labelTile] += 1 }, opens = clicked(kAXButtonRole, more, to: other) { $0.windows.append(8) }
    let row = clicked(kAXCellRole, more, prepare: { $0.mac.around[el, default: [:]][kAXSelectedAttribute] = kCFBooleanFalse }) { $0.mac.around[el, default: [:]][kAXSelectedAttribute] = kCFBooleanTrue }
    parts += [("\(name) beside a field, which only gets the keys, not \(only as Any)", only == .sent), ("\(name), a label says it, not \(shown as Any)", shown == .done(.picture)), ("\(name), a window opens, not \(opens as Any)", opens == .done(.newWindow)), ("\(name) choose it, not \(row as Any)", row == .done(.state))]
    // What had the keys holds what was clicked, as a page or a list does: what changes in it is no ring.
    let within = clicked(kAXButtonRole, more, to: other, prepare: { $0.places[save] = CGRect(x: 0, y: 0, width: 800, height: 600) })
    parts.append(("\(name), it changes what lies around it, not \(within as Any)", within == .done(.picture)))
    let editor = clicked(kAXCellRole, more, to: other, prepare: { $0.mac.around[other] = [kAXRoleAttribute: kAXTextFieldRole, kAXParentAttribute: el] })
    parts.append(("\(name), a field opens in it for the text, not \(editor as Any)", editor == .done(.keys)))
    // In a page the text under the pointer is a part of the field.
    var range = CFRange(location: 4, length: 6)
    let whole = AXValueCreate(.cfRange, &range)!
    range = CFRange(location: 0, length: 0)
    let none = AXValueCreate(.cfRange, &range)!
    let inside: (SeenMac) -> Void = { $0.mac.around[el] = [kAXParentAttribute: inner]; $0.mac.around[inner] = [kAXRoleAttribute: kAXTextAreaRole, kAXParentAttribute: page, kAXSelectedTextRangeAttribute: none] }
    let deadPart = clicked(kAXStaticTextRole, more, to: inner, prepare: inside), part = clicked(kAXStaticTextRole, more, to: inner, prepare: inside) { $0.mac.around[inner]![kAXSelectedTextRangeAttribute] = whole }
    parts += [("\(name) on a part of a field, not \(deadPart as Any)", deadPart == .sent), ("\(name) on a part of a field, a text is marked, not \(part as Any)", part == .done(.caret))]
  }
  let single = clicked(kAXTextFieldRole, [:])
  check("78 clicks that are to mark text are done by what is marked or opened, never by the keys that come along", parts + [("one click wants the keys, not \(single as Any)", single == .done(.keys))])

  parts = []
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

  let tinted = fresh()
  tinted.stood()
  let tint = tinted.step(click, away: { tinted.shade = 1 })
  let label = fresh(), shaded = label.step(click, away: { far(label); TrialClock.after(0.7) { label.shade = 1 } })
  check("73 a shade over the whole window that no eye sees", [("a dead press, not \(tint)", tint.verdict == .sent), ("a changed label, not \(shaded)", shaded.verdict == .done(.picture) && (1_000 * ms..<1_400 * ms).contains(shaded.took))])

  let whole = CGRect(x: 0, y: 0, width: 832, height: 640), small = CGRect(x: 10, y: 10, width: 40, height: 20)
  let flash: (SeenMac) -> Void = { $0.tiles[0] += 1 }, chosen: (SeenMac) -> Void = { $0.mac.around[el, default: [:]][kAXSelectedAttribute] = kCFBooleanTrue }
  check("74 a key hides the place of a control or a field that has the keys, never of what holds others", [false, true].flatMap { front in
    func pressed(_ role: String, _ place: CGRect, _ change: @escaping (SeenMac) -> Void) -> Verdict? {
      let s = fresh(role) { $0.place = place; $0.mac.around[el, default: [:]][kAXSelectedAttribute] = kCFBooleanFalse }
      s.stood()
      return s.step(key("down"), front: front, away: { change(s) }).verdict
    }
    let holders = [kAXWindowRole, kAXSheetRole, "AXWebArea", kAXGroupRole, kAXScrollAreaRole, kAXTableRole, kAXOutlineRole, kAXListRole, kAXBrowserRole, "AXCanvas", kAXUnknownRole]
    return holders.flatMap { role in [("\(role), a label in it, front \(front)", pressed(role, whole, far) == .done(.picture)), ("\(role), nothing, front \(front)", pressed(role, whole) { _ in } == .sent)] }
      + [("a table says what is chosen, front \(front)", pressed(kAXTableRole, whole) { far($0); chosen($0) } == .done(.state)),
         ("a button's flash, front \(front)", pressed(kAXButtonRole, small, flash) == .sent), ("a button, a label beside it, front \(front)", pressed(kAXButtonRole, small, far) == .done(.picture)),
         ("a field's caret, front \(front)", pressed(kAXTextFieldRole, small, flash) == .sent)]
  })

  // The 0.4 s in which a change counts begin once the key is let go for the last time; what changed before that counts too.
  parts = [["ms": 600], ["times": 5]].flatMap { (more: Json) -> [(String, Bool)] in
    let early = fresh(), late = fresh(), tooLate = fresh()
    late.stood(); tooLate.stood()
    let press = key("space").merging(more) { $1 }
    func later(_ s: SeenMac, _ after: Double) -> () -> Void { { TrialClock.after(after) { far(s) } } }
    let meanwhile = early.step(press, front: true) { early.gone = true }, afterwards = late.step(press, front: true, away: later(late, 0.25)), never = tooLate.step(press, front: true, away: later(tooLate, 1.5))
    return [("\(more): while it is held, not \(meanwhile)", meanwhile.verdict == .done(.targetGone)), ("\(more): 0.25 s after, not \(afterwards)", afterwards.verdict == .done(.picture)), ("\(more): much later, not \(never)", never.verdict == .sent)]
  }
  check("75 a held key, and one pressed again and again, are judged from the last lift", parts)

  let steps = try? Deed(Act(["verb": "key", "snap": "s", "keys": "right", "times": 5] as Json))
  let (mac, engine) = started(), pressedAll = refusal { try engine.send(steps!, to: aim(), still: {}, deadlineNs: soon()) }
  let (cutMac, cutEngine) = started()
  let cut = refusal { try cutEngine.send(steps!, to: aim(), still: { if cutMac.keys.count == 4 { throw Refused(.stopped, "") } }, deadlineNs: soon()) }
  let (windowMac, windowEngine) = started()
  let toWindow = refusal { try windowEngine.send(keyDeed("cmd+k"), to: Aim(pid: 4242, window: 7, role: kAXWindowRole, web: true, el: window), still: {}, deadlineNs: soon()) }
  check("76 a key five times from behind, and a shortcut to the window itself", [("five pairs", pressedAll == nil && mac.keys.map(\.code) == [Int64](repeating: 124, count: 10) && mac.keys.map(\.down) == (0..<10).map { $0 % 2 == 0 }),("Stop after two: two are named", cut?.code == .stopped && cut?.typed == 2 && cut?.began == true && cutMac.keys.count == 4),
    ("the keys go to the program, not \(toWindow as Any) \(windowMac.sent)", toWindow == nil && windowMac.sent == ["key 4242", "key 4242"] && windowMac.keys.first?.flags.contains(.maskCommand) == true)])

  func from(_ keys: Keys, to: Keys? = nil, _ change: @escaping (SeenMac) -> Void = { _ in }) -> Verdict? {
    let s = fresh { $0.focus = { keys } }
    s.stood()
    return s.step(click) { if let to { s.focus = { to } }; change(s) }.verdict
  }
  check("67 not known who has the keys proves nothing, nobody does", [("unknown, then a field", from(.unknown, to: .element(other)) == .sent), ("a field, then unknown", from(.element(other), to: .unknown) == .sent),
    ("nobody, then a field", from(.nobody, to: .element(other)) == .done(.keys)), ("nobody, and the picture", from(.nobody, far) == .done(.picture)), ("unknown, and the picture", from(.unknown, far) == .sent)])
}

/// The looking on beside the work queue, with a pretended screen. Two threads, so time is real here, and each case waits for what happens, not so long.
private func looksCases() {
  TrialClock.stop(); defer { TrialClock.start() }
  let ms: UInt64 = 1_000_000, click: Json = ["verb": "click", "at": ["ref": 0]], lock = NSLock()
  var taken = 0, atOnce = 0, most = 0
  /// `during`: what goes on while a picture of it is taken.
  func looker(_ s: SeenMac, during: @escaping () -> Void = {}) -> Looker {
    let l = Looker(windows: { lock.withLock { s.windows }.compactMap(s.list) + [s.list(900)!] }) { _, _ in
      lock.withLock { taken += 1; atOnce += 1; most = max(most, atOnce) }
      during()
      return lock.withLock { atOnce -= 1; return s.picture(nowNs()) }
    }
    s.ledgers = Ledgers(waiting: l.take)
    return l
  }
  func pictures() -> Int { lock.withLock { taken } }
  /// Whether it came within 10 s, which only a fault takes.
  func comes(_ it: () -> Bool) -> Bool {
    let end = nowNs() + 10_000 * ms
    while !it() { if nowNs() > end { return false }; usleep(5_000) }
    return true
  }

  let calm = SeenMac(), on = looker(calm)
  on.begin(7, 4242)
  var known = 0
  let quiet = comes { known = pictures(); usleep(500_000); return pictures() == known }
  on.end()
  TrialClock.start()
  let x = calm.step(click) { calm.tiles[SeenMac.farTile] += 1 }
  TrialClock.stop()
  check("68 after a pause a press that only the picture shows is done at once", [("done, not \(x)", x.verdict == .done(.picture) && x.took < 200 * ms), ("it had stopped by itself, after \(known)", quiet && known >= 2)])

  let ticks = SeenMac(), off = looker(ticks)
  ticks.clock = true
  off.begin(7, 4242)
  let began = comes { pictures() > known }
  off.end(); usleep(100_000) // one under way may still begin its picture
  let atEnd = pictures()
  usleep(600_000)
  let went = SeenMac(), last = looker(went), before = pictures()
  last.begin(7, 4242)
  let looked = comes { pictures() > before }
  lock.withLock { went.windows = [] }
  let gone = comes { last.take().last?.seen.windowThere == false }, closed = pictures()
  usleep(400_000)
  check("69 no picture more after Stop or once the window is gone", [("Stop", began && before == atEnd), ("gone", looked && gone && pictures() == closed)])

  let entered = DispatchSemaphore(value: 0), gate = DispatchSemaphore(value: 0)
  var holds = true, opened = false
  let busy = SeenMac(), slow = looker(busy) {
    guard lock.withLock({ () -> Bool in defer { holds = false }; return holds }) else { return }
    entered.signal()
    let it = gate.wait(timeout: .now() + 10) == .success
    lock.withLock { opened = it }
  }
  most = 0
  slow.begin(7, 4242)
  let underWay = entered.wait(timeout: .now() + 10) == .success, first = pictures()
  slow.end()
  let none = slow.take().isEmpty, from = nowNs()
  slow.begin(7, 4242); slow.begin(7, 4242)
  usleep(200_000)
  gate.signal() // only now can the picture end, so nothing above waited for it
  let more = comes { pictures() >= first + 2 }
  slow.end()
  let got = slow.take()
  check("70 a command does not wait for a picture under way", [("it goes on at once", underWay && lock.withLock { opened }), ("that picture is not used", none && more && !got.isEmpty && got.allSatisfy { $0.ns > from }), ("never two at once", lock.withLock { most } == 1)])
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
    do { try stepCases(); try answerCases(); menuCases(); try fieldCases(); scrollCases(); nativeFillCases(); try brakeCases(); try waitCases(); try keyboardCases(); clipboardCases(); wordCases(); lookCases(); ruleCases(); looksCases(); if !controlCases() { failed = true } } catch { print("FAIL stopped early: \(error)"); failed = true }
    exit(failed ? 1 : 0)
  }
  dispatchMain()
}
