// One action as the dashboard sends it (`Act` in src/desktop/desktop.types.ts), checked field by field before anything looks at the screen.
import AppKit
import Carbon.HIToolbox

let textMax = 2_000 // TEXT_MAX: Unicode code points, as the dashboard counts them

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
}

struct Act {
  enum Verb: String { case click, drag, scroll, type, key, hover, fill, draw, set, select, pick, choose }
  let verb: Verb, snap: String, raw: Json
  /// Of `set`, `select` and `pick`: what is to be read back after it.
  var goal: Goal?
  /// Of a `choose`: the menu, its submenus and the item.
  var path: [String] = []
  /// `hold`: on the mouse events only. No key goes down, so none can stay down.
  var at: Place?, to: Place?, right = false, count = 1, hold: CGEventFlags = [], dx = 0.0, dy = 0.0, text = "", chord: Chord?
  /// Of a `draw`, as sent: points from the top left corner of `at`, or pixels of the picture.
  var lines: [[CGPoint]] = []

  init(_ v: Any?) throws {
    guard let v = v as? Json, let verb = (v["verb"] as? String).flatMap(Verb.init) else { throw bad("The action is missing or unknown.") }
    guard let snap = v["snap"] as? String, !snap.isEmpty else { throw bad("The action has no snap.") }
    self.verb = verb; self.snap = snap; raw = v
    if let names = v["hold"] {
      let keys: [String: CGEventFlags] = ["shift": .maskShift, "alt": .maskAlternate, "cmd": .maskCommand] // Ctrl would make it a right click
      guard verb == .click || verb == .drag, let names = names as? [String], names.allSatisfy({ keys[$0] != nil }) else { throw bad("Only shift, alt and cmd can be held, during a click or a drag.") }
      hold = CGEventFlags(names.compactMap { keys[$0] })
    }
    switch verb {
    case .hover: at = try place(v["at"])
    case .click:
      at = try place(v["at"])
      switch v["button"] as? String { case "right": right = true; case "left": break; default: if v["button"] != nil { throw bad("The button is left or right.") } }
      if v["count"] != nil { guard let n = integer(v["count"]), n == 1 || n == 2 else { throw bad("The click count is 1 or 2.") }; count = n }
    case .draw:
      if v["at"] != nil { at = try place(v["at"]) }
      lines = try strokes(v["strokes"])
    case .drag: at = try place(v["at"]); to = try place(v["to"])
    case .scroll:
      at = try place(v["at"])
      guard let x = number(v["dx"]), let y = number(v["dy"]), abs(x) <= 10_000, abs(y) <= 10_000 else { throw bad("Scrolling needs dx and dy, 10000 at most.") }
      dx = x; dy = y
    case .type, .fill:
      if verb == .fill { at = try place(v["at"]) }
      guard let t = v["text"] as? String, !t.isEmpty || verb == .fill else { throw bad("The text to type is empty.") }
      guard verb == .type || !t.contains("\t") else { throw bad("A Tab would leave the field.") }
      guard t.unicodeScalars.count <= textMax else { throw bad("The text is longer than \(textMax) characters.") }
      guard t.unicodeScalars.allSatisfy(typable) else { throw bad("The text has control characters that cannot be typed.") }
      text = t
    case .key:
      guard let k = v["keys"] as? String, let c = parseChord(k) else { throw bad("Unknown key.") }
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
    }
  }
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

// MARK: text and controls (badControl in src/desktop/desktop.controls.ts, with the same sentences)

private let nameMax = 200 // NAME_MAX: UTF-16 units, as the dashboard counts them

/// A name as it is compared: one way of writing each character, no invisible ones, single spaces. "…" becomes "...".
func tidy(_ s: String) -> String {
  let seen = s.precomposedStringWithCompatibilityMapping.unicodeScalars.filter { $0.properties.generalCategory != .format }
  return String(String.UnicodeScalarView(seen)).split(whereSeparator: { $0.isWhitespace }).joined(separator: " ")
}
private func isName(_ s: String) -> Bool { !tidy(s).isEmpty && s.utf16.count <= nameMax }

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
