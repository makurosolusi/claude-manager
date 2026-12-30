import SwiftUI

// The scenes of scenes.json in SwiftUI. Every event is written by the control's action or by the `set` of its binding.

struct Root<Content: View>: View {
  @ObservedObject var s: Stage
  let make: (Stage) -> Content
  var body: some View {
    VStack(alignment: .leading, spacing: 12) { make(s) }.padding(20).frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .topLeading)
  }
}

/// `setup` runs once, `view` again after each change of the stage.
@MainActor func ui<Content: View>(_ setup: @escaping (Stage) -> Void = { _ in }, @ViewBuilder _ view: @escaping (Stage) -> Content) -> Maker {
  { s in
    setup(s)
    let host = NSHostingView(rootView: Root(s: s, make: view))
    host.sizingOptions = [] // the window keeps its size whatever the scene needs
    return host
  }
}

extension Stage {
  // SwiftUI also sets what a binding holds already (a field does when it gets or loses the keyboard). That is no change.
  fileprivate func bind<T: Equatable>(_ path: ReferenceWritableKeyPath<Stage, T>, _ set: @escaping (T) -> Void = { _ in }) -> Binding<T> {
    Binding(get: { self[keyPath: path] }, set: { if $0 != self[keyPath: path] { self[keyPath: path] = $0; set($0) } })
  }

  fileprivate func text(_ name: String, tell: @escaping (String) -> String = { $0 }) -> Binding<String> {
    Binding(get: { self.texts[name] ?? "" }, set: { if $0 != self.texts[name] { self.texts[name] = $0; self.say("text", tell($0)) } })
  }

  /// Three characters at most. Cut one turn later: a field whose binding answers with the same text as before goes on showing the longer one.
  fileprivate var short: Binding<String> {
    Binding(get: { self.texts["Short"] ?? "" }, set: { text in
      guard text != self.texts["Short"] else { return }
      self.texts["Short"] = text
      guard text.count > 3 else { return self.say("text", text) }
      timer(0) { self.texts["Short"] = String(text.prefix(3)); self.say("text", String(text.prefix(3))) }
    })
  }
}

@MainActor private func holding(_ texts: KeyValuePairs<String, String>) -> (Stage) -> Void {
  { s in
    s.fields = texts.map(\.key)
    s.texts = Dictionary(texts.map { ($0.key, $0.value) }, uniquingKeysWith: { $1 })
  }
}

@MainActor private let counter: Maker = ui { s in
  Button("Add one") { s.press() }
  Text("Count \(s.count)")
}

@MainActor private func ticking(_ s: Stage) { s.every(200) { s.clock += 1 } }

@MainActor private func check(_ start: Bool) -> Maker {
  ui({ $0.on = start }) { s in Toggle("Show grid", isOn: s.bind(\.on) { s.say("toggled", $0 ? "on" : "off") }) }
}

@MainActor private func named(_ start: String = "") -> Maker {
  ui(holding(["Name": start])) { s in Form { TextField("Name", text: s.text("Name")).frame(width: 300) } }
}

/// The text area "Notes" that already holds the letter.
@MainActor private let notes: Maker = ui({ s in holding(["Notes": letter])(s); s.watchMarks() }) { s in
  Text("Notes")
  TextEditor(text: s.text("Notes")).autocorrectionDisabled().accessibilityLabel("Notes").frame(width: 400, height: 200)
}

private struct StillVolume: NSViewRepresentable {
  let s: Stage
  func makeNSView(context: Context) -> NSSlider { volume(s, still: true) }
  func updateNSView(_ view: NSSlider, context: Context) {}
}

@MainActor private func dated(_ name: String, _ start: String, _ format: String, _ parts: DatePickerComponents) -> Maker {
  ui({ $0.date = dates(format).date(from: start)!; $0.known["set"] = start }) { s in
    DatePicker(name, selection: s.bind(\.date) { s.changed("set", dates(format).string(from: $0)) }, displayedComponents: parts).fixedSize()
  }
}

@MainActor private func files(_ names: [String]) -> Maker {
  ui { s in
    Text("Files")
    List(names, id: \.self, selection: s.bind(\.marks) { marked in s.say("marked", names.filter(marked.contains).joined(separator: ", ")) }) { Text($0) }
      .accessibilityLabel("Files").frame(width: 300, height: 300)
  }
}

