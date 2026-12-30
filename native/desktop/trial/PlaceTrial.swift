// Places and windows against a made-up Mac: nothing here reads or touches a real window.
import AppKit

/// Programs and windows that answer as macOS was measured to. Front to back, as macOS lists them.
final class MadeUpMac {
  struct Window {
    let id: Int, pid: pid_t, title: String
    var frame: CGRect, layer = 0, minimised = false, elsewhere = false
    /// Closed, and its program holds on to it: macOS lists it with its desktop still, and knows its element no more.
    var takenOut = false
    /// What macOS draws as its title, when that differs.
    var drawnTitle: String?
    /// The window whose sheet it is.
    var sheetOf: Int?
    var subrole: String?
  }
  static let letter: pid_t = 4_300_001, notes: pid_t = 4_300_002, never: pid_t = 4_300_003, spotlight: pid_t = 4_300_004, icons: pid_t = 4_300_005
  private static let windowBase: pid_t = 30_000_000, focusBase: pid_t = 31_000_000
  var programs = [Running(pid: letter, app: "TextEdit", bundleId: "com.apple.TextEdit"), Running(pid: notes, app: "Notes", bundleId: "com.apple.Notes"), Running(pid: never, app: "SecurityAgent", bundleId: "com.apple.SecurityAgent"),
                  Running(pid: spotlight, app: "Spotlight", bundleId: spotlightId), Running(pid: icons, app: "Icons", bundleId: "com.example.icons")]
  var windows: [Window], front = MadeUpMac.letter, hidden: Set<pid_t> = [], done: [String] = [], refusesRaise = false
  /// The window each program works in, and the one its keyboard is in.
  var focused: [pid_t: Int] = [:], keys: [pid_t: Int] = [:]
  /// Programs with a panel that has the keys: they say they are frontmost, beside the one in front.
  var frontmost: Set<pid_t> = []
  var disk: [String: OnDisk] = [:]
  /// How the windows take being changed. `asking`: the sheet with the question is there.
  enum Closes { case atOnce, takenOut, asks, ignores, never }
  var ignoresAll = false, widest: CGFloat = .infinity, full: Set<Int> = [], closes = Closes.atOnce, asking = false
  /// The close button, and the sheet with what lies in it.
  private static let partBase: pid_t = 33_000_000
  private static func part(_ i: pid_t) -> AXUIElement { AXUIElementCreateApplication(partBase + i) }
  private static let closeButton = part(9), sheet = part(0)
  private static let parts: [pid_t: (role: String, text: String)] = [partBase: (kAXSheetRole, ""), partBase + 1: (kAXStaticTextRole, "Keep the changes?"), partBase + 2: (kAXButtonRole, "Save"), partBase + 3: (kAXButtonRole, "Delete")]
  init(_ windows: [Window]) { self.windows = windows }

  static func el(_ id: Int) -> AXUIElement { AXUIElementCreateApplication(windowBase + pid_t(id)) }
  private func at(_ el: AXUIElement) -> Int? { windows.firstIndex { $0.id == Int(axPid(el) - Self.windowBase) } }
  private func isDrawn(_ w: Window) -> Bool { !w.minimised && !w.elsewhere && !w.takenOut && !hidden.contains(w.pid) }
  private func listed(_ some: [Window]) -> [Win] {
    some.compactMap { w in Win([kCGWindowNumber as String: w.id, kCGWindowOwnerPID as String: Int(w.pid), kCGWindowBounds as String: w.frame.dictionaryRepresentation, kCGWindowLayer as String: w.layer,
                                kCGWindowName as String: w.drawnTitle ?? w.title, kCGWindowOwnerName as String: programs.first { $0.pid == w.pid }?.app ?? ""] as Json) }
  }
  private func toFront(_ i: Int) { let w = windows.remove(at: i); windows.insert(w, at: windows.firstIndex { $0.layer == 0 } ?? 0) }

