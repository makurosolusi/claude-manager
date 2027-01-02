// One action as the dashboard sends it (`Act` in src/desktop/desktop.types.ts), checked field by field before anything looks at the screen.
import AppKit
import Carbon.HIToolbox

let textMax = 2_000 // TEXT_MAX: Unicode code points, as the dashboard counts them
private let heldMs = 100...10_000, timesRange = 2...50, pauseRange = 1...5_000 // HELD_MIN_MS, TIMES_MIN, PAUSE_MAX_MS and their other ends

func bad(_ message: String) -> Refused { Refused(.badInput, message) }

/// JSON numbers and booleans arrive as the same class; `true` is not 1 here.
func number(_ v: Any?) -> Double? {
  guard let n = v as? NSNumber, CFGetTypeID(n) != CFBooleanGetTypeID(), n.doubleValue.isFinite else { return nil }
  return n.doubleValue
}
func integer(_ v: Any?) -> Int? { number(v).flatMap { Int(exactly: $0) } }
func boolean(_ v: Any?) -> Bool? { (v as? NSNumber).flatMap { CFGetTypeID($0) == CFBooleanGetTypeID() ? $0.boolValue : nil } }

enum Place { case ref(Int), px(CGFloat, CGFloat) }

struct Chord {
  let key: String, code: CGKeyCode, flags: CGEventFlags
  /// Enter with at most Shift: it presses the default button. With Cmd it is a shortcut like any other.
  var isPlainEnter: Bool { key == "enter" && flags.isDisjoint(with: [.maskCommand, .maskControl, .maskAlternate]) }
  /// A shortcut or a function key is for the window, whether or not something in it has the keyboard.
  var isForWindow: Bool { !flags.isDisjoint(with: [.maskCommand, .maskControl]) || (key.hasPrefix("f") && key.count > 1) }
}

struct Act {
  enum Verb: String { case click, drag, scroll, type, key, hover, fill, draw, set, select, pick, choose, window, file, clear }
  let verb: Verb, snap: String, raw: Json
  /// Of `set`, `select`, `pick` and a scroll to an edge or a name: what is to be read back after it.
  var goal: Goal?
  /// Of a scroll: the name that is to come into view.
  var until: Named?
  /// Of a `choose`: the menu, its submenus and the item.
  var path: [String] = []
  /// Of a `window`: what is done with the window itself.
  var op: WindowOp?
  /// Of a `file`: its whole path, as it came. Never in an error or a log line.
  var file: String?
  /// `hold`: on the mouse events only. No key goes down, so none can stay down.
  var at: Place?, to: Place?, button = MouseButton.left, count = 1, hold: CGEventFlags = [], dx = 0.0, dy = 0.0, text = "", chord: Chord?
  /// `ms`: how long a button or key is held; `times`: how often a key is pressed; `pauseMs`: how long a drag waits over its end, in ms.
  var ms: Int?, times = 1, pauseMs: Int?
  /// Of a `draw`, as sent: points from the top left corner of `at`, or pixels of the picture.
  var lines: [[CGPoint]] = []

