// The wire: a Unix socket, each frame a 4-byte big-endian length plus UTF-8 JSON (docs/plans/desktop-build-t2081.md, section 3).
import Foundation

typealias Json = [String: Any]
let frameMax = 8 * 1024 * 1024

/// The refusal codes of `Reason` in src/desktop/desktop.types.ts that the helper can give.
enum Reason: String {
  case permission, locked, busy, paused, asking, stopped, changed, secure, never, helper, ambiguous, covered, disabled, away
  case seeFirst = "see-first", badInput = "bad-input", notFound = "not-found", otherApp = "other-app"
}
struct Refused: Error {
  let code: Reason, message: String
  var typed: Int?
  /// Of a search: what was there instead, each `{ kind, name }`, and whether it is about the second place.
  var near: [Json]?, second = false
  /// Of an action: a button went down or a key went out before it ended.
  var began = false
  /// Of `away`: the program's own name.
  var app: String?
  init(_ code: Reason, _ message: String, typed: Int? = nil, near: [Json]? = nil) { self.code = code; self.message = message; self.typed = typed; self.near = near }
}

/// One line to the system log and stderr. Callers pass fixed words only: never a name, title, text or key from the screen.
func log(_ line: String) { NSLog("%@", "desktop helper: \(line)") }

/// Splits a byte stream into frames. A frame that cannot be right ends the connection.
struct FrameReader {
  enum Bad: Error { case size, json }
  private var buffer = Data()
  mutating func add(_ d: Data) throws -> [Json] {
    buffer.append(d)
    var out: [Json] = []
    while buffer.count >= 4 {
      let length = buffer.prefix(4).reduce(0) { $0 << 8 | Int($1) }
      guard length > 0, length <= frameMax else { throw Bad.size }
      guard buffer.count >= 4 + length else { break }
      let body = Data(buffer.dropFirst(4).prefix(length))
      buffer = Data(buffer.dropFirst(4 + length))
      guard let v = (try? JSONSerialization.jsonObject(with: body)) as? Json else { throw Bad.json }
      out.append(v)
    }
    return out
  }
}

func encodeFrame(_ v: Json) -> Data? {
  guard JSONSerialization.isValidJSONObject(v), let body = try? JSONSerialization.data(withJSONObject: v), body.count <= frameMax else { return nil }
  return withUnsafeBytes(of: UInt32(body.count).bigEndian) { Data($0) } + body
}

/// One accepted connection. Reads on its own thread; anything may send.
final class Conn {
  private let fd: Int32, sending = NSLock()
  private var open = true
  init(_ fd: Int32) {
    self.fd = fd
    var on: Int32 = 1, wait = timeval(tv_sec: 2, tv_usec: 0)
    setsockopt(fd, SOL_SOCKET, SO_NOSIGPIPE, &on, socklen_t(MemoryLayout<Int32>.size))
    // A dashboard that stops reading must not hold up the helper.
    setsockopt(fd, SOL_SOCKET, SO_SNDTIMEO, &wait, socklen_t(MemoryLayout<timeval>.size))
  }

  /// Whether it went out whole.
  @discardableResult func send(_ v: Json) -> Bool {
    guard let frame = encodeFrame(v) else { log("a reply could not be encoded"); close(); return false }
    sending.lock(); defer { sending.unlock() }
    guard open else { return false }
    let sent = frame.withUnsafeBytes { raw -> Bool in
      var at = 0
      while at < raw.count {
        let n = write(fd, raw.baseAddress! + at, raw.count - at)
        if n < 0 && errno == EINTR { continue }
        if n <= 0 { return false }
        at += n
      }
      return true
    }
    if !sent { open = false; shutdown(fd, SHUT_RDWR) } // half a frame is useless: end it, the reader then sees the end
    return sent
  }

  /// Ends the connection; the reader notices and frees the descriptor.
  func close() { sending.lock(); open = false; shutdown(fd, SHUT_RDWR); sending.unlock() }

  func read(_ onMessage: @escaping (Json) -> Void, onEnd: @escaping () -> Void) {
    let t = Thread { [self] in
      var reader = FrameReader(), chunk = [UInt8](repeating: 0, count: 65_536)
      reading: while true {
        let n = Darwin.read(fd, &chunk, chunk.count)
        if n < 0 && errno == EINTR { continue }
        if n <= 0 { break }
        do { for v in try reader.add(Data(chunk[0..<n])) { onMessage(v) } } catch { log("closed a connection: bad frame"); break reading }
      }
      close()
      onEnd()
      sending.lock(); Darwin.close(fd); sending.unlock()
    }
    t.qualityOfService = .userInteractive
    t.start()
  }
}

/// The socket launchd made for us (`Sockets.main` of the LaunchAgent); nil when launchd did not start us.
func launchdSocket() -> Int32? {
  var fds = UnsafeMutablePointer<Int32>.allocate(capacity: 1) // replaced by launchd's own list
  var count = 0
  guard launch_activate_socket("main", &fds, &count) == 0, count > 0 else { return nil }
  return fds[0]
}

/// The folder the listening socket lives in: held.json goes beside it.
func socketFolder(_ fd: Int32) -> URL? {
  var a = sockaddr_un(), size = socklen_t(MemoryLayout<sockaddr_un>.size)
  let ok = withUnsafeMutablePointer(to: &a) { $0.withMemoryRebound(to: sockaddr.self, capacity: 1) { getsockname(fd, $0, &size) } }
  guard ok == 0 else { return nil }
  let path = withUnsafeBytes(of: &a.sun_path) { String(decoding: $0.prefix { $0 != 0 }, as: UTF8.self) }
  return path.hasPrefix("/") ? URL(fileURLWithPath: path).deletingLastPathComponent() : nil
}

/// Accepts for ever. A caller that is not the dashboard is closed before a single byte of it is read.
func acceptLoop(_ fd: Int32, allowed: @escaping (Int32) -> Bool, onConn: @escaping (Conn) -> Void) {
  let t = Thread {
    let flags = fcntl(fd, F_GETFL)
    if flags >= 0 { _ = fcntl(fd, F_SETFL, flags & ~O_NONBLOCK) } // wait in accept, never spin
    while true {
      let c = accept(fd, nil, nil)
      if c < 0 {
        if errno == EINTR || errno == ECONNABORTED { continue }
        log("accept failed (errno \(errno))"); exit(1)
      }
      _ = fcntl(c, F_SETFD, FD_CLOEXEC)
      let on = fcntl(c, F_GETFL)
      if on >= 0 { _ = fcntl(c, F_SETFL, on & ~O_NONBLOCK) }
      guard allowed(c) else { log("refused a connection: not the dashboard"); close(c); continue }
      onConn(Conn(c))
    }
  }
  t.start()
}