  var calls: PlaceCalls {
    PlaceCalls(running: { [self] in programs }, program: { [self] pid in programs.first { $0.pid == pid } }, front: { [self] in programs.first { $0.pid == front } },
      drawn: { [self] in listed(windows.filter(isDrawn)) }, all: { [self] in listed(windows) }, keeps: { _ in true }, isHere: { [self] id in windows.contains { $0.id == Int(id) && !$0.elsewhere } },
      isOver: { [self] el in at(el).map { windows[$0].takenOut || windows[$0].elsewhere } ?? false }, never: isNever, // the worst case: nobody measured an element on another desktop
      value: { [self] el, name in
        let pid = axPid(el)
        if let i = at(el) {
          switch name {
          case kAXTitleAttribute: return windows[i].title as CFString
          case kAXMinimizedAttribute: return windows[i].minimised as CFBoolean
          case "AXFullScreen": return full.contains(windows[i].id) as CFBoolean
          case kAXCloseButtonAttribute: return closes == .never ? nil : Self.closeButton
          case kAXRoleAttribute: return windows[i].sheetOf.map { _ in kAXSheetRole as CFString }
          case kAXSubroleAttribute: return windows[i].subrole as CFString?
          case kAXChildrenAttribute: return ((asking ? [Self.sheet] : []) + windows.filter { $0.sheetOf == windows[i].id }.map { Self.el($0.id) }) as CFArray
          default: return nil
          }
        }
        if let part = Self.parts[pid] { return name == kAXRoleAttribute ? part.role as CFString : name == kAXValueAttribute ? part.text as CFString : nil }
        if name == kAXWindowAttribute { return pid > Self.focusBase ? Self.el(Int(pid - Self.focusBase)) : nil }
        switch name {
        case kAXWindowsAttribute: return windows.filter { $0.pid == pid && !$0.elsewhere && !$0.takenOut && $0.sheetOf == nil }.map { Self.el($0.id) } as CFArray
        case kAXFocusedWindowAttribute: return focused[pid].map(Self.el)
        case kAXFocusedUIElementAttribute: return keys[pid].map { AXUIElementCreateApplication(Self.focusBase + pid_t($0)) }
        case kAXFrontmostAttribute: return (pid == front || frontmost.contains(pid)) as CFBoolean
        case kAXHiddenAttribute: return hidden.contains(pid) as CFBoolean
        default: return nil
        }
      },
      frame: { [self] in at($0).map { windows[$0].frame } },
      set: { [self] el, name, value in
        done.append("set \(name)")
        if name == kAXHiddenAttribute { hidden.remove(axPid(el)) }
        guard let i = at(el), !ignoresAll else { return .success }
        if name == kAXMinimizedAttribute { windows[i].minimised = boolean(value) == true }
        if name == "AXFullScreen" { full = [windows[i].id] }
        guard CFGetTypeID(value) == AXValueGetTypeID() else { return .success }
        var p = CGPoint.zero, s = CGSize.zero
        if AXValueGetValue(value as! AXValue, .cgPoint, &p) { windows[i].frame.origin = p }
        if AXValueGetValue(value as! AXValue, .cgSize, &s) { windows[i].frame.size = CGSize(width: min(s.width, widest), height: s.height) }
        return .success
      },
      press: { [self] el, action in
        done.append(action)
        if CFEqual(el, Self.closeButton) {
          if closes == .atOnce { windows.removeFirst() }
          if closes == .takenOut { windows[0].takenOut = true }
          if closes == .asks { asking = true }
        }
        if !refusesRaise, action == kAXRaiseAction, let i = at(el) { focused[windows[i].pid] = windows[i].id; toFront(i) }
        return .success
      },
      activate: { [self] pid in
        done.append("activate")
        if refusesRaise { return }
        front = pid
        for i in windows.indices where windows[i].pid == pid { windows[i].elsewhere = false }
      },
      onDisk: { [self] in disk[$0.lastPathComponent] ?? OnDisk(folder: false, app: "", bundleId: "", file: "") },
      displays: { [Display(id: 1, frame: CGRect(x: 0, y: 0, width: 1200, height: 900), pxW: 1200, pxH: 900), Display(id: 2, frame: CGRect(x: 1200, y: -100, width: 1601, height: 1000), pxW: 1601, pxH: 1000)] },
      free: { $0.id == 1 ? CGRect(x: 0, y: 25, width: 1200, height: 800) : CGRect(x: 1200, y: -75, width: 1601, height: 975) }, tree: tree)
  }
  private var tree: ListingCalls {
    var tree = ListingCalls.macOS
    tree.read = { e in
      Self.parts[axPid(e)].map { p in Element(fake: e, role: p.role, subrole: "", name: p.role == kAXButtonRole ? p.text : "", frame: CGRect(x: 0, y: 0, width: 50, height: 20), kids: p.role == kAXSheetRole ? [1, 2, 3].map { Self.part($0) } : [], enabled: true) }
    }
    tree.value = { _, _ in nil }
    return tree
  }
}

func refusal(_ f: () throws -> Void) -> Refused? { do { try f(); return nil } catch { return error as? Refused } }

