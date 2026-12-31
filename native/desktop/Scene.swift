// Which windows a picture for the agent shows, which part of the screen that is, and where on an element to press. Only sums, so the trial can check them.
import AppKit

/// The window in front with the menus, popovers and sheets that lie over it. `area` is what the picture shows, in global points: every
/// place in the picture is worked out from it, never from the window's own frame.
struct Scene {
  /// Front to back; the last one is the window in front, unless it is gone.
  let windows: [Win]
  private(set) var area: CGRect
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

  /// The same windows, of which the picture shows only this part.
  func part(_ r: CGRect) -> Scene { var s = self; s.area = r; return s }

  func same(_ other: Scene) -> Bool {
    near(area, other.area) && whole == other.whole && windows.map(\.id) == other.windows.map(\.id) && zip(windows, other.windows).allSatisfy { near($0.frame, $1.frame) }
  }
  /// The window drawn at this point; nil where the picture shows nothing, beside a menu that hangs out of its window.
  func window(at p: CGPoint) -> Win? { windows.first { $0.frame.insetBy(dx: -1, dy: -1).contains(p) } }
}

/// For the owner's picture of window `id`, which is `own`: `all` without the program's other real windows, which may be his. Dialogs, sheets
/// and menus stay. A program that does not name its windows in time is asked again with the next picture.
func withoutOthers(_ all: [Win], _ id: CGWindowID, own: AXUIElement, listed: () -> [AXUIElement],
                   subrole: (AXUIElement) -> AnyObject? = { axValue($0, kAXSubroleAttribute) }, frame: (AXUIElement) -> CGRect? = axFrame) throws -> [Win] {
  let others = try? answered { () -> [CGRect]? in
    let there = listed()
    guard there.contains(where: { CFEqual($0, own) }) else { return nil }
    return there.filter { !CFEqual($0, own) && subrole($0) as? String == kAXStandardWindowSubrole }.compactMap(frame)
  }
  guard let others else { throw Refused(.changed, "The program did not name its windows.") }
  return all.filter { w in w.id == id || !others.contains { near($0, w.frame) } }
}

/// The picture of an area this large, `maxWidth` pixels wide at most and never larger than on the display.
func pictureSize(_ area: CGSize, scale: CGFloat, maxWidth: CGFloat) -> (w: Int, h: Int) {
  let s = min(scale, maxWidth / max(1, area.width))
  return (max(1, Int((area.width * s).rounded())), max(1, Int((area.height * s).rounded())))
}

/// `area` of a `see`: a part of the picture of an earlier look, in that picture's pixels.
struct Zoom {
  let snap: String, x: Double, y: Double, w: Double, h: Double

  init(_ v: Any) throws {
    guard let v = v as? Json, let snap = v["snap"] as? String, let all = v["px"] as? [Any], all.count == 4 else { throw bad("area takes the id of a look and x, y, w, h in pixels of its picture.") }
    let px = all.compactMap(number)
    guard px.count == 4, px.allSatisfy({ $0 >= 0 }) else { throw bad("area takes four numbers in pixels of the picture, none below 0.") }
    self.snap = snap; (x, y, w, h) = (px[0], px[1], px[2], px[3])
  }

  /// Where that part is on the screen, without what lies outside the picture. It starts and ends on whole pixels of the display, so
  /// macOS has nothing to blur.
  func frame(picture: CGSize, of area: CGRect, scale: CGFloat) throws -> CGRect {
    let wide = min(x + w, picture.width) - x, high = min(y + h, picture.height) - y, least = 8.0
    guard wide >= least, high >= least else {
      throw bad("That leaves less than \(Int(least))x\(Int(least)) pixels of the picture, which is \(Int(picture.width))x\(Int(picture.height)).")
    }
    func whole(_ v: CGFloat) -> CGFloat { (v * scale).rounded() / scale }
    let sx = area.width / picture.width, sy = area.height / picture.height
    let width = min(area.width, max(1, whole(wide * sx))), height = min(area.height, max(1, whole(high * sy)))
    return CGRect(x: min(max(area.minX, whole(area.minX + x * sx)), area.maxX - width), y: min(max(area.minY, whole(area.minY + y * sy)), area.maxY - height), width: width, height: height)
  }
}

