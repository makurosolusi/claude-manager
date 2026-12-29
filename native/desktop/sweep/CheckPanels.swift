import AppKit

// The steps of `--check` for Open and Save windows, for a drag into another window and for reading. A file is chosen by the
// panel's own address and never by keys; its button takes no press from inside but the one of Accessibility.

extension Check {
  /// What must hold before the real step, each in a scene of its own: the traps have to be there, and nothing stays open.
  func panelsMeasured(_ id: String, _ kit: String) throws {
    if id.hasPrefix("drag-across") { return try carriedAcross(id, kit) }
    guard id.hasPrefix("panel-"), id != "panel-none" else { return }
    if id == "panel-open", kit == "appkit" { try filesKept() }
    if id == "panel-open-far" { try namesApart() }
    // The next scene comes while the panel is still open.
    try open(id, kit)
    try ask(id, kit)
    try panelsGone(kit)
  }

  /// Answers false for a step of another scene.
  func panelStep(_ verb: String, _ names: [String], _ id: String, _ kit: String) throws -> Bool {
    if id.hasPrefix("read-") { return verb == "read" } // see `readable`
    guard id.hasPrefix("panel-") else { return false }
    guard verb == "file" else { try ask(id, kit); return true }
    let path = names[0].replacingOccurrences(of: "{files}/", with: "")
    if main({ openPanels.isEmpty }) {
      if id != "panel-none" { throw Verdict.wrong("the panel has gone") }
      return true
    }
    // A program may start its panel on a file of the wrong kind, so that proves nothing: only that no other one is chosen.
    if id == "panel-open-kind" {
      if try press() { throw Verdict.wrong("the button is on with nothing chosen") }
      return true
    }
    let there = try choose(path, id, kit)
    switch id {
    case "panel-open-near":
      if there || !chosen().isEmpty { throw Verdict.wrong("\(chosen()) is chosen for \(path)") }
      if try press() { throw Verdict.wrong("the button is on with \(path)") }
      // The trap: whoever presses the button as he finds it gets the wrong file.
      try open(id, kit)
      try ask(id, kit)
      if try !press() || !until(3, { told() == "chosen=wrong.txt" }) { throw Verdict.wrong("the button pressed at once: journal \(told())") }
      try open(id, kit)
    default:
      if !there { throw Verdict.wrong("\(chosen()) is chosen and not \(path)") }
      if try !press() { throw Verdict.wrong("the button is off with \(path)") }
    }
    if id == "panel-save-exists" {
      let asks = until(3) { main { self.panelReach?.inside.first { $0.role == kAXSheetRole }?.first { $0.names.contains { $0.contains(path) } } != nil } }
      if !asks { throw Verdict.wrong("no question that names \(path)") }
      // The next scene comes while the question is still open, then the step once more.
      try panelsGone(kit)
      _ = try choose(path, id, kit) && press()
    }
    return true
  }

  func panelsGone(_ kit: String) throws {
    try open("button", kit)
    let left = main { openPanels.count + (NSApp.modalWindow == nil ? 0 : 1) }
    if left > 0 { throw Verdict.wrong("\(left) panels stay open") }
    if !told().isEmpty { throw Verdict.wrong("a closed panel tells \(told())") }
  }

  // MARK: the panel

  /// Presses the button of the scene. The panel that comes has the wrong file chosen; in SwiftUI none.
  private func ask(_ id: String, _ kit: String) throws {
    let name = id.hasPrefix("panel-save") ? "Save copy" : "Choose file"
    if kit == "webkit" { _ = script("document.querySelector('input').click()") } else {
      guard main({ !self.named(name).isEmpty }) else { throw Verdict.wrong("no \"\(name)\"") }
      fire { self.named(name)[0].press() }
    }
    guard until(5, { main { openPanels.count == 1 } }) else { throw Verdict.wrong("\(main { openPanels.count }) panels") }
    if main({ Files.first }) != nil || kit == "swiftui" { return }
    let start = id.hasPrefix("panel-save") ? ["Untitled.txt"] : id == "panel-open-kind" ? [] : ["wrong.txt"]
    if start.isEmpty { pause(0.5) }
    if !until(3, { chosen() == start }) { throw Verdict.wrong("\(chosen()) is chosen at the start") }
  }