func placeTest() -> Never {
  var out: [String: Bool] = [:]
  world.whole = WholeTree(calls: WholeTreeCalls(started: { _ in nil }, chromeLike: { _ in false }, isOn: { _, _ in false }, set: { _, _, _ in .success }))
  let eyes = Eyes(Camera()), left = CGRect(x: 0, y: 30, width: 400, height: 300), right = CGRect(x: 700, y: 30, width: 400, height: 300)
  typealias W = MadeUpMac.Window
  /// What `place` answers on this Mac, as the server asks.
  func ask(_ mac: MadeUpMac, _ title: String, _ more: Json = [:], raise: Bool = true, nth: Int? = nil) throws -> Json {
    world.places = mac.calls
    var place: Json = ["at": "window", "title": title]
    if let nth { place["nth"] = nth }
    eyes.pin = nil; eyes.on = nil
    return try eyes.place(PlaceAsk((["place": place, "raise": raise] as Json).merging(more) { $1 }))
  }
  func front(_ v: Json?) -> Json { v?["front"] as? Json ?? [:] }
  func on(_ v: Json?) -> Json { v?["on"] as? Json ?? [:] }

  // 1: one window
  let one = MadeUpMac([W(id: 11, pid: MadeUpMac.notes, title: "Ideas", frame: right), W(id: 10, pid: MadeUpMac.letter, title: "Letter", frame: left)])
  one.front = MadeUpMac.notes; one.focused = [MadeUpMac.notes: 11, MadeUpMac.letter: 10]
  let first = try? ask(one, "letter"), did = one.done
  out["1 a window behind another program comes to the front, and the answer names it"] = did == [kAXRaiseAction, "activate"] && front(first)["title"] as? String == "Letter" && front(first)["app"] as? String == "TextEdit"
    && integer(on(first)["windowId"]) == 10 && integer(on(first)["pid"]) == Int(MadeUpMac.letter) && on(first)["at"] as? String == "window" && eyes.pin == nil
  out["1 a second time nothing is raised again"] = (try? ask(one, "Letter")).map(front)?["title"] as? String == "Letter" && one.done == did
  out["1 the beginning of a title does only when it was asked for"] = refusal { _ = try ask(one, "Let") }?.code == .notFound && (try? ask(one, "x", ["place": ["at": "window", "title": "Let", "starts": true] as Json])) != nil
  out["1 the program's name finds its only window"] = (try? ask(one, "Notes")).map(front)?["title"] as? String == "Ideas"
  one.refusesRaise = true
  let stuck = refusal { _ = try ask(one, "Letter") }
  out["1 a window that stays behind is a failure, never done"] = stuck?.code == .helper && stuck?.message.contains("Letter") == false
  one.refusesRaise = false; one.done = []
  let behind = try? ask(one, "Letter", ["behind": ["pid": Int(MadeUpMac.letter)] as Json], raise: false)
  out["1 behind others nothing is raised or activated"] = one.done.isEmpty && front(behind)["title"] as? String == "Letter" && eyes.pin?.windowId == 10
  out["1 behind others only that program counts"] = refusal { _ = try ask(one, "Ideas", ["behind": ["pid": Int(MadeUpMac.letter)] as Json], raise: false) }?.code == .notFound && one.done.isEmpty
  eyes.pin = nil
  world.places = one.calls
  let mine = try? On(["at": "window", "pid": Int(one.front), "windowId": one.focused[one.front] ?? 0] as Json)
  out["1 a step works in the place that was found, and in no other"] = (try? Front(nil, mine)) != nil
    && refusal { _ = try Front(nil, On(["at": "window", "pid": Int(one.front), "windowId": 99] as Json)) }?.code == .changed

  // 2: two with the same title
  let two = MadeUpMac([W(id: 12, pid: MadeUpMac.notes, title: "Ideas", frame: CGRect(x: 100, y: 500, width: 300, height: 300)), W(id: 11, pid: MadeUpMac.letter, title: "Letter", frame: right), W(id: 10, pid: MadeUpMac.letter, title: "Letter", frame: left)])
  two.front = MadeUpMac.notes; two.focused = [MadeUpMac.notes: 12]
  let several = refusal { _ = try ask(two, "Letter") }, near = several?.near ?? []
  out["2 two with one title are told in reading order, and none is raised"] = several?.code == .ambiguous && two.done.isEmpty && near.count == 2
    && near.map { $0["at"] as? String } == ["left top", "right top"] && near.map { integer($0["nth"]) } == [1, 2]
    && near.allSatisfy { $0["kind"] as? String == "window" && $0["name"] as? String == "Letter" && $0["app"] as? String == "TextEdit" && $0["bundleId"] as? String == "com.apple.TextEdit" && $0["size"] as? String == "400x300" }
  out["2 #2 is the second of them, #3 is none"] = integer(on(try? ask(two, "Letter", nth: 2))["windowId"]) == 11 && refusal { _ = try ask(two, "Letter", nth: 3) }?.code == .notFound

  // 3: what agents may not touch
  let page = "Mouse & keyboard - claude-manager"
  for (what, w) in [("program", W(id: 20, pid: MadeUpMac.never, title: "Secret", frame: right)), ("page", W(id: 20, pid: MadeUpMac.notes, title: page, frame: right)), ("page that macOS titles", W(id: 20, pid: MadeUpMac.notes, title: "Tab", frame: right, drawnTitle: page))] {
    let mac = MadeUpMac([W(id: 10, pid: MadeUpMac.letter, title: "Letter", frame: left), w])
    mac.focused = [MadeUpMac.letter: 10]
    let names = [w.title, "SecurityAgent", "Notes"].compactMap { name in refusal { _ = try ask(mac, name) } }, open = try? Places(calls: mac.calls, check: {}).open()
    let none = refusal { _ = try ask(mac, "Nothing like it") }
    out["3 a forbidden \(what) is not found, as if it were not there"] = names.count == 3 && names.allSatisfy { $0.code == .notFound && $0.message == none?.message && $0.near == nil && $0.app == nil } && mac.done.isEmpty
    out["3 a forbidden \(what) is only counted"] = open?.hidden == 1 && open?.windows.map(\.title) == ["Letter"]
  }
  let covered = MadeUpMac([W(id: 21, pid: MadeUpMac.never, title: "", frame: right, layer: 25), W(id: 10, pid: MadeUpMac.letter, title: "Letter", frame: left)])
  covered.focused = [MadeUpMac.letter: 10]; covered.keys = [MadeUpMac.never: 21]; covered.frontmost = [MadeUpMac.never]; world.places = covered.calls
  out["3 a forbidden panel that has the keys ends the step"] = refusal { _ = try Front() }?.code == .never

  // 4: put away
  for (how, change) in [("minimised", { $0.windows[1].minimised = true }), ("hidden", { $0.hidden = [MadeUpMac.letter] }), ("on another desktop", { $0.windows[1].elsewhere = true })] as [(String, (MadeUpMac) -> Void)] {
    let mac = MadeUpMac([W(id: 11, pid: MadeUpMac.notes, title: "Ideas", frame: right), W(id: 10, pid: MadeUpMac.letter, title: "Letter", frame: left)])
    mac.front = MadeUpMac.notes; mac.focused = [MadeUpMac.notes: 11]; change(mac)
    let no = refusal { _ = try ask(mac, "Letter") }, quiet = mac.done.isEmpty, yes = try? ask(mac, "Letter", ["back": true])
    out["4 a window that is \(how) is away until it is asked back"] = no?.code == .away && no?.app == "TextEdit" && quiet && front(yes)["title"] as? String == "Letter" && mac.front == MadeUpMac.letter
  }

  // 11: a panel of another program
  let bar = CGRect(x: 300, y: 200, width: 600, height: 400)
  let mac = MadeUpMac([W(id: 31, pid: MadeUpMac.icons, title: "", frame: CGRect(x: 900, y: 0, width: 30, height: 24), layer: 25), W(id: 32, pid: MadeUpMac.icons, title: "Hint", frame: right, layer: 3),
                     W(id: 30, pid: MadeUpMac.spotlight, title: "Spotlight", frame: bar, layer: 23), W(id: 10, pid: MadeUpMac.letter, title: "Letter", frame: left), W(id: 33, pid: MadeUpMac.icons, title: "Settings", frame: bar)])
  mac.focused = [MadeUpMac.letter: 10]; mac.keys = [MadeUpMac.icons: 33]; world.places = mac.calls
  out["11 what only floats above does not take the keys"] = (try? Front()).map { $0.id == 10 && $0.owner == nil } == true
  mac.keys[MadeUpMac.spotlight] = 30
  let floats = try? eyes.front()
  out["11 a window kept on top with a field in it is not the one at work while its program is not frontmost"] = (try? Front()).map { $0.id == 10 && $0.host == MadeUpMac.letter && $0.keysOf == nil } == true
    && floats?["title"] as? String == "Letter" && floats?["owner"] == nil
  mac.frontmost = [MadeUpMac.spotlight]
  let f = try? Front(), told = try? eyes.front()
  out["11 Spotlight is the window at work, and the program in front stays the one under it"] = f?.id == 30 && f?.pid == MadeUpMac.letter && f?.host == MadeUpMac.spotlight && f?.keysOf == MadeUpMac.spotlight
    && told?["app"] as? String == "TextEdit" && (told?["owner"] as? Json)?["bundleId"] as? String == spotlightId && (told?["owner"] as? Json)?["app"] as? String == "Spotlight"
  mac.focused = [:]
  out["11 also over a program without a window"] = (try? Front())?.id == 30
  mac.disk = ["Safari.app": OnDisk(folder: true, app: "Safari", bundleId: "com.apple.Safari", file: "Safari"), "Papers": OnDisk(folder: true, app: "Papers", bundleId: "", file: ""),
              "Agent.app": OnDisk(folder: true, app: "Agent", bundleId: "x", file: "SecurityAgent")]
  func row(_ url: String?, chosen: Int = 1) throws -> Json? {
    let base: pid_t = 32_000_000, el = { (i: Int) in AXUIElementCreateApplication(base + pid_t(i)) } // 0 window, 1 and 2 rows, 3 lies in row 1
    let kids = [0: [el(1), el(2)], 1: [el(3)]]
    var calls = mac.calls
    calls.value = { e, name in
      let i = Int(axPid(e) - base)
      return name == kAXSelectedAttribute ? (i == 3 && chosen > 0 || (1..<1 + chosen).contains(i)) as CFBoolean : name == kAXURLAttribute && i == 3 ? url.map { URL(fileURLWithPath: $0) as CFURL } : nil
    }
    var tree = ListingCalls.macOS
    tree.value = { _, _ in nil }
    tree.read = { e in Element(fake: e, role: "AXGroup", subrole: "", name: "", frame: bar, kids: kids[Int(axPid(e) - base)] ?? [], enabled: true) }
    return try chosenOpens(in: el(0), calls, tree)
  }
  let safari = (try? row("/Applications/Safari.app")) ?? nil
  out["11 the chosen row tells what Enter opens"] = safari?["kind"] as? String == "program" && safari?["bundleId"] as? String == "com.apple.Safari" && ((try? row("/tmp/none/Papers")) ?? nil)?["kind"] as? String == "folder"
    && ((try? row("/tmp/none/a.txt")) ?? nil)?["kind"] as? String == "file" && ((try? row(nil)) ?? nil)?["kind"] as? String == "other"
  out["11 two chosen rows tell nothing, and none is no row"] = ((try? row("/Applications/Safari.app", chosen: 2)) ?? nil)?["kind"] as? String == "other" && (try? row("/Applications/Safari.app", chosen: 0) == nil) == true
  let forbidden = refusal { _ = try row("/tmp/none/Agent.app") }
  out["11 a row that opens a forbidden program is refused without its name"] = forbidden?.code == .never && forbidden?.message.contains("Agent.app") == false

  // What cannot be read is refused with the sentences of badPlace.
  func said(_ v: Any?, _ more: Json = [:]) -> String? { refusal { _ = try PlaceAsk((["place": v as Any, "raise": true] as Json).merging(more) { $1 }) }?.message }
  let title = "A name has 1 to 200 characters."
  out["14 a place that cannot be read is refused in the words of the dashboard"] = said(["at": "moon"]) == "A place is a window's title, menubar, dock, desktop or notifications." && said("dock") == said(["at": "moon"])
    && said(["at": "window"]) == title && said(["at": "window", "title": " "]) == title && said(["at": "window", "title": String(repeating: "a", count: 201)]) == title && said(["at": "window", "title": String(repeating: "a", count: 200)]) == nil
    && said(["at": "window", "title": "a", "nth": 0]) == "The number after # is 1 to 999." && said(["at": "window", "title": "a", "starts": false]) == "A name's beginning is marked with … at its end."
    && said(["at": "dock"], ["behind": ["pid": 1], "raise": false]) == frontOnly.message
  out["14 a place to work in needs its three parts"] = refusal { _ = try On(["at": "window", "pid": 1]) }?.code == .badInput && (try? On(nil) == nil) == true

  out.merge(windowTest()) { $0 && $1 }
  print(String(decoding: try! JSONSerialization.data(withJSONObject: out, options: .sortedKeys), as: UTF8.self))
  exit(0)
}
