// The badges of a made-up Dock. The real reader asks it, and nothing here reads the owner's.
import AppKit

final class MadeUpDock {
  static let dock: pid_t = 4_500_000
  private static let base: pid_t = 35_000_000
  private var told: [AXUIElement: [String: (error: AXError, value: AnyObject?)]] = [:], items: [AXUIElement] = [], next: pid_t = 0
  private let root = AXUIElementCreateApplication(MadeUpDock.dock)
  var running: [(app: Running, at: URL?)] = [(Running(pid: dock, app: "Dock", bundleId: Zone.dock.bundleId), nil)]
  var categories: [pid_t: String] = [:], onDisk: [String: String] = [:], categoryAsked: [pid_t] = [], trusted = true

  init() {
    let list = element([kAXRoleAttribute: kAXListRole as CFString])
    told[root] = [:]
    set(root, kAXChildrenAttribute, [element([kAXRoleAttribute: kAXMenuRole as CFString]), list] as CFArray)
    lists = list
  }
  private var lists: AXUIElement!
  private func element(_ values: [String: AnyObject]) -> AXUIElement {
    next += 1
    let el = AXUIElementCreateApplication(Self.base + next)
    told[el] = values.mapValues { (.success, $0) }
    return el
  }
  func set(_ el: AXUIElement, _ name: String, _ value: AnyObject?, _ error: AXError = .success) { told[el]![name] = (error, value) }
  /// An attribute of the Dock itself or of its list does not answer.
  func fail(_ name: String, ofList: Bool, _ error: AXError?) {
    let el: AXUIElement = ofList ? lists : root
    if let error { was = told[el]![name]; told[el]![name] = (error, nil) } else { told[el]![name] = was }
  }
  private var was: (error: AXError, value: AnyObject?)?

  /// An icon in the Dock. `badge` nil: "no value", as macOS answers for a program without one.
  @discardableResult func icon(_ title: String, _ path: String, badge: String? = nil, _ subrole: String = kAXApplicationDockItemSubrole) -> AXUIElement {
    let el = element([kAXRoleAttribute: dockItemRole as CFString, kAXSubroleAttribute: subrole as CFString, kAXTitleAttribute: title as CFString, kAXURLAttribute: URL(fileURLWithPath: path, isDirectory: true) as CFURL])
    set(el, "AXStatusLabel", badge.map { $0 as CFString }, badge == nil ? .noValue : .success)
    items.append(el); set(lists, kAXChildrenAttribute, items as CFArray)
    return el
  }
  /// Its pid.
  @discardableResult func runs(_ name: String, _ id: String, _ path: String?, _ category: String? = nil) -> pid_t {
    let pid = Self.dock + pid_t(running.count)
    running.append((Running(pid: pid, app: name, bundleId: id), path.map { URL(fileURLWithPath: $0, isDirectory: true) }))
    categories[pid] = category
    return pid
  }
  var calls: BadgeCalls {
    var c = BadgeCalls()
    c.trusted = { [self] in trusted }
    c.running = { [self] in running }
    c.read = { [self] in told[$0]?[$1] ?? (.attributeUnsupported, nil) }
    c.places.category = { [self] in categoryAsked.append($0); return categories[$0] }
    c.places.onDisk = { [self] in OnDisk(folder: false, app: "", bundleId: onDisk[$0.path] ?? "", file: "") }
    return c
  }
}

