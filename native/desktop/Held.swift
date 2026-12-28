// The note about a pressed mouse button. It is written before the press, so a helper that is killed in between leaves
// something the next one can act on: it lets go of the button before it does anything else.
import AppKit

struct Held {
  let file: URL
  init(folder: URL) { file = folder.appendingPathComponent("held.json") }

  /// `p` is where the button goes down: of a drag, its start.
  func write(right: Bool, at p: CGPoint, drag: Bool) throws {
    let d = try JSONSerialization.data(withJSONObject: ["button": right ? "right" : "left", "x": p.x, "y": p.y, "drag": drag])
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

  /// Lets go of what a killed helper held: a drag at its start, a click where the pointer is now, so nothing jumps.
  /// A note we cannot read counts as both buttons.
  func releaseLeftover(post: (CGEvent) -> Void) {
    var s = stat()
    guard lstat(file.path, &s) == 0 else { return }
    let note = read(), name = note?["button"] as? String
    let saved = number(note?["x"]).flatMap { x in number(note?["y"]).map { CGPoint(x: x, y: $0) } }
    let start = boolean(note?["drag"]) == true && name == "left" ? saved : nil, at = start ?? CGEvent(source: nil)?.location ?? saved ?? .zero
    if let start, let e = mouseEvent(.leftMouseDragged, start, source: nil) { post(e) }
    for right in [false, true] where name == nil || (name == "right") == right {
      if let e = mouseEvent(right ? .rightMouseUp : .leftMouseUp, at, right: right, source: nil) { post(e) }
    }
    clear()
    log("released a button that was held when the helper ended")
  }
}
