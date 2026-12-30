// What an Open or Save window tells of itself, read by the helper's own code: for the evidence of the sweep on GitHub's own Macs (scripts/desktop.sweep.ts).
// It says paths, so it reads only the sweep's test window there, and is never part of the shipped helper.
import AppKit

enum PanelLook {
  /// `names`: which attributes an element has.
  static func json(in window: AXUIElement, _ calls: PlaceCalls, names: @escaping (AXUIElement) -> [String]) -> Json? {
    guard let panel = FilePanel(in: window, calls) else { return nil }
    let on = button(panel, calls), first = look(panel, calls), second = look(panel, calls)
    usleep(1_000_000)
    let third = look(panel, calls), rest = parts(panel, calls, names)
    let focus = axElement(calls.value(AXUIElementCreateApplication(axPid(window)), kAXFocusedUIElementAttribute))
    return ["kind": panel.kind.rawValue, "button": on, "buttonAfter": button(panel, calls), "looks": [first, second, third], "parts": rest, "sheets": sheets(of: panel.el, calls).count,
            "frame": "\(calls.frame(panel.el) ?? .zero)", "focus": focus.map { told($0, [kAXRoleAttribute, kAXSubroleAttribute, kAXIdentifierAttribute], calls) } ?? [:]]
  }

  private static func told(_ el: AXUIElement, _ attributes: [String], _ calls: PlaceCalls) -> Json {
    Dictionary(uniqueKeysWithValues: attributes.compactMap { a in (calls.value(el, a) as? String).map { (a, $0) } })
  }
  private static func button(_ panel: FilePanel, _ calls: PlaceCalls) -> Json {
    guard let own = panel.button(calls) else { return ["there": false] }
    return ["there": true, "on": boolean(calls.value(own, kAXEnabledAttribute)) as Any? ?? NSNull()].merging(told(own, [kAXTitleAttribute, kAXIdentifierAttribute], calls)) { $1 }
  }

  /// The look of `PanelStep.chosen`, with its limits and its questions, and what each kind of question took.
  private static func look(_ panel: FilePanel, _ calls: PlaceCalls) -> Json {
    var spent: [String: (n: Int, ns: UInt64, most: UInt64)] = [:], seen = 0, chosen: [Json] = []
    func timed<T>(_ what: String, _ ask: () -> T) -> T {
      let from = nowNs(), got = ask(), ns = nowNs() - from, was = spent[what] ?? (0, 0, 0)
      spent[what] = (was.n + 1, was.ns + ns, max(was.most, ns))
      return got
    }
    func ms(_ ns: UInt64) -> Double { Double(ns / 10_000) / 100 }
    var tree = calls.tree
    tree.read = { el in timed("read") { calls.tree.read(el) } }
    tree.value = { el, name in timed("value") { calls.tree.value(el, name) } }
    tree.frame = { el in timed("frame") { calls.tree.frame(el) } }
    tree.ask = { el, question in timed("ask") { calls.tree.ask(el, question) } }
    let listing = Listing(.inView, tree), late = Late.count, from = nowNs()
    let isRead = walk([panel.el], limit: 1_000, ms: 800, listing: listing) { e in
      seen += 1
      guard listRoles.contains(e.role) else { return true }
      timed("chosen") {
        for item in selected(e.el, calls).prefix(100) { chosen.append(["list": e.role, "address": address(of: item, calls), "name": name(of: item, calls)]) }
      }
      return true
    }
    return ["ms": ms(nowNs() - from), "seen": seen, "read": isRead, "cut": listing.cut, "late": Late.count - late, "chosen": chosen,
            "spent": spent.mapValues { ["n": $0.n, "ms": ms($0.ns), "most": ms($0.most)] as Json }]
  }
  private static func selected(_ list: AXUIElement, _ calls: PlaceCalls) -> [AXUIElement] {
    [kAXSelectedRowsAttribute, kAXSelectedChildrenAttribute].lazy.map { axElements(calls.value(list, $0)) }.first { !$0.isEmpty } ?? []
  }
  private static func address(of item: AXUIElement, _ calls: PlaceCalls) -> Any {
    switch itemAddress(item, calls) {
    case let .url(url)?: return url.isFileURL ? url.path : url.absoluteString
    case .gone?: return "gone"
    case nil: return NSNull()
    }
  }
  private static func name(of item: AXUIElement, _ calls: PlaceCalls) -> Any {
    var name: String?
    walk([item], limit: 20, ms: 200, listing: Listing(.inView, calls.tree)) { e in
      guard e.isText || e.role == kAXTextFieldRole else { return true }
      name = [kAXValueAttribute, kAXTitleAttribute].lazy.compactMap { calls.value(e.el, $0) as? String }.first { !$0.isEmpty }
      return name == nil
    }
    return name as Any? ?? NSNull()
  }

  // MARK: all of it, without hurry

