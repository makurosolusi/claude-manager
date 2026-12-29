// The note about the one button or key that is held down. It is written before the press, so a helper that is killed in between leaves
// something the next one can act on: it lets go before it does anything else.
import AppKit
import Carbon.HIToolbox

enum MouseButton: String, CaseIterable {
  case left, right, middle
  var down: CGEventType { self == .left ? .leftMouseDown : self == .right ? .rightMouseDown : .otherMouseDown }
  var up: CGEventType { self == .left ? .leftMouseUp : self == .right ? .rightMouseUp : .otherMouseUp }
  var number: CGMouseButton { self == .left ? .left : self == .right ? .right : .center }
}

/// What `hold` may name.
let holds: [String: CGEventFlags] = ["shift": .maskShift, "alt": .maskAlternate, "cmd": .maskCommand, "ctrl": .maskControl]
private let modifierKeys = [kVK_Shift, kVK_RightShift, kVK_Control, kVK_RightControl, kVK_Option, kVK_RightOption, kVK_Command, kVK_RightCommand]

/// What is held down. `at`: where the button went down; `flags`: the modifiers its events carry.
enum Down {
  case button(MouseButton, at: CGPoint, drag: Bool, flags: CGEventFlags), key(CGKeyCode, flags: CGEventFlags)

  fileprivate var note: Json {
    switch self {
    case let .button(button, p, drag, flags): return ["button": button.rawValue, "x": p.x, "y": p.y, "drag": drag, "hold": holds.filter { flags.contains($0.value) }.keys.sorted()]
    case let .key(code, flags): return ["key": Int(code), "flags": NSNumber(value: flags.rawValue)]
    }
  }
  /// Nil when the note does not say what is held. An older helper wrote `right` instead of the name of the button.
  fileprivate init?(_ note: Json?) {
    guard let note else { return nil }
    if let code = integer(note["key"]).flatMap(CGKeyCode.init(exactly:)) { self = .key(code, flags: []); return }
    let button = note["button"] == nil ? boolean(note["right"]).map { $0 ? .right : .left } : (note["button"] as? String).flatMap(MouseButton.init)
    guard let button, let x = number(note["x"]), let y = number(note["y"]) else { return nil }
    self = .button(button, at: CGPoint(x: x, y: y), drag: boolean(note["drag"]) == true, flags: [])
  }
}

struct Held {
  let file: URL
  init(folder: URL) { file = folder.appendingPathComponent("held.json") }

  func write(_ down: Down) throws {
    let d = try JSONSerialization.data(withJSONObject: down.note)
    clear()
    // A new file only: never into something another program put there.
    let fd = open(file.path, O_WRONLY | O_CREAT | O_EXCL | O_NOFOLLOW, 0o600)
    guard fd >= 0 else { throw POSIXError(.init(rawValue: errno) ?? .EIO) }
    defer { close(fd) }
    guard d.withUnsafeBytes({ Darwin.write(fd, $0.baseAddress, $0.count) }) == d.count else { throw POSIXError(.EIO) }
  }
  /// Nil when it is no plain file, too large or unreadable. Never waits, as reading a pipe would.
  private func read() -> Json? {
    let fd = open(file.path, O_RDONLY | O_NOFOLLOW | O_NONBLOCK)
    guard fd >= 0 else { return nil }
    defer { close(fd) }
    var s = stat(), buffer = [UInt8](repeating: 0, count: 4096)
    guard fstat(fd, &s) == 0, s.st_mode & S_IFMT == S_IFREG, s.st_size <= buffer.count else { return nil }
    let n = Darwin.read(fd, &buffer, buffer.count)
    return n > 0 ? (try? JSONSerialization.jsonObject(with: Data(buffer[0..<n]))) as? Json : nil
  }
  func clear() {
    if unlink(file.path) != 0 && errno != ENOENT { log("held.json could not be deleted (errno \(errno))") }
  }

  /// Lets go of what a killed helper held, without modifiers: a drag at its start, a click where the pointer is now, so nothing jumps.
  /// A note we cannot read counts as every button and every modifier key.
  func releaseLeftover(post: (CGEvent) -> Void) {
    var s = stat()
    guard lstat(file.path, &s) == 0 else { return }
    let here = CGEvent(source: nil)?.location
    func up(_ button: MouseButton, _ p: CGPoint) { if let e = mouseEvent(button.up, p, button, source: nil) { post(e) } }
    func up(_ code: CGKeyCode) { if let e = keyEvent(code, down: false, source: nil) { post(e) } }
    switch Down(read()) {
    case let .button(button, start, drag, _)?:
      if drag, let e = dragEvent(start, by: here.map { (Int((start.x - $0.x).rounded()), Int((start.y - $0.y).rounded())) } ?? (0, 0), source: nil) { post(e) }
      up(button, drag ? start : here ?? start)
    case let .key(code, _)?: up(code)
    case nil:
      for button in MouseButton.allCases { up(button, here ?? .zero) }
      for code in modifierKeys { up(CGKeyCode(code)) }
    }
    clear()
    log("released what was held when the helper ended")
  }
}
