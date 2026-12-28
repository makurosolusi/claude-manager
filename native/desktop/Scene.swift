// Which windows a picture for the agent shows, which part of the screen that is, and where on an element to press. Only sums, so the trial can check them.
import AppKit

/// The window in front with the menus, popovers and sheets that lie over it. `area` is what the picture shows, in global points: every
/// place in the picture is worked out from it, never from the window's own frame.
struct Scene {
  /// Front to back; the last one is the window in front, unless it is gone.
  let windows: [Win], area: CGRect
  /// The window alone, as it is even where no display shows it. Else the part of the display that `area` is.
  let whole: Bool

  init(_ id: CGWindowID, frame: CGRect, display: CGRect, all: [Win]) {
    guard let at = all.firstIndex(where: { $0.id == id }) else { windows = []; area = frame; whole = false; return }
    let own = all[at], icons = Int(CGWindowLevelForKey(.statusWindow))
    // A program's icon in the menu bar is a window too, and may touch one below it.
    var rest = all[..<at].filter { w in
      w.pid == own.pid && w.frame.width > 1 && w.frame.height > 1 && !(w.layer == icons && w.frame.minY <= display.minY) && !isNever(pid: w.pid, owner: w.owner, title: w.title)
    }
    // A submenu touches its menu, not always the window.
    var ids: Set<CGWindowID> = [id], places = [frame], grown = true
    while grown {
      let near = rest.filter { w in places.contains { $0.insetBy(dx: -1, dy: -1).intersects(w.frame) } }
      rest.removeAll { w in near.contains { $0.id == w.id } }
      ids.formUnion(near.map(\.id)); places += near.map(\.frame); grown = !near.isEmpty
    }
    windows = all[...at].filter { ids.contains($0.id) }
    let union = places.dropFirst().filter { !frame.insetBy(dx: -1, dy: -1).contains($0) }.reduce(frame) { $0.union($1) }
    whole = union == frame && !display.contains(frame)
    area = whole ? frame : union.intersection(display)
  }

  func same(_ other: Scene) -> Bool {
    near(area, other.area) && whole == other.whole && windows.map(\.id) == other.windows.map(\.id) && zip(windows, other.windows).allSatisfy { near($0.frame, $1.frame) }
  }
  /// The window drawn at this point; nil where the picture shows nothing, beside a menu that hangs out of its window.
  func window(at p: CGPoint) -> Win? { windows.first { $0.frame.insetBy(dx: -1, dy: -1).contains(p) } }
}

/// The picture of an area this large, `maxWidth` pixels wide at most and never larger than on the display.
func pictureSize(_ area: CGSize, scale: CGFloat, maxWidth: CGFloat) -> (w: Int, h: Int) {
  let s = min(scale, maxWidth / max(1, area.width))
  return (max(1, Int((area.width * s).rounded())), max(1, Int((area.height * s).rounded())))
}

/// The middle of a pixel of a picture, on the screen. Compared before it becomes a whole number: a huge one would end the program.
func pixelPoint(_ x: CGFloat, _ y: CGFloat, picture: CGSize, of area: CGRect) throws -> CGPoint {
  guard x >= 0, y >= 0, x < picture.width, y < picture.height else { throw bad("The pixel lies outside the picture.") }
  return CGPoint(x: area.minX + (x + 0.5) * area.width / picture.width, y: area.minY + (y + 0.5) * area.height / picture.height)
}

/// Where to try an element. Its middle first; a checkbox can count its label in, so the left end comes second; a link over two lines
/// has its words at the right end of the first and the left end of the last one.
func pressPoints(_ f: CGRect) -> [CGPoint] {
  let left = f.minX + min(8, f.width / 2), right = f.maxX - min(8, f.width / 2), high = f.minY + f.height / 4, low = f.maxY - f.height / 4
  let all = [CGPoint(x: f.midX, y: f.midY), CGPoint(x: left, y: f.midY), CGPoint(x: right, y: high), CGPoint(x: left, y: low), CGPoint(x: right, y: f.midY), CGPoint(x: left, y: high), CGPoint(x: right, y: low)]
  return all.enumerated().filter { i, p in !all[..<i].contains(p) }.map(\.element)
}

/// What lies at a point, seen from the element we want: it or a part of it, a group it is in, or something else.
enum Under { case itself, around, other }
/// The first point where the element itself lies; else the first where macOS names only a group around it, as some programs do for all they show.
func firstPoint(_ points: [CGPoint], _ under: (CGPoint) throws -> Under) rethrows -> CGPoint? {
  var second: CGPoint?
  for p in points {
    switch try under(p) { case .itself: return p; case .around: second = second ?? p; case .other: break }
  }
  return second
}

/// `Probe.enterIn`: the text field that gets an Enter; nil when none has the focus. `up` are the roles around it, innermost first. When
/// they do not lead to a window we cannot tell where it is, so it counts as a page's. What stands in a page's or a password field is never read.
func enterField(role: String, up: [String], secure: Bool, value: () -> String) -> (web: Bool, text: String)? {
  guard [kAXTextFieldRole, kAXTextAreaRole, kAXComboBoxRole].contains(role) else { return nil }
  let web = up.contains("AXWebArea") || !up.contains { [kAXWindowRole, kAXSheetRole, kAXApplicationRole].contains($0) }
  return (web, web || secure ? "" : String(value().prefix(300)))
}
