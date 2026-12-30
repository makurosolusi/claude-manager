import SwiftUI

// The scenes in SwiftUI for what a hand does. The times and the rows in view are measured as in AppKitHands.swift.

private struct MicButton: View {
  @ObservedObject var s: Stage
  @State private var since: TimeInterval?
  private let size = CGSize(width: 120, height: 40)
  var body: some View {
    Text("Mic").frame(width: size.width, height: size.height)
      .background(RoundedRectangle(cornerRadius: 6).fill(since == nil ? Color(nsColor: .controlColor) : .accentColor))
      .overlay(RoundedRectangle(cornerRadius: 6).stroke(.separator))
      .contentShape(Rectangle())
      .gesture(DragGesture(minimumDistance: 0).onChanged { _ in if since == nil { since = now } }.onEnded { end in
        // Let go beside it is no press, as with every button.
        if CGRect(origin: .zero, size: size).contains(end.location) { s.wasDown(since: since) }
        since = nil
      })
      .accessibilityElement(children: .ignore).accessibilityLabel("Mic").accessibilityAddTraits(.isButton)
      .accessibilityAction { s.wasDown(since: nil) }
    Text(s.note)
  }
}

private struct Steps: View {
  @ObservedObject var s: Stage
  @FocusState private var on: Bool
  var body: some View {
    Button("Steps") { on = true; s.note = "Press the right arrow" }
    Text(s.note)
    Text("Count \(s.count)").padding(12).frame(width: 240, height: 60, alignment: .topLeading).border(.separator)
      .focusable().focused($on)
      .onKeyPress(.rightArrow, phases: .down) { _ in s.count += 1; s.say("counted", "\(s.count)"); return .handled }
  }
}

private struct Talk: View {
  @ObservedObject var s: Stage
  @FocusState private var on: Bool
  @State private var since: TimeInterval?
  var body: some View {
    GroupBox("Talk") { Text(s.note).frame(width: 220, height: 60, alignment: .topLeading) }
      .focusable().focused($on)
      .onKeyPress(.space, phases: .all) { key in
        if key.phase == .down { since = now }
        if key.phase == .up, since != nil { s.wasDown(since: since); since = nil }
        return .handled // also the repeats of a held key, which are no presses
      }
      .onAppear { on = true }
  }
}

private struct Across: View {
  @ObservedObject var s: Stage
  let value: String
  var card = false
  var body: some View {
    if card, s.pick.isEmpty { Text("Card").frame(width: 80, height: 30).background(Color(nsColor: .selectedControlColor)).draggable("Card") }
    GroupBox("Box") { Text(s.pick == value ? "Card is in" : " ").frame(width: 220, height: 130, alignment: .topLeading) }
      .dropDestination(for: String.self) { items, _ in
        guard items == ["Card"] else { return false }
        s.pick = value
        s.say("moved", value)
        return true
      }
  }
}

@MainActor private func inside<V: NSView>(_ type: V.Type, _ view: NSView?) -> V? {
  view as? V ?? view?.subviews.lazy.compactMap { inside(type, $0) }.first
}

@MainActor private func list(_ look: Look, atEnd: Bool = false) -> Maker {
  ui({ s in s.watchRows(look, atEnd: atEnd) { [weak s] in inside(NSTableView.self, s?.window.contentView) } }) { s in
    List(listed, id: \.self, selection: Binding<String?>(
      get: { s.pick.isEmpty ? nil : s.pick },
      set: { if ($0 ?? "") != s.pick { s.pick = $0 ?? ""; s.say("marked", s.pick) } }
    )) { Text($0) }.accessibilityLabel("List").frame(width: 400, height: 300)
  }
}

@MainActor let swiftUIHands: [String: Maker] = [
  "click-three": ui({ s in s.texts["Letter"] = paragraphs.joined(separator: "\n"); s.watchMarks(withoutBreak) }) { s in
    TextEditor(text: Binding(get: { s.texts["Letter"] ?? "" }, set: { s.texts["Letter"] = $0 }))
      .font(.system(size: 13)).autocorrectionDisabled().accessibilityLabel("Letter").frame(width: 400, height: 160)
  },
  "press-hold": ui { s in MicButton(s: s) },
  "menu-right-ctrl": ui { s in
    Button { s.say("pressed", "Notes") } label: { Text("Notes").frame(width: 140, height: 40) }
      .contextMenu { Button("Rename") { s.say("pressed", "Rename"); s.shown = true } }
    if s.shown { Text("Renamed") }
  },
  "scroll-bottom": list(.last), "scroll-top": list(.first),
  "scroll-to": list(.item(120)), "scroll-to-up": list(.item(120), atEnd: true), "scroll-to-none": list(.item(999)),
  "drag-across": { s in
    makeRoom(s)
    openBeside(s, "Second", ui { Across(s: $0, value: "second") }(s))
    return ui { Across(s: $0, value: "main", card: true) }(s)
  },
  "panel-open": ui { s in
    Button("Choose file") { s.on = true }
      .fileImporter(isPresented: Binding(get: { s.on }, set: { s.on = $0 }), allowedContentTypes: [.plainText]) { got in
        do { s.chose(try got.get()) } catch { s.say("error", error.localizedDescription) }
      }
      .fileDialogDefaultDirectory(Files.folder?.appendingPathComponent(Files.first ?? ""))
    Text(s.note)
  },
  "key-repeat": ui { s in Steps(s: s) }, "key-hold": ui { s in Talk(s: s) },
]