  init(_ v: Any?) throws {
    guard let v = v as? Json, let verb = (v["verb"] as? String).flatMap(Verb.init) else { throw bad("The action is missing or unknown.") }
    guard let snap = v["snap"] as? String, !snap.isEmpty else { throw bad("The action has no snap.") }
    self.verb = verb; self.snap = snap; raw = v
    if let names = v["hold"] { hold = try held(names, verb, v) }
    ms = try within(heldMs, v["ms"], "A button or key is held 100 ms to 10 s.")
    let several = try within(timesRange, v["times"], "A key is pressed 2 to 50 times, such as key right x5.")
    guard ms == nil || several == nil else { throw bad("Give a key either x5 or --for, not both.") }
    times = several ?? 1
    pauseMs = try within(pauseRange, v["pauseMs"], "A drag pauses 1 ms to 5 s.")
    guard verb != .click || ms == nil || isSingleLeft(v) else { throw bad("Press and hold is a single left click.") }
    switch verb {
    case .hover: at = try place(v["at"])
    case .click:
      at = try place(v["at"])
      if let name = v["button"] { guard let b = (name as? String).flatMap(MouseButton.init) else { throw bad("The button is left, right or middle.") }; button = b }
      count = try within(1...3, v["count"], "The click count is 1, 2 or 3.") ?? 1
      guard button == .left || count == 1 || (button == .right && count == 2) else { throw bad("Three clicks are left clicks, and a middle click goes once.") }
    case .draw:
      if v["at"] != nil { at = try place(v["at"]) }
      lines = try strokes(v["strokes"])
    case .drag: at = try place(v["at"]); to = try place(v["to"])
    case .scroll:
      at = try place(v["at"])
      guard [v["dx"] ?? v["dy"], v["edge"], v["until"]].compactMap({ $0 }).count < 2 else { throw bad("Scroll by dx,dy, to an edge or to a name: one of them.") }
      if let name = v["edge"] {
        guard let edge = (name as? String).flatMap(Edge.init) else { throw bad("An edge is top, bottom, left or right.") }
        goal = .edge(edge)
      } else if let name = v["until"] {
        until = try wanted(name); goal = .inView
      } else {
        guard let x = number(v["dx"]), let y = number(v["dy"]), x != 0 || y != 0 else { throw bad("--by needs two numbers dx,dy that are not both 0.") }
        guard abs(x) <= scrollMax, abs(y) <= scrollMax else { throw bad("Scrolling goes \(Int(scrollMax)) points at most.") }
        dx = x; dy = y
      }
    case .type, .fill:
      if verb == .fill { at = try place(v["at"]) }
      guard let t = v["text"] as? String, !t.isEmpty || verb == .fill else { throw bad("The text to type is empty.") }
      guard verb == .type || !t.contains("\t") else { throw bad("A Tab would leave the field.") }
      guard t.unicodeScalars.count <= textMax else { throw bad("The text is longer than \(textMax) characters.") }
      guard t.unicodeScalars.allSatisfy(typable) else { throw bad("The text has control characters that cannot be typed.") }
      text = t
    case .key:
      guard let k = v["keys"] as? String, let c = parseChord(k) else { throw bad("Unknown key: use names such as enter, tab, esc or cmd+s.") }
      chord = c
    case .set:
      at = try place(v["at"])
      guard let text = v["value"] as? String, let to = Setting(text) else { throw bad("set takes a number, a percentage from 0% to 100%, a date as 2026-12-31, a time as 14:30, or both as \"2026-12-31 14:30\".") }
      goal = .value(to)
    case .select: at = try place(v["at"]); goal = .marked(try mark(v))
    case .pick:
      at = try place(v["at"])
      guard let rows = v["rows"] as? [String], (1...50).contains(rows.count), rows.allSatisfy(isName), Set(rows.map(tidy)).count == rows.count else { throw bad("pick takes 1 to 50 names of 1 to \(nameMax) characters, none of them twice.") }
      goal = .rows(rows)
    case .choose:
      let dots = CharacterSet(charactersIn: ".…").union(.whitespacesAndNewlines)
      guard let parts = v["path"] as? [String], (2...6).contains(parts.count), parts.allSatisfy({ isName($0) && !$0.trimmingCharacters(in: dots).isEmpty }) else { throw bad("A menu path has 2 to 6 parts, none of them empty: \"File > Export > PDF…\".") }
      path = parts
    case .window: op = try WindowOp(v)
    case .file: file = try filePath(v["path"])
    case .clear: break // all notifications; Clear.swift
    }
  }
  /// It goes to no place, so it goes to what has the keys.
  var goesToKeys: Bool { at == nil && ![.draw, .choose, .window, .file, .clear].contains(verb) }
  /// What on a row chooses it alone.
  var isPlainClick: Bool { verb == .click && count == 1 && button == .left && hold.isEmpty && ms == nil }
  /// Done by the engine in front too.
  var isControl: Bool { goal != nil || verb == .choose }
  /// A new line in the text presses Enter.
  var pressesEnter: Bool { chord?.isPlainEnter ?? text.unicodeScalars.contains(where: isLineBreak) }
}

private func place(_ v: Any?) throws -> Place {
  if let v = v as? Json {
    if let ref = integer(v["ref"]), ref >= 0 { return .ref(ref) }
    if let px = v["px"] as? [Any], px.count == 2, let x = number(px[0]), let y = number(px[1]), x >= 0, y >= 0 { return .px(x, y) }
  }
  throw bad("A target is an element number or a pixel.")
}

// MARK: hold, repeat and scroll (badHold, badRepeat, badScroll and badNamed in src/desktop/desktop.gate.ts, with the same sentences)

/// The most that one scroll goes, in points.
let scrollMax = 10_000.0

/// How much longer than any other an `act` may take, in ms. What is wrong in it is said later, by `Act`.
func holdingMs(_ message: Json) -> UInt64 {
  guard message["m"] as? String == "act", let act = message["act"] as? Json else { return 0 }
  let all = [(heldMs, act["ms"]), (pauseRange, act["pauseMs"])].compactMap { range, v in integer(v).flatMap { range.contains($0) ? $0 : nil } }
  return UInt64(all.reduce(0, +)) + (isClear(message) ? clearMs : 0)
}

