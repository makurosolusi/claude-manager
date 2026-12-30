import AppKit
import UniformTypeIdentifiers

// The scenes in AppKit that end in another window: the Open and Save windows of macOS, and a drag into a second window. What the
// program got is told by the address that the panel gave it, once the file was really read or written, never by what was asked for.

/// The folder of this run, `--files`. Every panel scene finds the same files in it.
@MainActor enum Files {
  static var folder = argument("--files")
  /// What a panel has chosen when it opens, in place of the wrong file. Only `--check` sets it: an open panel takes no other from inside.
  static var first: String?
  static let far = "Foto März 1/Übersicht – akhir.txt"
  static let all = ["right.txt", "wrong.txt", far]
  static func text(_ name: String) -> String { "The text of \(name)" }

  struct Wrong: LocalizedError { let errorDescription: String? }
  /// Empties it only when it is ours, by the mark that lies in it, and never a folder that somebody named by mistake.
  static func fill() throws {
    guard let folder else { throw Wrong(errorDescription: "--files is missing") }
    let disk = FileManager.default, mark = ".sweep-test", there = try disk.contentsOfDirectory(atPath: folder.path)
    guard there.isEmpty || there.contains(mark) else { throw Wrong(errorDescription: "the folder is not empty") }
    for name in there where name != mark { try disk.removeItem(at: folder.appendingPathComponent(name)) }
    try Data().write(to: folder.appendingPathComponent(mark))
    try disk.createDirectory(at: folder.appendingPathComponent("sub"), withIntermediateDirectories: false)
    for name in all {
      // On the disk with the marks apart from their letters, as older programs leave them.
      let file = URL(fileURLWithPath: folder.path + "/" + name.decomposedStringWithCanonicalMapping)
      try disk.createDirectory(at: file.deletingLastPathComponent(), withIntermediateDirectories: true)
      try Data(text(name).utf8).write(to: file)
    }
  }
  /// The path inside the folder; the whole one of a file that lies elsewhere.
  static func path(_ file: URL) -> String {
    let whole = file.resolvingSymlinksInPath().path, start = (folder?.resolvingSymlinksInPath().path ?? "") + "/"
    return (whole.hasPrefix(start) ? String(whole.dropFirst(start.count)) : whole).precomposedStringWithCanonicalMapping
  }
}

/// The panels on the screen, whoever opened them. An Open panel is a Save panel too.
@MainActor var openPanels: [NSSavePanel] { NSApp.windows.compactMap { $0 as? NSSavePanel }.filter(\.isVisible) }

extension Stage {
  /// What the panel answered. `use` reads or writes the file.
  func got(_ event: String, _ file: URL?, _ use: (URL) throws -> Void) {
    guard let file else { return }
    do { try use(file) } catch { return say("error", error.localizedDescription) }
    say(event, Files.path(file))
    note = "Has \(file.lastPathComponent)"
  }
  func chose(_ file: URL?) { got("chosen", file) { _ = try Data(contentsOf: $0) } }
}

@MainActor func openPanel(_ kind: UTType = .plainText) -> NSOpenPanel {
  let panel = NSOpenPanel()
  panel.allowedContentTypes = [kind]
  // An address of a file opens its folder with the file chosen, so that the button is on before anybody chose.
  panel.directoryURL = Files.folder?.appendingPathComponent(Files.first ?? (kind == .plainText ? "wrong.txt" : ""))
  return panel
}

@MainActor private func opening(asSheet: Bool = false, _ kind: UTType = .plainText) -> Maker {
  { s in
    let line = label("")
    return column(button(s, "Choose file") { [unowned s] in
      let panel = openPanel(kind), done = { (answer: NSApplication.ModalResponse) in
        s.chose(answer == .OK ? panel.url : nil)
        line.stringValue = s.note
      }
      if asSheet { panel.beginSheetModal(for: s.window, completionHandler: done) } else { panel.begin(completionHandler: done) }
    }, line)
  }
}

@MainActor private func saving(holds: Bool = false) -> Maker {
  { s in
    let line = label("")
    if holds { s.seen = { Files.folder.flatMap { try? String(contentsOf: $0.appendingPathComponent("right.txt"), encoding: .utf8) } ?? "no file" } }
    return column(button(s, "Save copy") { [unowned s] in
      let panel = NSSavePanel(), start = Files.folder?.appendingPathComponent(Files.first ?? "Untitled.txt")
      panel.allowedContentTypes = [.plainText]
      (panel.directoryURL, panel.nameFieldStringValue) = (start?.deletingLastPathComponent(), start?.lastPathComponent ?? "")
      panel.begin { answer in
        s.got("saved", answer == .OK ? panel.url : nil) { try Data("A copy".utf8).write(to: $0) }
        line.stringValue = s.note
      }
    }, line)
  }
}

/// A box in both windows, or `whole`: the second one takes the card wherever it is let go.
@MainActor private func across(takes: Bool = true, whole: Bool = false) -> Maker {
  { s in
    let card = piece("Card")
    @MainActor func box(_ value: String, _ size: NSSize) -> DropBox {
      let box = sized(DropBox(), size.width, size.height)
      box.title = "Box"
      if takes || value == "main" { box.takes(card) { _ in s.say("moved", value); return true } }
      return box
    }
    let other = box("second", whole ? besideSize : NSSize(width: 240, height: 160))
    if whole { other.titlePosition = .noTitle }
    makeRoom(s)
    openBeside(s, "Second", whole ? other : column(other))
    return column(card, box("main", NSSize(width: 240, height: 160)))
  }
}

@MainActor let appKitPanels: [String: Maker] = [
  "drag-across": across(), "drag-across-dead": across(takes: false), "drag-across-window": across(whole: true),
  "panel-open": opening(), "panel-open-sheet": opening(asSheet: true), "panel-open-far": opening(), "panel-open-near": opening(),
  "panel-open-kind": opening(.png), "panel-none": opening(), "panel-save": saving(), "panel-save-exists": saving(holds: true),
]