func badgeTest() -> Never {
  var out: [String: Bool] = [:]
  let social = "public.app-category.social-networking", mac = MadeUpDock()
  func look() -> (apps: [Json], unread: [String])? {
    guard let v = try? badges(mac.calls), let apps = v["apps"] as? [Json], let unread = v["unread"] as? [String] else { return nil }
    return (apps, unread)
  }
  func app(_ id: String) -> Json? { look()?.apps.first { $0["id"] as? String == id } }
  func badge(_ id: String) -> String? { app(id)?["badge"] as? String }
  func isUnread(_ id: String) -> Bool { look().map { v in v.unread == [id] && !v.apps.contains { $0["id"] as? String == id } && !v.apps.isEmpty } == true }

  mac.runs("Chat", "com.example.chat", "/Applications/Chat.app", social); let chat = mac.icon("Chat Web", "/Applications/Chat.app", badge: "3")
  mac.runs("Notes", "com.example.notes", "/Applications/Notes.app", "public.app-category.productivity"); let notes = mac.icon("Notes", "/Applications/Notes.app")
  out["1 a running program with a badge: its text, id, name in the Dock and category"] = app("com.example.chat").map { NSDictionary(dictionary: $0) == ["id": "com.example.chat", "name": "Chat Web", "badge": "3", "social": true] } == true
  out["2 a running program without a badge has an empty one, and nothing is unread"] = app("com.example.notes").map { NSDictionary(dictionary: $0) == ["id": "com.example.notes", "name": "Notes", "badge": "", "social": false] } == true && look()?.unread == []
  mac.set(notes, "AXStatusLabel", nil, .attributeUnsupported)
  out["2 the same where the Dock does not know the attribute"] = badge("com.example.notes") == "" && look()?.unread == []
  mac.set(notes, "AXStatusLabel", "" as CFString)
  out["2 the same where the text is empty"] = badge("com.example.notes") == "" && look()?.unread == []

  func shown(_ text: String) -> String? { mac.set(chat, "AXStatusLabel", text as CFString); defer { mac.set(chat, "AXStatusLabel", "3" as CFString) }; return badge("com.example.chat") }
  out["3 a badge that is no number is passed on"] = shown("•") == "•" && shown("99+") == "99+"
  out["3 a long one is cut to 32 characters, and control characters are cleaned"] = shown(String(repeating: "9", count: 90)) == String(repeating: "9", count: 32) && shown("1\n2\u{202E}\u{7}") == "1 2"
  mac.set(chat, "AXStatusLabel", " " as CFString)
  out["3 a badge that shows nothing is not told as none"] = isUnread("com.example.chat")
  mac.set(chat, "AXStatusLabel", 3 as CFNumber)
  out["3 nor is one that is no text"] = isUnread("com.example.chat")
  mac.set(chat, "AXStatusLabel", "3" as CFString)

  mac.icon("Asleep", "/Applications/Asleep.app", badge: "7"); mac.onDisk["/Applications/Asleep.app"] = "com.example.asleep"
  mac.icon("Papers", "/Applications/Notes.app", badge: "8", "AXFolderDockItem"); mac.icon("Trash", "/Applications/Notes.app", badge: "8", "AXTrashDockItem"); mac.icon("Letter", "/Applications/Notes.app", badge: "8", kAXMinimizedWindowDockItemSubrole)
  out["4 a program that does not run is not listed, nor a folder, the Trash or a window put away"] = look()?.apps.compactMap { $0["id"] as? String } == ["com.example.chat", "com.example.notes"] && look()?.unread == [] && badge("com.example.notes") == ""

  mac.runs("Browser", "com.example.browser", "/System/Cryptexes/Browser.app"); mac.onDisk["/Applications/Browser.app"] = "com.example.browser"
  let first = mac.icon("Browser", "/Applications/Browser.app"), second = mac.icon("Browser", "/System/Cryptexes/Browser.app", badge: "5")
  out["5 one that is in the Dock twice is listed once, with the badge that one of them has"] = look()?.apps.filter { $0["id"] as? String == "com.example.browser" }.count == 1 && badge("com.example.browser") == "5"
  mac.set(first, "AXStatusLabel", nil, .cannotComplete)
  out["5 the other one may fail then"] = badge("com.example.browser") == "5" && look()?.unread == []
  mac.set(second, "AXStatusLabel", nil, .noValue)
  out["5 but none is only said when both say so"] = isUnread("com.example.browser")
  mac.set(first, "AXStatusLabel", "6" as CFString)
  out["1 one that the Dock has elsewhere than macOS is known by its id"] = badge("com.example.browser") == "6"

  out["6 whatever error an item gives: it is left out and named, and the others are there"] = [AXError.cannotComplete, .failure, .invalidUIElement, .notImplemented, .illegalArgument].allSatisfy { e in
    mac.set(chat, "AXStatusLabel", nil, e); defer { mac.set(chat, "AXStatusLabel", "3" as CFString) }
    return isUnread("com.example.chat") && badge("com.example.notes") == ""
  }
  mac.set(chat, "AXStatusLabel", nil)
  out["6 an answer without a value is none either"] = isUnread("com.example.chat")
  mac.set(chat, "AXStatusLabel", "3" as CFString); mac.set(chat, kAXTitleAttribute, nil, .cannotComplete)
  out["6 the same when its name does not come"] = isUnread("com.example.chat")
  mac.set(chat, kAXTitleAttribute, "Chat Web" as CFString)

  func whole() -> Refused? { refusal { _ = try badges(mac.calls) } }
  out["7 a Dock that does not answer is an error, whichever part of it"] = [(kAXChildrenAttribute, false), (kAXChildrenAttribute, true), (kAXRoleAttribute, true)].allSatisfy { name, ofList in
    [AXError.cannotComplete, .noValue, .invalidUIElement].allSatisfy { e in mac.fail(name, ofList: ofList, e); defer { mac.fail(name, ofList: ofList, nil) }; return whole()?.code == .helper }
  }
  out["7 so is an item nobody can name"] = [kAXSubroleAttribute, kAXURLAttribute].allSatisfy { name in
    let was = mac.calls.read(notes, name).value
    mac.set(notes, name, nil, .cannotComplete); defer { mac.set(notes, name, was) }
    return whole()?.code == .helper
  }
  mac.fail(kAXChildrenAttribute, ofList: false, .apiDisabled)
  let off = whole()
  mac.fail(kAXChildrenAttribute, ofList: false, nil); mac.set(chat, "AXStatusLabel", nil, .apiDisabled)
  let offMeanwhile = whole()
  mac.set(chat, "AXStatusLabel", "3" as CFString); mac.trusted = false
  let untrusted = whole()
  mac.trusted = true
  out["8 Accessibility is off when macOS or the Dock says so, also halfway"] = [off, offMeanwhile, untrusted].allSatisfy { $0?.code == .permission && $0?.message == "Accessibility is off." }
  let all = mac.running
  mac.running.removeFirst()
  let gone = whole()
  mac.running = []
  out["7 without a Dock, or when macOS does not say what runs, there is no list"] = gone?.code == .notFound && whole()?.code == .helper
  mac.running = all
  out["7 and all is back afterwards"] = badge("com.example.chat") == "3"

  mac.runs("Safe", "com.bitwarden.desktop", "/Applications/Safe.app"); let safe = mac.icon("Safe", "/Applications/Safe.app", badge: "1")
  mac.runs("Vault", "com.example.vault", "/Applications/Vault.app"); mac.icon("1Password", "/Applications/Vault.app", badge: "1")
  func isSilent() -> Bool { look().map { v in v.unread.isEmpty && !v.apps.contains { ["com.bitwarden.desktop", "com.example.vault"].contains($0["id"] as? String) } } == true }
  let read = isSilent()
  mac.set(safe, "AXStatusLabel", nil, .cannotComplete)
  out["a password manager is told nowhere, also when it was not read"] = read && isSilent()

  let home = NSHomeDirectory() + "/Downloads/New.app", new = mac.runs("New", "com.example.new", home, social)
  mac.icon("New", home, badge: "2"); mac.categoryAsked = []
  out["nothing is looked up in a folder where macOS would ask the owner for access"] = badge("com.example.new") == "2" && app("com.example.new")?["social"] as? Bool == false && !mac.categoryAsked.contains(new) && !mac.categoryAsked.isEmpty

  print(String(decoding: try! JSONSerialization.data(withJSONObject: out, options: .sortedKeys), as: UTF8.self))
  exit(0)
}

/// For the pretended Mac of `trialServe`: one program with a badge. `dock-waits`: it does not answer before the flag goes; `dock-asked` says that it was asked.
/// `dock-silent`: it does not answer in time.
func pretendDock(_ folder: URL, _ flag: @escaping (String) -> Bool) {
  let mac = MadeUpDock()
  mac.runs("Chat", "com.example.chat", "/Applications/Chat.app"); mac.icon("Chat", "/Applications/Chat.app", badge: "3")
  badgeCalls = mac.calls
  badgeCalls.trusted = { !flag("no-ax") }
  badgeCalls.read = { flag("dock-silent") ? (.cannotComplete, nil) : mac.calls.read($0, $1) }
  badgeCalls.running = {
    while flag("dock-waits") { FileManager.default.createFile(atPath: folder.appendingPathComponent("dock-asked").path, contents: nil); usleep(5_000) }
    return mac.running
  }
}
