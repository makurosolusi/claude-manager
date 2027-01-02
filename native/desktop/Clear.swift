// `clear notifications`: closes what macOS shows on the right of the screen, each by its own action. Nothing is brought to the front, no pointer
// moves and no text of a notification is read. What macOS asks the owner for a permission with is of another program, so it is never reached here.
import AppKit

/// How long the whole step may take (CLEAR_MS in src/server/desktop.step.ts), and how long one round waits for the list to change.
let clearMs: UInt64 = 10_000
private let changesMs: UInt64 = 500
/// Single ones and stacks, as alerts and as banners.
private let kinds = ["AXNotificationCenterAlert", "AXNotificationCenterBanner"], anyKind = "AXNotificationCenter"
private let mostLooked = 1_500

func isClear(_ message: Json) -> Bool { (message["act"] as? Json)?["verb"] as? String == Act.Verb.clear.rawValue }

/// The names of the closing action, the best first: all of a stack before a single one, and the language of the Mac before English.
/// `table`: macOS's own translations, by language.
func closingWords(_ table: [String: Any], languages: [String]) -> [String] {
  let code = Bundle.preferredLocalizations(from: table.keys.sorted(), forPreferences: languages).first
  let own = code.flatMap { table[$0] as? [String: Any] } ?? [:]
  return ["Clear All", "Close"].flatMap { [own[$0] as? String, $0].compactMap { $0 } }
}
func notificationWords() -> [String: Any] {
  NSDictionary(contentsOfFile: "/System/Library/CoreServices/NotificationCenter.app/Contents/Resources/Localizable.loctable") as? [String: Any] ?? [:]
}

final class Clearing {
  private let calls: PlaceCalls, actions: (AXUIElement) -> [String]?, words: [String], check: () throws -> Void
  /// Something was pressed, and how many are gone since then. A stack counts as one.
  private(set) var began = false, closed = 0
  init(_ calls: PlaceCalls, actions: @escaping (AXUIElement) -> [String]?, words: [String], check: @escaping () throws -> Void) {
    self.calls = calls; self.actions = actions; self.words = words.map { tidy($0).lowercased() }; self.check = check
  }

  /// One notification or stack. macOS can use an element again for the next one; then its identifier is another.
  private struct One {
    let el: AXUIElement, id: String, action: String?
    func isIn(_ all: [One]) -> Bool { all.contains { CFEqual($0.el, el) && $0.id == id } }
  }

  /// `Probe` in src/desktop/desktop.types.ts. It is the same whichever are there, so a yes holds while new ones come.
  func probe() throws -> Json {
    let count = try there().count, id = Zone.notifications.bundleId
    guard let app = calls.running().first(where: { $0.bundleId == id }) else { throw notReadable }
    return ["hash": "clear-notifications", "spot": "clear-notifications", "pid": Int(app.pid), "app": app.app, "bundleId": id, "title": "", "notifications": count,
            "target": ["role": kAXGroupRole, "subrole": "", "name": "", "help": "", "row": [String](), "context": [String](), "secure": false, "trash": false] as Json]
  }

  /// Presses until none is left, two rounds changed nothing, or the time is over. More may come in than were there at first.
  func run() throws {
    let end = nowNs() + clearMs * 1_000_000
    var all = try there(), waiting: [One] = [], still = 0
    while nowNs() < end, still < (all.isEmpty ? 1 : 2) {
      for one in all {
        guard let action = one.action, nowNs() < end else { continue }
        try check()
        began = true
        _ = calls.press(one.el, action) // whatever it answers: what counts is whether it is gone
        if !one.isIn(waiting) { waiting.append(one) }
      }
      let before = all, until = min(end, nowNs() + changesMs * 1_000_000)
      repeat {
        try pause(50, check)
        // While the last one goes the list can be unreadable for a moment.
        guard let now = try? there() else { continue }
        all = now
        let left = waiting.filter { $0.isIn(now) }
        closed += waiting.count - left.count; waiting = left
      } while nowNs() < until && (!waiting.isEmpty || isSame(all, before))
      still = isSame(all, before) ? still + 1 : 0
    }
  }
  private func isSame(_ a: [One], _ b: [One]) -> Bool { a.count == b.count && a.allSatisfy { $0.isIn(b) } }

  /// Those there now. Never an empty list when they could not be read.
  private func there() throws -> [One] {
    do {
      return try answered {
        let on = try Zone.notifications.on(calls)
        var looked = 0
        func under(_ el: AXUIElement) throws -> [One] {
          looked += 1
          guard looked <= mostLooked else { throw notReadable }
          let kind = calls.value(el, kAXSubroleAttribute) as? String ?? "", action = kind.hasPrefix(anyKind) ? closing(el) : nil
          let one = One(el: el, id: calls.value(el, kAXIdentifierAttribute) as? String ?? "", action: action)
          if action != nil { return [one] }
          let inside = try axElements(calls.value(el, kAXChildrenAttribute)).flatMap(under)
          return inside.isEmpty && kinds.contains(where: kind.hasPrefix) ? [one] : inside
        }
        return try Front(nil, on, calls).parts(calls).all.flatMap(under)
      }
    } catch is Refused { throw notReadable }
  }

  /// The raw name of an action is "Name:Close", then lines that say whose it is.
  private func closing(_ el: AXUIElement) -> String? {
    let named = (actions(el) ?? []).compactMap { raw in
      raw.hasPrefix("Name:") ? (raw: raw, name: tidy(String(raw.dropFirst(5).prefix { !$0.isNewline })).lowercased()) : nil
    }
    return words.lazy.compactMap { word in named.first { $0.name == word }?.raw }.first
  }
}
