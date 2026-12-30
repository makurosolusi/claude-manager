import AppKit

// The dashboard's ears outside the browser: global keys and the pill, told over JSON lines (src/server/keys.types.ts).
// No permission is asked for: hot keys need none, and nothing here watches other input.

signal(SIGPIPE, SIG_IGN)  // a dead host ends this through its closed input, with exit 0

let app = NSApplication.shared
app.setActivationPolicy(.accessory)
let keys = Keys()
let sign = Sign()
let lock = Lock { locked in
  keys.locked = locked
  sign.locked = locked
}

func handle(_ line: String) {
  guard let said = (try? JSONSerialization.jsonObject(with: Data(line.utf8))) as? [String: Any] else { return }
  if let entries = said["set"] as? [Any] { keys.set(entries) }
  if let shown = said["sign"] as? [String: Any] { sign.apply(shown) }
}

Thread.detachNewThread {
  while let line = readLine() { DispatchQueue.main.async { handle(line) } }
  DispatchQueue.main.async { exit(0) }  // queued behind the last line; ending frees the keys
}

app.run()