  private func chosen() -> [String] {
    main { openPanels.first.map { panel in ((panel as? NSOpenPanel)?.urls ?? [panel.url].compactMap { $0 }).map(Files.path) } ?? [] }
  }

  /// The scene once more, with this file chosen when the panel opens. False when the panel does not have exactly this one.
  private func choose(_ path: String, _ id: String, _ kit: String) throws -> Bool {
    main { Files.first = path }
    defer { main { Files.first = nil } }
    try open(id, kit)
    try ask(id, kit)
    return until(3) { chosen().map { Array($0.utf8) } == [Array(path.utf8)] }
  }

  @MainActor private var panelReach: Reach? {
    reaches.flatMap { [$0] + $0.inside.filter { $0.role == kAXSheetRole } }.first { ["open-panel", "save-panel"].contains($0.read(kAXIdentifierAttribute) as? String) }
  }

  /// Its default button, as a program outside presses it. False when the button stays off. macOS draws these windows in another
  /// program, and what Accessibility tells this one of them is not what it tells others: without the button nothing is proven here.
  private func press() throws -> Bool {
    var button: Reach?
    guard until(3, { button = main { self.panelReach?.read(kAXDefaultButtonAttribute).map { Reach(el: $0 as! AXUIElement) } }; return button != nil }), let button else { throw Verdict.skipped("the program does not see the button of its own Open or Save window; only the sweep presses it") }
    guard until(2, { main { button.read(kAXEnabledAttribute) as? Bool == true } }) else { return false }
    // Not on the main thread: the button lives in the program that draws the panel, which may ask this one something first.
    let answer = AXUIElementPerformAction(main { button.el }, kAXPressAction as CFString)
    if answer != .success { throw Verdict.wrong("the button of the panel answers \(answer.rawValue)") }
    return true
  }

  // MARK: the files

  /// A file is told once it was read, one that cannot be read is an error, and a folder of somebody else stays as it is.
  private func filesKept() throws {
    try open("panel-open", "appkit")
    main { self.sweep.stage!.chose(Files.folder!.appendingPathComponent("absent.txt")) }
    if !told().hasPrefix("error=") || told().contains("chosen") { throw Verdict.wrong("a file that is not there: journal \(told())") }
    let kept = main { () -> Bool in
      let own = Files.folder!, other = own.appendingPathComponent("sub"), file = other.appendingPathComponent("kept.txt")
      defer { Files.folder = own }
      do { try Data().write(to: file) } catch { return false }
      Files.folder = other
      do { try Files.fill() } catch { return FileManager.default.fileExists(atPath: file.path) }
      return false
    }
    if !kept { throw Verdict.wrong("it empties a folder that is not its own") }
  }

  /// On the disk the marks stand apart from their letters, in the journal they do not.
  private func namesApart() throws {
    try open("panel-open-far", "appkit")
    let (disk, told) = main { () -> ([String], String) in
      let names = (try? FileManager.default.subpathsOfDirectory(atPath: Files.folder!.path)) ?? []
      return (names, names.first { $0.hasSuffix("akhir.txt") }.map { Files.path(Files.folder!.appendingPathComponent($0)) } ?? "")
    }
    let far = main { Files.far }
    if !disk.contains(where: { Array($0.utf8) == Array(far.decomposedStringWithCanonicalMapping.utf8) }) { throw Verdict.wrong("on the disk: \(disk)") }
    if Array(told.utf8) != Array(far.utf8) { throw Verdict.wrong("the file is told as \(told)") }
  }

  // MARK: into another window

