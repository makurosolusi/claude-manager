// `read` on a made-up screen: the real eyes and reader, and programs that answer only from here.
import AppKit

func readTest() -> Never {
  var out: [String: Bool] = [:]
  typealias M = MadeUpZones
  let big = CGRect(x: 100, y: 100, width: 700, height: 500), role = kAXRoleAttribute, value = kAXValueAttribute
  world.whole = WholeTree(calls: WholeTreeCalls(started: { _ in nil }, chromeLike: { _ in false }, isOn: { _, _ in false }, set: { _, _, _ in .success }))
  world.secureInput = { false }

  /// One window with what `fill` puts into it. `asked`: the questions with an argument; `texts`: what an element says to them.
  final class Desk {
    let mac = M(), page: M.Node, eyes = Eyes(Camera())
    var texts: [AXUIElement: String] = [:], asked: [String] = [], slow = false
    /// What has the keyboard, as macOS itself names it.
    var focus: M.Node?
    init(_ frame: CGRect, title: String = "Letter", pid: pid_t = M.letter) {
      page = mac.add(kAXWindowRole, title, frame, in: mac.app(pid))
      mac.front = pid
      mac.app(pid).more = [kAXFocusedWindowAttribute: page.el, kAXWindowsAttribute: [page.el] as CFArray]
      mac.windows = [mac.window(1, pid, title, frame)]
      let screen = mac.screen
      madeUp = screen; world.places = mac.calls
      madeUp!.value = { [unowned self] el, name in CFEqual(el, AXUIElementCreateSystemWide()) && name == kAXFocusedUIElementAttribute ? focus?.el : screen.value(el, name) }
      world.askWith = { [unowned self] el, name, with, _ in
        asked.append(name)
        if slow { usleep(50_000); Late.note(.cannotComplete); return nil }
        guard let text = texts[el] as NSString? else { return nil }
        if name == "AXTextMarkerRangeForUIElement" { return el }
        if name == "AXStringForTextMarkerRange" { return text }
        var r = CFRange()
        guard name == kAXStringForRangeParameterizedAttribute, AXValueGetValue(with as! AXValue, .cfRange, &r), r.length <= 8_000, r.location + r.length <= text.length else { return nil }
        // As it comes over from another program: half a sign is none.
        return String(decoding: Array(text.substring(with: NSRange(location: r.location, length: r.length)).utf16), as: UTF16.self) as NSString
      }
    }
    func text(_ s: String, _ role: String = kAXTextAreaRole, _ name: String = "", _ frame: CGRect? = nil) -> M.Node {
      let n = mac.add(role, name, frame ?? page.frame, in: page, [kAXNumberOfCharactersAttribute: s.utf16.count as CFNumber])
      texts[n.el] = s
      return n
    }
    func say(_ s: String, _ at: CGRect, in parent: M.Node? = nil, _ role: String = kAXStaticTextRole) -> M.Node { mac.add(role, "", at, in: parent ?? page, [kAXValueAttribute: s as CFString]) }
    func read(_ v: Json = [:], seconds: Double = 2) throws -> (text: String, more: Int?) {
      let got = try eyes.read(ReadAsk(v), endNs: nowNs() + UInt64(seconds * 1e9)) {}
      return (got["text"] as! String, got["more"] as? Int)
    }
    func refused(_ v: Json = [:]) -> Refused? { do { _ = try read(v); return nil } catch { return error as? Refused } }
  }
  func line(_ y: CGFloat, x: CGFloat = 110) -> CGRect { CGRect(x: x, y: 100 + y, width: 60, height: 20) }

  do {
    let long = (0..<6_000).map { String(format: "line%05d\n", $0) }.joined(), desk = Desk(big)
    _ = desk.text(long)
    let first = try? desk.read(), last = try? desk.read(["from": 40_000]), beyond = try? desk.read(["from": 70_000])
    out["7 the first part of a long text says how much is left"] = first.map { $0.text == String(long.prefix(20_000)) && $0.more == 40_000 } == true
    out["7 the last part says nothing is left"] = last.map { $0.text == String(long.suffix(20_000)) && $0.more == nil } == true
    out["7 behind the end there is nothing"] = beyond.map { $0.text == "" && $0.more == nil } == true
    out["7 it is asked for in parts"] = desk.asked.allSatisfy { $0 == kAXStringForRangeParameterizedAttribute } && desk.asked.count == 6
  }
  do { // each place where an 8,000 or a 20,000 can fall into a sign
    for (name, sign) in [("an emoji", "😀"), ("a family", "👨‍👩‍👧‍👦"), ("a flag", "🇮🇩")] {
      var whole = true
      for shift in 0..<sign.utf16.count {
        let text = String(repeating: "a", count: shift) + String(repeating: sign, count: 24_000 / sign.utf16.count), desk = Desk(big)
        _ = desk.text(text)
        guard let one = try? desk.read(), let two = try? desk.read(["from": one.text.utf16.count]) else { whole = false; break }
        whole = whole && one.text + two.text == text && one.text.count + two.text.count == text.count && one.text.utf16.count <= 20_000 && one.more == two.text.utf16.count && two.more == nil
      }
      out["9 \(name) at the cut is whole in one part"] = whole
    }
    let desk = Desk(big)
    _ = desk.text("a😀b")
    out["9 a start inside a sign takes the next one"] = (try? desk.read(["from": 2]))?.text == "b"
  }
  do {
    let desk = Desk(big), table = desk.mac.add(kAXTableRole, "Prices", big, in: desk.page)
    let rows = [["a", "b"], ["c", "d"], ["e", "f"]].enumerated().map { i, cells in
      let row = desk.mac.add(kAXRowRole, "", CGRect(x: 100, y: 100 + i * 5_000, width: 700, height: 20), in: table)
      for (j, s) in cells.enumerated() { _ = desk.say(s, CGRect(x: 100 + j * 90, y: 100 + i * 5_000, width: 60, height: 20), in: desk.mac.add("AXCell", "", nil, in: row)) }
      return row.el
    }
    table.more[kAXRowsAttribute] = rows as CFArray
    out["8 a table is rows and tabs, also what is out of view"] = (try? desk.read()).map { $0.text == "a\tb\nc\td\ne\tf" && $0.more == nil } == true
    out["8 so is one that is named"] = (try? desk.read(["named": ["name": "prices"]]))?.text == "a\tb\nc\td\ne\tf"
    out["8 from counts in it too"] = (try? desk.read(["from": 4]))?.text == "c\td\ne\tf"
  }
  do {
    let desk = Desk(big)
    _ = desk.say("under", line(200)); _ = desk.say("right", line(0, x: 300)); _ = desk.say("left", line(2))
    _ = desk.mac.add(kAXTextFieldRole, "Code", line(100), in: desk.page, [kAXSubroleAttribute: kAXSecureTextFieldSubrole as CFString, value: "hunter2" as CFString])
    _ = desk.mac.add(kAXButtonRole, "Send", line(300), in: desk.page)
    let off = desk.say("typed here", line(150), kAXTextFieldRole)
    off.more[kAXTitleAttribute] = "Note" as CFString; off.more[kAXEnabledAttribute] = false as CFBoolean
    out["anything else is its texts as a person reads them, without the password"] = (try? desk.read())?.text == "left\nright\n(password left out)\ntyped here\nunder\nSend"
    let secret = desk.refused(["named": ["name": "Code"]])
    out["a password field that is named is refused, without its text"] = secret?.code == .secure && secret?.message.contains("hunter2") == false
    out["a field that is switched off can be read"] = (try? desk.read(["named": ["name": "note"]]))?.text == "typed here"
    let none = desk.refused(["named": ["name": "Nowhere"]])
    out["a name nobody has is not found"] = none?.code == .notFound
    let snap = try? desk.eyes.see(image: false), nodes = snap?["nodes"] as? [Json] ?? [], ref = nodes.first { $0["name"] as? String == "Note" }?["ref"] as? Int ?? -1
    let of: (Int, Any) -> Json = { ["at": ["ref": $0], "snap": $1] }
    out["the element of a look is read"] = (try? desk.read(of(ref, snap?["id"] ?? "")))?.text == "typed here"
    out["another look or number is refused"] = desk.refused(of(0, "gone"))?.code == .seeFirst && desk.refused(of(999, snap?["id"] ?? ""))?.code == .badInput
    off.more[kAXTitleAttribute] = "Other" as CFString
    out["an element that is another one now is refused"] = desk.refused(of(ref, snap?["id"] ?? ""))?.code == .changed
  }
  do {
    let desk = Desk(big), page = desk.text("All of\nthe page", "AXWebArea")
    _ = desk.say("piece", line(0), in: page)
    out["a page is read in one piece"] = (try? desk.read())?.text == "All of\nthe page"
    _ = desk.mac.add(kAXTextFieldRole, "Code", line(30), in: page, [kAXSubroleAttribute: kAXSecureTextFieldSubrole as CFString])
    out["one with a password field is read in its parts"] = (try? desk.read())?.text == "piece\n(password left out)"
    let old = Desk(big), plain = old.mac.add("AXWebArea", "", big, in: old.page)
    _ = old.say("piece", line(0), in: plain); _ = old.say("by piece", line(30), in: plain)
    out["one that cannot be asked for its text too"] = (try? old.read())?.text == "piece\nby piece"
  }
  do {
    let desk = Desk(big)
    _ = desk.text("small", kAXTextAreaRole, "", CGRect(x: 100, y: 580, width: 700, height: 20)); _ = desk.say("talk", line(0))
    _ = desk.text("the letter", kAXTextAreaRole, "", CGRect(x: 100, y: 100, width: 400, height: 400))
    let list = desk.mac.add(kAXListRole, "", CGRect(x: 100, y: 100, width: 50, height: 400), in: desk.page), entry = desk.say("entry", line(0), in: list), field = desk.say("mine", line(0), kAXTextFieldRole)
    out["the document is the large text"] = (try? desk.read())?.text == "the letter"
    let reader = Reader(.macOS, world.askWith, from: 0, endNs: nowNs() + 1_000_000_000) {}
    out["without one it is the text or list with the keyboard"] = reader.writing(entry.el).map { CFEqual($0.el, list.el) } == true && reader.writing(field.el).map { CFEqual($0.el, field.el) } == true && reader.writing(desk.page.el) == nil
  }
  do { // a form, and what has the keyboard while it is read
    let form = "User\nRina\nPassword\n(password left out)"
    func filled() -> Desk {
      let desk = Desk(big, title: "Form")
      _ = desk.say("User", line(0)); _ = desk.say("Rina", line(0, x: 200), kAXTextFieldRole); _ = desk.say("Password", line(40))
      desk.focus = desk.mac.add(kAXTextFieldRole, "Password", line(40, x: 200), in: desk.page, [kAXSubroleAttribute: kAXSecureTextFieldSubrole as CFString, value: "hunter2" as CFString])
      return desk
    }
    func list(_ s: String, in parent: M.Node, _ desk: Desk) -> M.Node { let list = desk.mac.add(kAXListRole, "", line(70, x: 200), in: parent); _ = desk.say(s, line(70, x: 200), in: list); return list }
    out["12 a form is read whole while its password has the keyboard"] = (try? filled().read())?.text == form
    for hangs in [false, true] { // on the program, or on the window without being one of its children
      let desk = filled(), popup = desk.mac.add(kAXWindowRole, "", line(70, x: 200), in: desk.mac.app(M.letter))
      if hangs { popup.parent = desk.page }
      desk.mac.windows.insert(desk.mac.window(2, M.letter, "", popup.frame!, layer: 101), at: 0)
      desk.focus = list("Passwords…", in: popup, desk)
      let got = try? desk.read()
      if got?.text != form { log("read beside a popup: \(got?.text ?? "nothing")") }
      out["12 a list that macOS puts up beside a field is not the window, hangs on it \(hangs)"] = got?.text == form
    }
    let sheet = filled()
    sheet.focus = list("in the sheet", in: sheet.mac.add(kAXSheetRole, "", line(70, x: 200), in: sheet.page), sheet)
    out["12 a list with the keyboard in a sheet of the window is read"] = (try? sheet.read())?.text == "in the sheet"
    let own = filled()
    own.focus = list("in the window", in: own.page, own)
    out["12 so is one in the window itself"] = (try? own.read())?.text == "in the window"
    let dialog = filled(), ask = dialog.mac.add(kAXWindowRole, "Ask", line(70, x: 200), in: dialog.mac.app(M.letter))
    dialog.mac.app(M.letter).more[kAXFocusedWindowAttribute] = ask.el; dialog.mac.windows.insert(dialog.mac.window(2, M.letter, "Ask", ask.frame!), at: 0)
    dialog.focus = list("in the dialog", in: ask, dialog)
    out["12 a dialog of the program that is in front is what is read"] = (try? dialog.read())?.text == "in the dialog"
    let menu = filled(), bar = menu.mac.add(kAXMenuBarRole, "", CGRect(x: 0, y: 0, width: 300, height: 24), in: menu.mac.app(M.letter))
    menu.focus = menu.mac.add(kAXMenuItemRole, "Copy", line(0), in: menu.mac.add(kAXMenuRole, "", line(0), in: bar))
    out["12 under an open menu it is the window"] = (try? menu.read())?.text == form
    out["12 a window without a text is an empty text"] = (try? Desk(big).read()).map { $0.text == "" && $0.more == nil } == true
  }
  do {
    let desk = Desk(big), empty = desk.text("")
    out["11 an empty document is an empty text"] = (try? desk.read()).map { $0.text == "" && $0.more == nil } == true
    empty.more[kAXNumberOfCharactersAttribute] = nil; empty.more[value] = "whole" as CFString
    out["a text that is not told in parts is read whole"] = (try? desk.read())?.text == "whole"
  }
  do {
    let agent = Desk(big, pid: M.never), ours = Desk(big, title: "Mouse & keyboard - claude-manager")
    _ = ours.text("secret page")
    out["10 our own page is refused"] = ours.refused()?.code == .never
    madeUp = agent.mac.screen; world.places = agent.mac.calls
    _ = agent.text("secret window")
    out["10 so is a program agents may not touch"] = agent.refused()?.code == .never && agent.refused(["named": ["name": "x"]])?.code == .never
  }
  do { // a program that takes its time
    let desk = Desk(big), long = String(repeating: "a", count: 60_000)
    _ = desk.text(long); desk.slow = true
    out["one that does not answer is no empty text"] = desk.refused()?.code == .helper
    let many = Desk(big), screen = many.mac.screen
    for i in 0..<60 { _ = many.say("row \(i)", line(CGFloat(i) * 5)) }
    madeUp?.value = { el, name in if name == value { usleep(20_000) }; return screen.value(el, name) }
    let began = nowNs(), some = try? many.read(seconds: 0.4)
    out["what is there when the time is over is the answer, and more is left"] = some.map { $0.text.hasPrefix("row 0\nrow 1") && ($0.more ?? 0) >= 1 } == true && nowNs() - began < 1_000_000_000
  }
  func said(_ v: Json) -> String? { do { _ = try ReadAsk(v); return nil } catch { return (error as? Refused)?.message } }
  let from = "--from takes a whole number from 0 to 10,000,000: --from 20000"
  out["what cannot be read is refused in the words of the dashboard"] = said(["from": -1]) == from && said(["from": 1.5]) == from && said(["from": "2"]) == from && said(["from": 10_000_001]) == from && said(["from": 10_000_000]) == nil
    && said(["at": ["px": [1, 2]], "snap": "a"]) == "read takes a name or an element number, not a pixel." && said(["at": ["ref": 1]]) != nil && said(["named": ["name": "a"], "at": ["ref": 1], "snap": "a"]) != nil && said([:]) == nil
  print(String(decoding: try! JSONSerialization.data(withJSONObject: out, options: .sortedKeys), as: UTF8.self))
  exit(0)
}
