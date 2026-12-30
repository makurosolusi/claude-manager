import Carbon.HIToolbox
import CoreGraphics
import Foundation

/// One JSON line per event; write(2) keeps nothing back. Every value put into a line comes from a fixed list.
func say(_ line: String) {
  let bytes = Array((line + "\n").utf8)
  _ = bytes.withUnsafeBytes { write(STDOUT_FILENO, $0.baseAddress, $0.count) }
}

private let ids: Set<String> = ["dictate", "conversation", "endConversation", "replies"]
private let modifiers: [String: Int] = ["ctrl": controlKey, "alt": optionKey, "shift": shiftKey, "cmd": cmdKey]
/// By position on the keyboard, not by the sign printed on the key: the codes src/shortcuts/shortcuts.chord.ts accepts.
private let codes: [String: Int] = [
  "KeyA": kVK_ANSI_A, "KeyB": kVK_ANSI_B, "KeyC": kVK_ANSI_C, "KeyD": kVK_ANSI_D, "KeyE": kVK_ANSI_E, "KeyF": kVK_ANSI_F,
  "KeyG": kVK_ANSI_G, "KeyH": kVK_ANSI_H, "KeyI": kVK_ANSI_I, "KeyJ": kVK_ANSI_J, "KeyK": kVK_ANSI_K, "KeyL": kVK_ANSI_L,
  "KeyM": kVK_ANSI_M, "KeyN": kVK_ANSI_N, "KeyO": kVK_ANSI_O, "KeyP": kVK_ANSI_P, "KeyQ": kVK_ANSI_Q, "KeyR": kVK_ANSI_R,
  "KeyS": kVK_ANSI_S, "KeyT": kVK_ANSI_T, "KeyU": kVK_ANSI_U, "KeyV": kVK_ANSI_V, "KeyW": kVK_ANSI_W, "KeyX": kVK_ANSI_X,
  "KeyY": kVK_ANSI_Y, "KeyZ": kVK_ANSI_Z,
  "Digit0": kVK_ANSI_0, "Digit1": kVK_ANSI_1, "Digit2": kVK_ANSI_2, "Digit3": kVK_ANSI_3, "Digit4": kVK_ANSI_4,
  "Digit5": kVK_ANSI_5, "Digit6": kVK_ANSI_6, "Digit7": kVK_ANSI_7, "Digit8": kVK_ANSI_8, "Digit9": kVK_ANSI_9,
  "Backslash": kVK_ANSI_Backslash, "Comma": kVK_ANSI_Comma, "Period": kVK_ANSI_Period, "Slash": kVK_ANSI_Slash,
  "Semicolon": kVK_ANSI_Semicolon, "Quote": kVK_ANSI_Quote, "BracketLeft": kVK_ANSI_LeftBracket,
  "BracketRight": kVK_ANSI_RightBracket, "Minus": kVK_ANSI_Minus, "Equal": kVK_ANSI_Equal, "Backquote": kVK_ANSI_Grave,
]

/// macOS's own shortcuts still register without an error, so they are asked for first.
private func usedBySystem(code: Int, mods: Int) -> Bool {
  var list: Unmanaged<CFArray>?
  guard CopySymbolicHotKeys(&list) == noErr, let entries = list?.takeRetainedValue() as? [[String: Any]] else { return false }
  let all = controlKey | optionKey | shiftKey | cmdKey
  return entries.contains { entry in
    entry[kHISymbolicHotKeyEnabled as String] as? Bool == true
      && entry[kHISymbolicHotKeyCode as String] as? Int == code
      && (entry[kHISymbolicHotKeyModifiers as String] as? Int).map { $0 & all } == mods
  }
}

final class Keys {
  private struct Key { let id: String; let code: Int; let ref: EventHotKeyRef }
  private struct Held { let key: Key; var readDown: Bool }
  private struct Wish { let id: String; let name: String; let code: Int; let names: [String]; let mods: Int }
  private struct Refused { let wish: Wish; var why: String }

  var locked = false { didSet { if locked { held = [:]; watch() } } }  // forgotten: no release is sent from a locked screen
  private var registered: [UInt32: Key] = [:]
  private var held: [UInt32: Held] = [:]
  private var serial: UInt32 = 0  // never reused, so a late event of an old key cannot name a new one
  private var timer: Timer?
  private var refused: [Refused] = []
  private var retry: Timer?  // runs only while something is refused