/// A list that marks one row at most.
@MainActor private func rows<Row: View>(_ s: Stage, _ count: Int, @ViewBuilder _ row: @escaping (String) -> Row) -> some View {
  List((1...count).map { "Row \($0)" }, id: \.self, selection: Binding<String?>(
    get: { s.pick.isEmpty ? nil : s.pick },
    set: { if ($0 ?? "") != s.pick { s.pick = $0 ?? ""; s.say("marked", s.pick) } }
  ), rowContent: row).accessibilityLabel("Files").frame(width: 400, height: 300)
}

/// 3000 rows, each with a picture, a group and a text, and a button under them: who reads every row never gets to it.
@MainActor private let crowd: Maker = ui { s in
  Text("Files")
  rows(s, 3000) { name in
    HStack {
      Image(systemName: "doc").accessibilityLabel("Document")
      Color.clear.frame(width: 8, height: 8).accessibilityElement(children: .contain)
      Text(name)
    }
  }
  HStack { Button("Close it") { s.say("pressed"); s.note = "Closed" }; Text(s.note) }
}

@MainActor private func picker(_ s: Stage, _ title: String, _ names: [String], _ event: String = "chosen") -> some View {
  Picker(title, selection: s.bind(\.pick) { s.say(event, $0) }) { ForEach(names, id: \.self) { Text($0) } }.fixedSize()
}

/// The button "Stamp" with a value of its own for each window, and a line that counts its presses.
private struct Stamping: View {
  let s: Stage, value: String
  @State private var stamped = 0
  var body: some View {
    Button("Stamp") { s.say("pressed", value); stamped += 1 }
    if stamped > 0 { Text("Stamped \(stamped)") }
  }
}

struct TwoFields: View {
  let s: Stage
  @FocusState private var at: String?
  var body: some View {
    Form { ForEach(["First", "Second"], id: \.self) { TextField($0, text: s.text($0)).focused($at, equals: $0).frame(width: 300) } }
      .onChange(of: at) { if let at { s.say("focused", at) } }
  }
}
@MainActor private let twoFields: Maker = ui(holding(["First": "", "Second": ""])) { s in TwoFields(s: s) }

/// Lies behind the lines and watches the scroll view they are in. A GeometryReader misses a scroll that comes without a gesture.
private struct Watcher: NSViewRepresentable {
  final class Inside: NSView {
    var found: ((NSClipView) -> Void)?
    override func viewDidMoveToWindow() { if window != nil, let clip = enclosingScrollView?.contentView { found?(clip); found = nil } }
  }
  let s: Stage
  func makeNSView(context: Context) -> Inside {
    let view = Inside()
    view.found = { [unowned s] in s.watch($0) }
    return view
  }
  func updateNSView(_ view: Inside, context: Context) {}
}

@MainActor private func lines(from anchor: UnitPoint) -> Maker {
  ui { s in
    ScrollView {
      VStack(alignment: .leading) { ForEach(1...100, id: \.self) { Text("Line \($0)") } }
        .frame(maxWidth: .infinity, alignment: .leading)
        .background(Watcher(s: s))
    }
    .defaultScrollAnchor(anchor)
    .accessibilityLabel("Lines")
    .frame(width: 400, height: 380)
  }
}

@MainActor private let counting: Maker = ui { s in Text("Count \(s.count)") }