  /// The card let go over the box of either window, from where the drag of macOS calls the box on: only one that has asked for
  /// such cards is called. The way there needs the real pointer.
  private func carriedAcross(_ id: String, _ kit: String) throws {
    try open(id, kit)
    if main({ self.named("Card").count }) != 1 { throw Verdict.wrong("no \"Card\"") }
    guard kit == "appkit" else { return }
    func drop(second: Bool) throws -> Bool {
      let box = main { () -> DropBox? in
        let stage = self.sweep.stage!, window = second ? stage.others[0] : stage.window
        return window.contentView.flatMap { self.first(DropBox.self, in: $0) }
      }
      guard let box else { throw Verdict.wrong("no box") }
      return main { box.registeredDraggedTypes.contains(pieceType) && { box.enter(.zero); return box.drop(.zero) }() }
    }
    let dead = id == "drag-across-dead"
    if try drop(second: true) == dead || told() != (dead ? "" : "moved=second") { throw Verdict.wrong("let go in \"Second\": journal \(told())") }
    if dead, try !drop(second: false) || told() != "moved=main" { throw Verdict.wrong("let go in the main window: journal \(told())") }
    if id == "drag-across-window" {
      let missed = main { () -> [NSPoint] in
        let content = self.sweep.stage!.others[0].contentView!, box = self.first(DropBox.self, in: content), size = content.frame.size
        return [NSPoint(x: 8, y: 8), NSPoint(x: size.width - 8, y: size.height - 8), NSPoint(x: size.width / 2, y: size.height / 2)].filter { at in content.hitTest(at)?.isDescendant(of: box!) != true }
      }
      if !missed.isEmpty { throw Verdict.wrong("\"Second\" takes no card at \(missed)") }
    }
  }

  // MARK: reading

  /// The texts that the engine has to tell are there, in this order, and the one it must not tell is there as well. That a text
  /// which was scrolled is seen proves the "top" afterwards.
  func readable(_ scene: [String: Any], _ id: String, _ kit: String) throws {
    guard id.hasPrefix("read-") else { return }
    let secret = id == "read-secret"
    let text = kit == "webkit"
      ? script(id == "read-long" ? "document.querySelector('textarea').value" : secret ? "[...document.querySelectorAll('input')].map((e) => e.value + ' ' + e.type).join('\\n')" : "document.body.innerText") as? String ?? ""
      : main { secret ? self.fieldsHeld : Element(object: self.sweep.stage!.window).all().map(self.told(of:)).joined(separator: "\n") }
    var at = text.startIndex
    for want in (scene["tells"] as? [String] ?? []).map({ $0 == "(password left out)" ? "Rahasia-77 password" : $0 }) {
      guard let there = text.range(of: want, range: at..<text.endIndex) else { throw Verdict.wrong("no \"\(want)\" after \(text.distance(from: text.startIndex, to: at)) characters") }
      at = there.upperBound
    }
    guard id == "read-long" else { return }
    func place() -> String? { kit == "webkit" ? script("window.sweepHolds()") as? String : main { self.sweep.stage!.holds } }
    if place() != "top" { throw Verdict.wrong("holds \(place() ?? "null") at the start") }
    if kit == "webkit" { _ = script("document.querySelector('textarea').scrollTop = 400") } else {
      main { let area = self.first(NSScrollView.self, in: self.sweep.stage!.window.contentView!)!; area.contentView.scroll(to: NSPoint(x: 0, y: 400)) }
    }
    if !until(1.5, { !told().isEmpty }) || place() != "scrolled" { throw Verdict.wrong("scrolled by hand: holds \(place() ?? "null"), journal \(told())") }
    try open(id, kit)
  }

  /// A row as its cells with tabs between them, a text area as its whole text.
  @MainActor private func told(of it: Element) -> String {
    switch it.role {
    case "AXRow": (it.read("accessibilityChildren") as? [NSObject] ?? []).map { Element(object: $0).all().flatMap(\.names).first ?? "" }.joined(separator: "\t")
    case "AXTextArea": it.read("accessibilityValue") as? String ?? ""
    default: ""
    }
  }
  /// What the fields of the program really hold, and which of them macOS calls a password.
  @MainActor private var fieldsHeld: String {
    Element(object: sweep.stage!.window).all().compactMap { $0.view as? NSTextField }.filter(\.isEditable).map { field in
      field.stringValue + (field.cell?.accessibilitySubrole() == .secureTextField ? " password" : " text")
    }.joined(separator: "\n")
  }
}
