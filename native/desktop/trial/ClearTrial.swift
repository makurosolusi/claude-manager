// `clear notifications` on a made-up Notification Center: nothing here reads or touches a real one. Only macOS's own translations are read.
import AppKit

private let alert = "AXNotificationCenterAlert", stack = "AXNotificationCenterAlertStack"

/// Notifications as they were measured: in groups of one window, each with its own actions. A press takes one away, on the made-up clock after a moment.
private final class Bell {
  typealias Node = MadeUpZones.Node
  let mac = MadeUpZones(), list: Node
  /// `waiting`: what slides in when one is gone.
  var actions: [pid_t: [String]] = [:], pressed: [String] = [], waiting: [() -> Void] = [], onPress: () throws -> Void = {}
  var ended: Refused?, stays = false, blank = false
  init() {
    let bell = mac.app(MadeUpZones.bell), window = mac.add(kAXWindowRole, "", mac.whole, in: bell, [kAXSubroleAttribute: kAXSystemDialogSubrole as CFString])
    list = mac.add(kAXScrollAreaRole, "", nil, in: mac.add(kAXGroupRole, "", nil, in: window))
    // Not a notification, although it can be closed.
    actions[key(mac.add(kAXButtonRole, "Close", nil, in: list).el)] = ["AXPress", "Name:Close\nTarget:0x0"]
    bell.more[kAXWindowsAttribute] = [window.el] as CFArray
    var screen = mac.screen
    screen.actions = { [self] in actions[key($0)] ?? [] }
    madeUp = screen
  }
  private func key(_ el: AXUIElement) -> pid_t { var p: pid_t = 0; AXUIElementGetPid(el, &p); return p }
  @discardableResult func add(_ kind: String, _ names: [String], id: String = "") -> Node {
    let n = mac.add(kAXGroupRole, "Secret words", nil, in: list, [kAXSubroleAttribute: kind as CFString, kAXIdentifierAttribute: id as CFString])
    actions[key(n.el)] = ["AXPress"] + names.map { "Name:\($0)\nTarget:0x0\nSelector:(null)" }
    return n
  }
  private func gone(_ el: AXUIElement) {
    list.kids.removeAll { CFEqual($0.el, el) }
    if !waiting.isEmpty { waiting.removeFirst()() }
  }
  var calls: PlaceCalls {
    var c = mac.calls
    c.value = { [self] el, name in blank && name == kAXWindowsAttribute ? nil : mac.screen.value(el, name) }
    c.press = { [self] el, action in
      pressed.append(action)
      if !stays { if TrialClock.now() == nil { gone(el) } else { TrialClock.after(0.12) { [self] in gone(el) } } }
      do { try onPress() } catch { ended = error as? Refused }
      return .success
    }
    return c
  }
  func step(_ languages: [String] = ["en-GB"]) -> Clearing {
    Clearing(calls, actions: BehindCalls.macOS.actions, words: closingWords(notificationWords(), languages: languages)) { [self] in if let ended { throw ended } }
  }
  var left: Int? { (try? step().probe()).flatMap { integer($0["notifications"]) } }
  /// What the pressed actions are called.
  var names: [String] { pressed.map { String($0.dropFirst(5).prefix { $0 != "\n" }) } }
}

/// For the whole program with a pretended Mac: two that go and one that cannot be closed.
func pretendNotifications() {
  let b = Bell()
  b.add(alert, ["Close"]); b.add(stack, ["Clear All"]); b.add(alert, [])
  world.places = b.calls
}