/// The `maxWidth` that keeps the longer side of a part's picture at 1280 pixels at most.
func partWidth(_ part: CGSize) -> CGFloat { 1280 * min(1, part.width / max(1, part.height)) }

/// The middle of a pixel of a picture, on the screen. Compared before it becomes a whole number: a huge one would end the program.
func pixelPoint(_ x: CGFloat, _ y: CGFloat, picture: CGSize, of area: CGRect) throws -> CGPoint {
  guard x >= 0, y >= 0, x < picture.width, y < picture.height else { throw bad("The pixel lies outside the picture.") }
  return CGPoint(x: area.minX + (x + 0.5) * area.width / picture.width, y: area.minY + (y + 0.5) * area.height / picture.height)
}

/// Where on the screen `Probe.view` looks: where the press will hit, for keys the middle of what has the keyboard, as far as `area` shows it: a long list reaches far below its window. Nil: there is no such place.
func viewMiddle(keys: Bool, focus: CGRect?, press: CGPoint?, in area: CGRect) -> CGPoint? {
  guard keys else { return press }
  return focus.flatMap { let seen = $0.intersection(area); return seen.isEmpty ? nil : CGPoint(x: seen.midX, y: seen.midY) }
}

/// The pixel of a picture of `area` that shows this point; nil: the picture does not show it.
func pixelOf(_ p: CGPoint, picture: CGSize, of area: CGRect) -> [Int]? {
  let x = (p.x - area.minX) * picture.width / area.width, y = (p.y - area.minY) * picture.height / area.height
  guard x >= 0, y >= 0, x < picture.width, y < picture.height else { return nil }
  return [Int(x), Int(y)]
}

/// Where to try an element. Its middle first; a checkbox can count its label in, so the left end comes second; a link over two lines
/// has its words at the right end of the first and the left end of the last one. Of a disclosure triangle only the triangle takes a press, at the
/// left end of what can be as wide as its text.
func pressPoints(_ f: CGRect, role: String = "") -> [CGPoint] {
  if role == kAXDisclosureTriangleRole { return [CGPoint(x: f.minX + min(f.width, f.height) / 2, y: f.midY)] }
  let left = f.minX + min(8, f.width / 2), right = f.maxX - min(8, f.width / 2), high = f.minY + f.height / 4, low = f.maxY - f.height / 4
  let all = [CGPoint(x: f.midX, y: f.midY), CGPoint(x: left, y: f.midY), CGPoint(x: right, y: high), CGPoint(x: left, y: low), CGPoint(x: right, y: f.midY), CGPoint(x: left, y: high), CGPoint(x: right, y: low)]
  return all.enumerated().filter { i, p in !all[..<i].contains(p) }.map(\.element)
}

/// Its four corners, a little inside of them.
func corners(_ f: CGRect) -> [CGPoint] {
  let c = f.insetBy(dx: min(4, f.width / 4), dy: min(4, f.height / 4))
  return [CGPoint(x: c.minX, y: c.minY), CGPoint(x: c.maxX, y: c.minY), CGPoint(x: c.minX, y: c.maxY), CGPoint(x: c.maxX, y: c.maxY)]
}