private func within(_ range: ClosedRange<Int>, _ v: Any?, _ message: String) throws -> Int? {
  guard let v else { return nil }
  guard let n = integer(v), range.contains(n) else { throw bad(message) }
  return n
}
private func isSingleLeft(_ v: Json) -> Bool { (v["button"] == nil || v["button"] as? String == MouseButton.left.rawValue) && (v["count"] == nil || integer(v["count"]) == 1) }

private func held(_ names: Any, _ verb: Act.Verb, _ v: Json) throws -> CGEventFlags {
  guard [.click, .drag, .scroll].contains(verb) else { throw bad("--hold works only with click, drag and scroll.") }
  guard let names = names as? [String], names.allSatisfy({ holds[$0] != nil }), Set(names).count == names.count else { throw bad("--hold takes shift, alt, cmd or ctrl, each once.") }
  guard names.isEmpty || !["right", "middle"].contains(v["button"] as? String) else { throw bad("--hold does not work with a right or middle click.") }
  guard !names.contains("ctrl") || verb == .scroll || (verb == .click && isSingleLeft(v) && v["ms"] == nil) else { throw bad("ctrl goes with a plain click or a scroll only: it is a right click.") }
  return CGEventFlags(names.compactMap { holds[$0] })
}

private func wanted(_ v: Any) throws -> Named {
  guard let v = v as? Json, let name = v["name"] as? String, !name.allSatisfy(\.isWhitespace), name.utf16.count <= nameMax else { throw bad("A name has 1 to \(nameMax) characters.") }
  guard v["kind"] == nil || (v["kind"] as? String).flatMap(Kind.init) != nil else { throw bad("Unknown kind: use \(Kind.allCases.map(\.rawValue).joined(separator: ", ")).") }
  _ = try within(1...999, v["nth"], "The number after # is 1 to 999.")
  guard v["starts"] == nil || boolean(v["starts"]) == true else { throw bad("A name's beginning is marked with … at its end.") }
  return try Named(v)
}

// MARK: text and controls (badControl in src/desktop/desktop.controls.ts, with the same sentences)

private let nameMax = 200 // NAME_MAX: UTF-16 units, as the dashboard counts them

/// A name as it is compared: one way of writing each character, no invisible ones, single spaces. "…" becomes "...".
func tidy(_ s: String) -> String {
  let seen = s.precomposedStringWithCompatibilityMapping.unicodeScalars.filter { $0.properties.generalCategory != .format }
  return String(String.UnicodeScalarView(seen)).split(whereSeparator: { $0.isWhitespace }).joined(separator: " ")
}
func isName(_ s: String) -> Bool { !tidy(s).isEmpty && s.utf16.count <= nameMax }

private func mark(_ v: Json) throws -> Mark {
  let ends = v["end"] != nil, end = v["end"] as? String
  guard let text = v["text"] as? String, !text.isEmpty, !ends || end?.isEmpty == false else { throw bad("The text to find is empty.") }
  guard [text, end ?? ""].allSatisfy({ $0.unicodeScalars.count <= textMax }) else { throw bad("The text is longer than \(textMax) characters.") }
  let nth = integer(v["nth"])
  guard v["nth"] == nil || nth.map((1...999).contains) == true else { throw bad("The number after # is 1 to 999.") }
  guard let mode = (v["mode"] as? String).flatMap(Mark.Mode.init) else { throw bad("The mode is mark, before or after.") }
  guard !ends || mode == .mark else { throw bad("An end goes only with marking a text.") }
  return Mark(text: text, end: end, nth: nth, mode: mode)
}

/// Whether a field shows what was typed: nil when that cannot be told, as for "0812-34" after "0812 34" or a field that writes in capitals.
func sameText(_ shown: String?, _ typed: String) -> Bool? {
  guard let shown else { return nil }
  func words(_ s: String) -> String { s.split(whereSeparator: \.isWhitespace).joined(separator: " ") }
  func core(_ s: String) -> String { s.filter { $0.isLetter || $0.isNumber }.lowercased() }
  return words(shown) == words(typed) ? true : core(shown) == core(typed) ? nil : false
}

func isLineBreak(_ u: Unicode.Scalar) -> Bool { [0x0A, 0x0D, 0x2028, 0x2029].contains(u.value) }
/// Control characters and the private codes macOS uses for arrow and function keys would act as keys, not as text.
private func typable(_ u: Unicode.Scalar) -> Bool {
  isLineBreak(u) || u == "\t" || !(u.value < 0x20 || (0x7F...0x9F).contains(u.value) || (0xF700...0xF8FF).contains(u.value))
}