func clearTest() -> Never {
  var out: [String: Bool] = [:]
  TrialClock.start()

  do {
    let b = Bell(), step = b.step()
    for _ in 0..<3 { b.add(alert, ["Close"]) }
    let before = try? step.probe(), e = refusal { try step.run() }, after = try? step.probe()
    out["1 three single ones are closed"] = e == nil && integer(before?["notifications"]) == 3 && step.closed == 3 && integer(after?["notifications"]) == 0 && b.pressed.count == 3
    out["1 the same is judged whichever are there, and no word of them is told"] = before?["hash"] as? String == after?["hash"] as? String && before?["spot"] as? String == after?["spot"] as? String && before != nil && !"\(before!)".contains("Secret")
    out["1 no mouse, no place raised and no program brought to the front"] = b.mac.done.isEmpty
  }
  do {
    let b = Bell(), step = b.step(), one = b.add(stack, ["Close", "Clear All"])
    for _ in 0..<13 { _ = b.mac.add(kAXGroupRole, "", nil, in: one, [kAXSubroleAttribute: alert as CFString]) }
    let first = b.left, e = refusal { try step.run() }
    out["2 a folded stack of 13 goes with one action"] = e == nil && first == 1 && step.closed == 1 && b.left == 0 && b.names == ["Clear All"]
  }
  do {
    let b = Bell(), step = b.step(["id-ID", "en-ID"])
    b.add(alert, ["Tampilkan", "Tutup"]); b.add(stack, ["Tutup", "Bersihkan Semua"]); b.add("AXNotificationCenterBanner", ["Close"])
    let e = refusal { try step.run() }
    out["3 on a Mac in Indonesian the actions are found by macOS's own words, English after them"] = e == nil && step.closed == 3 && b.left == 0 && b.names == ["Tutup", "Bersihkan Semua", "Close"]
    out["3 without macOS's words the English ones are left"] = closingWords([:], languages: ["id"]) == ["Clear All", "Close"] && closingWords(notificationWords(), languages: ["id-ID"]) == ["Bersihkan Semua", "Clear All", "Tutup", "Close"]
  }
  do {
    let b = Bell(), step = b.step()
    b.add(alert, ["Close"]); b.add(alert, ["Reply"]); b.add(stack, ["Clear All"])
    let e = refusal { try step.run() }
    out["4 one without a closing action stays and is counted, the others go"] = e == nil && step.closed == 2 && b.left == 1 && b.pressed.count == 2
  }
  do {
    let b = Bell(), step = b.step(), from = nowNs()
    b.stays = true; b.add(alert, ["Close"])
    let e = refusal { try step.run() }
    out["4 one that stays although it was pressed is not counted as closed, and two rounds are enough"] = e == nil && step.began && step.closed == 0 && b.left == 1 && b.pressed.count == 2 && nowNs() - from < 2_000_000_000
  }
  do {
    let b = Bell(), step = b.step()
    b.waiting = (0..<4).map { _ in { b.add(alert, ["Close"]) } }
    b.add(alert, ["Close"])
    let e = refusal { try step.run() }
    out["1 those that slide in when others go are closed too"] = e == nil && step.closed == 5 && b.left == 0
  }
  do {
    let b = Bell(), step = b.step(), one = b.add(alert, ["Close"], id: "a")
    b.stays = true
    b.onPress = { one.more[kAXIdentifierAttribute] = "b" as CFString; b.onPress = { b.list.kids.removeAll { $0 === one } } }
    let e = refusal { try step.run() }
    out["1 an element used again for the next one counts as two"] = e == nil && step.closed == 2 && b.left == 0
  }
  do {
    let b = Bell(), step = b.step(), from = nowNs()
    func more() { b.waiting = [{ b.add(alert, ["Close"]); more() }] }
    more(); b.add(alert, ["Close"])
    let e = refusal { try step.run() }, took = nowNs() - from
    out["1 it ends after ten seconds while new ones keep coming"] = e == nil && step.closed > 10 && took > 9_000_000_000 && took < 11_000_000_000
  }
  do {
    let b = Bell(), step = b.step(), e = refusal { try step.run() }
    out["5 none there is zero, and nothing is pressed"] = b.left == 0 && e == nil && step.closed == 0 && !step.began && b.pressed.isEmpty
  }
  do {
    let b = Bell(), step = b.step()
    b.add(alert, ["Close"]); b.blank = true
    let unread = refusal { _ = try step.probe() }, run = refusal { try step.run() }
    b.blank = false; b.mac.gone = [MadeUpZones.bell]
    let gone = refusal { _ = try step.probe() }
    out["6 what cannot be read is refused, never told as none"] = [unread, run, gone].allSatisfy { $0?.code == .notFound && $0?.message == "The notifications cannot be read." } && b.pressed.isEmpty
  }
  do {
    let b = Bell(), step = b.step()
    for _ in 0..<3 { b.add(alert, ["Close"]) }
    b.onPress = { if b.pressed.count == 2 { throw Refused(.stopped, "") } }
    let e = refusal { try step.run() }
    out["7 a Stop ends it between two of them"] = e?.code == .stopped && step.began && b.pressed.count == 2
  }
  print(String(decoding: try! JSONSerialization.data(withJSONObject: out, options: .sortedKeys), as: UTF8.self))
  exit(0)
}