  init() {
    var specs = [kEventHotKeyPressed, kEventHotKeyReleased].map { EventTypeSpec(eventClass: OSType(kEventClassKeyboard), eventKind: UInt32($0)) }
    InstallEventHandler(GetEventDispatcherTarget(), { _, event, me in
      var hot = EventHotKeyID()
      GetEventParameter(event, EventParamName(kEventParamDirectObject), EventParamType(typeEventHotKeyID), nil, MemoryLayout<EventHotKeyID>.size, nil, &hot)
      let keys = Unmanaged<Keys>.fromOpaque(me!).takeUnretainedValue()
      if GetEventKind(event) == UInt32(kEventHotKeyPressed) { keys.press(hot.id) } else { keys.release(hot.id) }
      return noErr
    }, specs.count, &specs, Unmanaged.passUnretained(self).toOpaque(), nil)
  }

  /// Replaces every key. An entry with an unknown id, code or modifier is left out.
  func set(_ entries: [Any]) {
    for number in Array(held.keys) { release(number) }
    for key in registered.values { UnregisterEventHotKey(key.ref) }
    registered = [:]
    refused = []
    for case let entry as [String: Any] in entries {
      guard let id = entry["id"] as? String, ids.contains(id), let name = entry["code"] as? String, let code = codes[name],
        let names = entry["mods"] as? [String], names.allSatisfy({ modifiers[$0] != nil })
      else { continue }
      let wish = Wish(id: id, name: name, code: code, names: names, mods: names.reduce(0) { $0 | modifiers[$1]! })
      if let why = register(wish) { refused.append(Refused(wish: wish, why: why)); sayTaken(wish, why) }
    }
    retry?.invalidate()
    retry = nil
    if refused.isEmpty { return }
    let next = Timer(timeInterval: 5, repeats: true) { [unowned self] _ in tryRefused() }
    RunLoop.main.add(next, forMode: .common)
    retry = next
  }

  /// Takes one key and leaves the others as they are. Nil when it is held now, else why not.
  private func register(_ wish: Wish) -> String? {
    if usedBySystem(code: wish.code, mods: wish.mods) { return "system" }
    serial += 1
    var ref: EventHotKeyRef?
    let status = RegisterEventHotKey(UInt32(wish.code), UInt32(wish.mods), EventHotKeyID(signature: 0x434D4B59, id: serial), GetEventDispatcherTarget(), OptionBits(kEventHotKeyExclusive), &ref)
    guard status == noErr, let ref else { return "app" }
    registered[serial] = Key(id: wish.id, code: wish.code, ref: ref)
    return nil
  }

  /// macOS does not say when another app lets a key go. Only the refused ones are tried: a new `set` would end a key that is held.
  private func tryRefused() {
    refused = refused.compactMap { one in
      guard let why = register(one.wish) else { say("{\"ev\":\"free\",\"id\":\"\(one.wish.id)\"}"); return nil }
      if why != one.why { sayTaken(one.wish, why) }
      return Refused(wish: one.wish, why: why)
    }
    if refused.isEmpty { retry?.invalidate(); retry = nil }
  }

  /// With the key itself: the host may have sent other keys before it reads this line.
  private func sayTaken(_ wish: Wish, _ why: String) {
    let mods = wish.names.map { "\"\($0)\"" }.joined(separator: ",")
    say("{\"ev\":\"taken\",\"id\":\"\(wish.id)\",\"code\":\"\(wish.name)\",\"mods\":[\(mods)],\"why\":\"\(why)\"}")
  }

  private func isDown(_ key: Key) -> Bool { CGEventSource.keyState(.combinedSessionState, key: CGKeyCode(key.code)) }

  /// macOS sends one press per real press, so a second one means that the release between them was lost.
  private func press(_ number: UInt32) {
    guard !locked, let key = registered[number] else { return }
    release(number)
    held[number] = Held(key: key, readDown: isDown(key))  // read now: a short tap is over before the first turn of the timer
    say("{\"ev\":\"key\",\"id\":\"\(key.id)\",\"down\":true}")
    watch()
  }

  private func release(_ number: UInt32) {
    guard let gone = held.removeValue(forKey: number) else { return }
    say("{\"ev\":\"key\",\"id\":\"\(gone.key.id)\",\"down\":false}")
    watch()
  }

  /// macOS can lose a release, so a held key is also read. A key that never reads as down is left to its release event.
  private func watch() {
    if held.isEmpty { timer?.invalidate(); timer = nil; return }
    if timer != nil { return }
    let next = Timer(timeInterval: 0.1, repeats: true) { [unowned self] _ in
      for (number, one) in held {
        if isDown(one.key) { held[number]?.readDown = true }
        else if one.readDown { release(number) }
      }
    }
    RunLoop.main.add(next, forMode: .common)
    timer = next
  }
}