// MARK: keys (the names of parseKeys in src/desktop/desktop.gate.ts)

private let modifiers: [String: CGEventFlags] = [
  "cmd": .maskCommand, "command": .maskCommand, "shift": .maskShift, "alt": .maskAlternate, "option": .maskAlternate, "opt": .maskAlternate,
  "ctrl": .maskControl, "control": .maskControl, "fn": .maskSecondaryFn,
]
private let aliases = ["return": "enter", "escape": "esc", "page_up": "pageup", "page_down": "pagedown", "arrowup": "up", "arrowdown": "down", "arrowleft": "left", "arrowright": "right"]
private let named: [String: Int] = [
  "enter": kVK_Return, "esc": kVK_Escape, "tab": kVK_Tab, "space": kVK_Space, "backspace": kVK_Delete, "delete": kVK_ForwardDelete,
  "up": kVK_UpArrow, "down": kVK_DownArrow, "left": kVK_LeftArrow, "right": kVK_RightArrow, "pageup": kVK_PageUp, "pagedown": kVK_PageDown, "home": kVK_Home, "end": kVK_End,
  "f1": kVK_F1, "f2": kVK_F2, "f3": kVK_F3, "f4": kVK_F4, "f5": kVK_F5, "f6": kVK_F6, "f7": kVK_F7, "f8": kVK_F8, "f9": kVK_F9, "f10": kVK_F10, "f11": kVK_F11, "f12": kVK_F12,
]

func parseChord(_ keys: String) -> Chord? {
  var parts = keys.lowercased().split(separator: "+", omittingEmptySubsequences: false).map { $0.trimmingCharacters(in: .whitespaces) }
  if parts.count > 1 && parts.suffix(2).allSatisfy(\.isEmpty) { parts.removeLast(2); parts.append("+") } // "+" and "shift++": here it is the key itself
  let last = parts.removeLast(), key = aliases[last] ?? last
  var flags: CGEventFlags = []
  for p in parts { guard let f = modifiers[p] else { return nil }; flags.insert(f) }
  if let code = named[key] {
    // A real keyboard sends these with the arrow and function keys; some apps look at them.
    if ["up", "down", "left", "right"].contains(key) { flags.insert([.maskNumericPad, .maskSecondaryFn]) }
    if ["pageup", "pagedown", "home", "end", "delete"].contains(key) || (key.hasPrefix("f") && key.count > 1) { flags.insert(.maskSecondaryFn) }
    return Chord(key: key, code: CGKeyCode(code), flags: flags)
  }
  guard key.count == 1, let c = key.unicodeScalars.first, (0x21...0x7E).contains(c.value), let found = onMain({ layoutKey(key) }) else { return nil }
  if found.shift { flags.insert(.maskShift) }
  return Chord(key: key, code: found.code, flags: flags)
}

func onMain<T>(_ f: () -> T) -> T { Thread.isMainThread ? f() : DispatchQueue.main.sync(execute: f) }

/// Which key gives this character on the owner's keyboard: on a French one "a" sits where "q" is on an English one,
/// and Cmd+Q is not Cmd+A. macOS allows this question on the main thread only.
private func layoutKey(_ char: String) -> (code: CGKeyCode, shift: Bool)? {
  guard let source = TISCopyCurrentASCIICapableKeyboardLayoutInputSource()?.takeRetainedValue(),
        let raw = TISGetInputSourceProperty(source, kTISPropertyUnicodeKeyLayoutData) else { return nil }
  let data = Unmanaged<CFData>.fromOpaque(raw).takeUnretainedValue() as Data
  return data.withUnsafeBytes { bytes in
    guard let layout = bytes.bindMemory(to: UCKeyboardLayout.self).baseAddress else { return nil }
    for shift in [false, true] {
      for code in UInt16(0)..<64 { // letters, digits and signs; the number pad comes after
        var dead: UInt32 = 0, length = 0, out = [UniChar](repeating: 0, count: 4)
        let state = shift ? UInt32(shiftKey >> 8) : 0
        let err = UCKeyTranslate(layout, code, UInt16(kUCKeyActionDown), state, UInt32(LMGetKbdType()), OptionBits(kUCKeyTranslateNoDeadKeysMask), &dead, out.count, &length, &out)
        if err == noErr, length > 0, String(decoding: out[0..<length], as: UTF16.self) == char { return (code, shift) }
      }
    }
    return nil
  }
}