  /// How many parts of each role it has, and every one that is a list or says that something in it is chosen.
  private static func parts(_ panel: FilePanel, _ calls: PlaceCalls, _ names: @escaping (AXUIElement) -> [String]) -> Json {
    var roles: [String: Int] = [:], holders: [Json] = []
    let from = nowNs()
    let isWhole = walk([panel.el], limit: 20_000, ms: 10_000, listing: Listing(.inView, calls.tree)) { e in
      roles[e.role, default: 0] += 1
      let told = names(e.el).filter { $0.hasPrefix("AXSelected") && !$0.contains("Text") }.map { ($0, axElements(calls.value(e.el, $0))) }
      if listRoles.contains(e.role) || told.contains(where: { !$0.1.isEmpty }) { holders.append(holder(e, told, calls, names)) }
      return true
    }
    return ["whole": isWhole, "ms": (nowNs() - from) / 1_000_000, "roles": roles, "holders": holders]
  }
  private static func holder(_ e: Element, _ told: [(String, [AXUIElement])], _ calls: PlaceCalls, _ names: (AXUIElement) -> [String]) -> Json {
    func things(_ all: [AXUIElement]) -> Json { ["n": all.count, "first": all.prefix(3).map { thing($0, calls, names) }] }
    // What a kid says of itself, in case the list does not tell it.
    let own = e.kids.prefix(200).filter { boolean(calls.value($0, kAXSelectedAttribute)) == true }
    return ["role": e.role, "subrole": e.subrole, "about": e.about, "title": e.title, "identifier": calls.value(e.el, kAXIdentifierAttribute) as? String ?? "", "frame": "\(e.frame ?? .zero)", "kids": e.kids.count,
            "columns": axElements(calls.value(e.el, kAXColumnsAttribute)).count, "chosen": Dictionary(uniqueKeysWithValues: told.map { ($0.0, things($0.1)) }), "kidsThatSayChosen": things(own)]
  }
  /// A chosen thing, with each address that it, a part of it or what it lies in tells, as macOS gives it.
  private static func thing(_ item: AXUIElement, _ calls: PlaceCalls, _ names: (AXUIElement) -> [String]) -> Json {
    var inside: [Json] = []
    let isWhole = walk([item], limit: 20, ms: 2_000) { e in inside.append(part(e.el, calls, names)); return true }
    return ["address": address(of: item, calls), "name": name(of: item, calls), "inside": inside, "insideWhole": isWhole, "around": ancestors(item, max: 5).dropFirst().map { part($0, calls, names) }]
  }
  private static func part(_ el: AXUIElement, _ calls: PlaceCalls, _ names: (AXUIElement) -> [String]) -> Json {
    var addresses: Json = [:]
    for name in names(el) {
      let value = calls.value(el, name)
      if let url = value as? NSURL {
        let real = realURL(url)
        addresses[name] = ["raw": url.absoluteString ?? "", "reference": url.isFileReferenceURL(), "real": real?.path as Any? ?? NSNull(), "standard": real?.standardizedFileURL.path as Any? ?? NSNull(), "resolved": real?.resolvingSymlinksInPath().path as Any? ?? NSNull()] as Json
      } else if let text = value as? String, text.hasPrefix("/") || text.hasPrefix("file:") { addresses[name] = text }
    }
    return told(el, [kAXRoleAttribute, kAXSubroleAttribute, kAXTitleAttribute, kAXValueAttribute, kAXDescriptionAttribute, kAXIdentifierAttribute, kAXFilenameAttribute], calls).merging(["addresses": addresses]) { $1 }
  }
}

#if CM_LOOK
/// The program that the sweep builds and starts, one look for each start: JSON on its output.
func trialMain() -> Never {
  let env = ProcessInfo.processInfo.environment
  guard env["GITHUB_ACTIONS"] == "true", env["RUNNER_ENVIRONMENT"] == "github-hosted" else { log("this look says paths: only on a machine of GitHub's own"); exit(78) }
  AXUIElementSetMessagingTimeout(AXUIElementCreateSystemWide(), 0.5) // as in the helper
  var out: Json = ["trusted": AXIsProcessTrusted()]
  if let pid = NSRunningApplication.runningApplications(withBundleIdentifier: "test.sweep.window").first?.processIdentifier {
    let app = AXUIElementCreateApplication(pid), all = [axElement(axValue(app, kAXFocusedWindowAttribute))].compactMap { $0 } + axElements(axValue(app, kAXWindowsAttribute))
    out["windows"] = all.count
    out["panel"] = all.lazy.compactMap { window in
      PanelLook.json(in: window, .macOS) { el in var names: CFArray?; return AXUIElementCopyAttributeNames(el, &names) == .success ? names as? [String] ?? [] : [] }
    }.first ?? NSNull()
  }
  print(String(decoding: try! JSONSerialization.data(withJSONObject: out, options: [.prettyPrinted, .sortedKeys, .withoutEscapingSlashes]), as: UTF8.self))
  exit(0)
}
#endif