/// Of how many things beside a control the program is asked whether it can tell them apart.
private let besideMax = 12
private let titleButtons: Set<String> = [kAXCloseButtonSubrole, kAXMinimizeButtonSubrole, kAXZoomButtonSubrole, "AXFullScreenButton"]
/// For a control at whose place the program names only the `window`: whether that means that something covers it. A view without a name of its own answers
/// as the window. So does everything in a program that knows no better, and then it says nothing. `shows`: whether an element answers in its own middle.
func isCovered(_ el: AXUIElement, in parent: AXUIElement, of window: AXUIElement, read: (AXUIElement, String) -> AnyObject?, shows: (AXUIElement) -> Bool) -> Bool {
  let title = axElement(read(window, kAXTitleUIElementAttribute))
  return axElements(read(parent, kAXChildrenAttribute)).prefix(besideMax).contains { other in
    guard !CFEqual(other, el), title.map({ CFEqual($0, other) }) != true, !titleButtons.contains(read(other, kAXSubroleAttribute) as? String ?? "") else { return false }
    return shows(other)
  }
}

extension Act {
  /// What lies over a control and is a part of it, as the arrows of a stepper, is that control. A press goes to one thing only.
  var countsParts: Bool { verb == .set || verb == .pick }
}
/// What lies at a point, seen from the element we want: it or a part of it, a group it is in, or something else.
enum Under { case itself, around, other }
/// `up` is what macOS named at the point and what that lies in, innermost first; `around` the same for the element we want. A button in a
/// row is pressed on its own, so there the row is not reached. `twin`: it is the wanted one once more, as the button that fills a link. `parts`: each
/// part of it is it, as for a control that is set: the arrows of a stepper, the knob of a slider.
func lies(_ up: [AXUIElement], on el: AXUIElement, around: [AXUIElement], parts: Bool = false, role: (AXUIElement) -> String, twin: (AXUIElement) -> Bool) -> Under {
  guard let i = up.firstIndex(where: { CFEqual($0, el) }) else { return around.contains { a in up.first.map { CFEqual(a, $0) } ?? false } ? .around : .other }
  return !parts && up[..<i].contains { pressable.contains(role($0)) && !twin($0) } ? .other : .itself
}
/// For a `fill`: which of these, innermost first, is the field. The text drawn in a field lies on it; a button in it does something else.
func fieldAt(_ roles: [String]) throws -> Int? {
  guard let i = roles.firstIndex(where: fieldRoles.contains) else { return nil }
  if roles[..<i].contains(where: pressable.contains) { throw bad("This is a button in the field, not the field itself.") }
  return i
}
/// The first point where the element itself lies; else the first where macOS names only a group around it, as some programs do for all they show.
func firstPoint(_ points: [CGPoint], _ under: (CGPoint) throws -> Under) rethrows -> CGPoint? {
  var second: CGPoint?
  for p in points {
    switch try under(p) { case .itself: return p; case .around: second = second ?? p; case .other: break }
  }
  return second
}
/// Where to press an element of this place; nil when it is covered. A group around it counts for nothing where something else has the middle and all four corners.
func pressPoint(_ f: CGRect, role: String, _ under: (CGPoint) throws -> Under) rethrows -> CGPoint? {
  let points = pressPoints(f, role: role)
  guard let hit = try firstPoint(points, under) else { return nil }
  if try hit == points[0] || under(hit) == .itself { return hit } // else the middle is something else already
  return try corners(f).allSatisfy { try under($0) == .other } ? nil : hit
}

/// Whether something lies in a web page, by the roles from it upwards. When they do not lead to a window we cannot tell where it is, so it counts as a page's.
func liesInPage(_ up: [String]) -> Bool { up.contains("AXWebArea") || !up.contains { [kAXWindowRole, kAXSheetRole, kAXApplicationRole].contains($0) } }

/// `Probe.enterIn`: the text field that gets an Enter; nil when none has the focus. `up` are the roles around it, innermost first. What
/// stands in a page's or a password field is never read.
func enterField(role: String, up: [String], secure: Bool, value: () -> String) -> (web: Bool, text: String)? {
  guard [kAXTextFieldRole, kAXTextAreaRole, kAXComboBoxRole].contains(role) else { return nil }
  let web = liesInPage(up)
  return (web, web || secure ? "" : String(value().prefix(300)))
}