@MainActor let swiftUIScenes: [String: Maker] = [
  "button": counter, "button-five": counter,
  "button-clock": ui(ticking) { s in
    Button("Add one") { s.press() }
    HStack { Text("Count \(s.count)"); Text("Clock \(s.clock)") }
  },
  "button-dead": ui { _ in Button("Idle") {} },
  "button-dead-tip": ui { _ in Button("Idle") {}.help("A small tip") },
  "button-dead-clock":ui(ticking) { s in Button("Idle") {}; Text("Clock \(s.clock)") },
  "button-quiet": ui { s in Button("Quiet") { s.say("pressed") } },
  "button-late": ui { s in
    Button("Slow") { s.say("pressed"); s.after(1500) { s.shown = true } }
    if s.shown { Text("Finished") }
  },
  "button-gone": ui({ $0.shown = true }) { s in
    if s.shown { GroupBox { Button("Close card") { s.say("pressed"); s.shown = false }.padding(30) } }
  },
  "button-renames": ui { s in Button(s.on ? "Finish" : "Begin") { s.say("pressed"); s.on = true } },
  "button-window": ui { s in Button("Close this") { s.closeWindow() } },
  "button-grows": ui { s in Button("Grow") { s.growWindow() } },
  "button-sheet": ui { s in
    Button("Open sheet") { s.say("pressed"); s.shown = true }
      .sheet(isPresented: s.bind(\.shown)) { Text("Sheet is here").frame(width: 300, height: 120) }
  },
  "alert-button": ui({ s in timer(0) { s.shown = true } }) { s in
    Color.clear.alert("Save it without a site?", isPresented: s.bind(\.shown)) {
      Button("Add site") { s.say("pressed", "Add site") }
      Button("Go on") { s.say("pressed", "Go on") }
    }
  },
  "button-popover": ui { s in
    Button("Info") { s.say("pressed"); s.shown = true }
      .popover(isPresented: s.bind(\.shown)) { Text("Popover is here").padding(20) }
  },
  "button-busy": ui { s in
    Button("Work") { s.work() }
    if s.shown { Text("Worked") }
  },
  "button-off": ui { s in Button("Off now") { s.say("pressed") }.disabled(true) },
  "button-under": ui { s in
    ZStack {
      Button("Under") { s.say("pressed") }
      Rectangle().fill(Color(nsColor: .controlColor)).overlay(alignment: .top) { Text("Panel on top").padding(10) }
    }.frame(width: 320, height: 120)
  },
  "button-moves": ui({ s in s.slide { s.place = $0 } }) { s in
    Button("Mover") { s.say("pressed"); s.note = "Caught" }.padding(.leading, s.place)
    Text(s.note)
  },
  "button-arrives": ui({ s in s.after(1000) { s.shown = true } }) { s in
    VStack { if s.shown { Button("Arrives") { s.say("pressed"); s.note = "Welcome" } } }.frame(height: 30)
    Text(s.note)
  },
  "button-second": ui { s in
    ForEach(1...3, id: \.self) { n in HStack { Text("Row \(n)"); Button("Pick") { s.say("pressed", "\(n)"); s.note = "Chosen \(n)" } } }
    Text(s.note)
  },
  "button-far": ui { s in
    ScrollView {
      VStack(alignment: .leading) { ForEach(1...40, id: \.self) { n in Button("Item \(n)") { s.say("pressed", "\(n)"); s.note = "Chosen \(n)" } } }.frame(maxWidth: .infinity, alignment: .leading)
    }.frame(width: 300, height: 380)
    Text(s.note)
  },
  "link": ui { s in
    Link("Read more", destination: URL(string: "https://sweep.invalid/more")!)
      .environment(\.openURL, OpenURLAction { _ in s.say("pressed"); s.shown = true; return .handled }) // never the browser
    if s.shown { Text("More is here") }
  },
  "check-on": check(false), "check-already": check(true), "check-off": check(true),
  "radio": ui({ $0.pick = "Low" }) { s in picker(s, "Level", ["Low", "Medium", "High"]).pickerStyle(.radioGroup) },
  "segments": ui({ $0.pick = "One" }) { s in picker(s, "Part", ["One", "Two", "Three"]).pickerStyle(.segmented) },
  "popup": ui({ $0.pick = "Red" }) { s in picker(s, "Colour", ["Red", "Green", "Blue"]).pickerStyle(.menu) },
  "tab": ui({ $0.pick = "General" }) { s in
    TabView(selection: s.bind(\.pick) { s.say("chosen", $0) }) {
      Text("General is here").tabItem { Text("General") }.tag("General")
      Text("Details are here").tabItem { Text("Details") }.tag("Details")
    }.frame(width: 420, height: 240)
  },
  "menu-right": ui { s in
    Button { s.say("pressed", "Card") } label: { Text("Card").frame(width: 140, height: 40) }
      .contextMenu { Button("Mark") { s.say("pressed", "Mark"); s.shown = true } }
    if s.shown { Text("Marked") }
  },
  "menu-dead": ui { s in
    Button { s.say("pressed", "Card") } label: { Text("Card").frame(width: 140, height: 40) }
      .contextMenu { Button("Mark") {} }
  },
  "more": ui { s in
    DisclosureGroup("Options", isExpanded: s.bind(\.on) { s.say("toggled", $0 ? "on" : "off") }) { Text("Options are here") }.frame(width: 300)
  },
  "row": ui { s in
    List(["Row 1", "Row 2", "Row 3", "Row 4", "Row 5"], id: \.self, selection: Binding<String?>(
      get: { s.pick.isEmpty ? nil : s.pick },
      set: { s.pick = $0 ?? ""; if let row = $0 { s.say("chosen", row) } }
    )) { Text($0) }.frame(width: 300, height: 200)
  },
  "fill": named(), "fill-over": named("Old text"), "fill-same": named("Rina"), "fill-accents": named(), "type": named(), "type-unicode": named(),
  "text-select": notes, "text-select-long": notes, "text-caret": notes, "text-caret-before": notes, "text-replace": notes, "key-caret": notes, "key-mark": notes,
  "pick": ui({ $0.pick = "Green" }) { s in picker(s, "Colour", ["Red", "Green", "Blue"], "picked").pickerStyle(.menu) },
  "pick-long": ui({ $0.pick = "Town 1" }) { s in picker(s, "Town", (1...60).map { "Town \($0)" }, "picked").pickerStyle(.menu) },
  "set-slider": ui({ $0.amount = 10; $0.known["set"] = "10" }) { s in
    HStack {
      Slider(value: s.bind(\.amount) { s.changed("set", number($0)) }, in: 0...100) { Text("Volume") }.frame(width: 360)
      Text(number(s.amount))
    }
  },
  "set-slider-dead": ui { s in HStack { Text("Volume"); StillVolume(s: s).frame(width: 300) } },
  "set-stepper": ui({ $0.amount = 3 }) { s in
    HStack { Stepper("Count", value: s.bind(\.amount) { s.say("set", number($0)) }, in: 0...20); Text(number(s.amount)) }
  },
  "set-date": dated("Date", "2026-01-05", "yyyy-MM-dd", .date), "set-time": dated("Time", "09:00", "HH:mm", .hourAndMinute),
  "rows-many": files(["a.txt", "b.txt", "c.txt", "d.txt", "e.txt"]), "rows-far": ui { s in Text("Files"); rows(s, 200) { Text($0) } },
  "crowd-button": crowd, "crowd-row": crowd, "crowd-far": crowd,
  // Built by hand: the triangle of a DisclosureGroup cannot be given a name.
  "outline-open": ui(holding(["Trips": ""])) { s in
    List(selection: Binding<String?>(get: { s.texts["Trips"].flatMap { $0.isEmpty ? nil : $0 } }, set: { s.texts["Trips"] = $0 ?? "" })) {
      HStack {
        Button { s.on.toggle(); if s.on { s.say("opened", "Trips") } } label: { Image(systemName: s.on ? "chevron.down" : "chevron.right") }
          .buttonStyle(.plain).accessibilityLabel("Open Trips")
        Text("Trips")
      }.tag("Trips")
      if s.on { Text("Bali").padding(.leading, 24).tag("Bali") }
    }.frame(width: 300, height: 200)
  },
  "fill-three": ui(holding(["Name": "", "City": "", "Street": ""])) { s in
    Form { ForEach(["Name", "City", "Street"], id: \.self) { name in TextField(name, text: s.text(name) { "\(name): \($0)" }).frame(width: 300) } }
  },
  "fill-cut": ui(holding(["Short": ""])) { s in Form { TextField("Short", text: s.short).frame(width: 300) } },
  "fill-lines": ui(holding(["Notes": ""])) { s in
    Text("Notes")
    TextEditor(text: s.text("Notes")).accessibilityLabel("Notes").frame(width: 400, height: 200)
  },
  "win-two": { s in
    makeRoom(s)
    openBeside(s, "Second", ui { Stamping(s: $0, value: "second") }(s))
    return ui { Stamping(s: $0, value: "first") }(s)
  },
  "focus": twoFields, "tab-key": twoFields,
  "enter-key": ui(holding(["Item": ""])) { s in
    Form { TextField("Item", text: s.text("Item")).frame(width: 300).onSubmit { s.say("entered"); s.shown = true } }
    if s.shown { Text("Added") }
  },
  "shortcut": { s in s.tool = ("h", { s.press() }); return counting(s) },
  "shortcut-dead": ui { _ in Text("Nothing listens") },
  "scroll": lines(from: .top), "scroll-end": lines(from: .bottom),
  "wait-text": ui({ s in s.after(1000) { s.shown = true; s.say("shown") } }) { s in if s.shown { Text("Ready for you, Rina") } },
  "wait-gone": ui({ s in s.after(1000) { s.on = true; s.say("gone") } }) { s in if !s.on { Text("Loading") } },
  "wait-never": ui { _ in Text("Nothing comes") },
  "double": ui { s in
    Button { s.clicked() } label: { Text("Card").frame(width: 140, height: 40) }
    Text(s.note)
  },
  "hover": ui({ s in s.avoidPointer() }) { s in
    Button {} label: { Text("Card").frame(width: 140, height: 40) }.onHover { inside in
      if inside { s.say("hovered") }
      s.shown = inside
    }.padding(.top, s.place)
    if s.shown { Text("Hint is here") }
  },
].merging(swiftUIHands) { $1 }
