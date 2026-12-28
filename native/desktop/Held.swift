// The note about a pressed mouse button. It is written before the press, so a helper that is killed in between leaves
// something the next one can act on: it lets go of the button before it does anything else.
import AppKit

struct Held {
  let file: URL
  init(folder: URL) { file = folder.appendingPathComponent("held.json") }

  func write(right: Bool, at p: CGPoint) throws {
    let d = try JSONSerialization.data(withJSONObject: ["button": right ? "right" : "left", "x": p.x, "y": p.y])
    guard FileManager.default.createFile(atPath: file.path, contents: d, attributes: [.posixPermissions: 0o600]) else { throw CocoaError(.fileWriteUnknown) }
  }
  func clear() {
    if unlink(file.path) != 0 && errno != ENOENT { log("held.json could not be deleted (errno \(errno))") }
  }

  /// Lets go of what a killed helper held. Where the pointer is now, so nothing jumps; a note we cannot read counts as both buttons.
  func releaseLeftover(post: (CGEvent) -> Void) {
    guard FileManager.default.fileExists(atPath: file.path) else { return }
    let note = (try? Data(contentsOf: file)).flatMap { try? JSONSerialization.jsonObject(with: $0) } as? Json
    let saved = note.flatMap { n in (n["x"] as? Double).flatMap { x in (n["y"] as? Double).map { CGPoint(x: x, y: $0) } } }
    let at = CGEvent(source: nil)?.location ?? saved ?? .zero
    let name = note?["button"] as? String
    for right in [false, true] where name == nil || (name == "right") == right {
      if let e = mouseEvent(right ? .rightMouseUp : .leftMouseUp, at, right: right, source: nil) { post(e) }
    }
    clear()
    log("released a button that was held when the helper ended")
  }
}
