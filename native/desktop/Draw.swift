// `draw`: its limits, where its lines lie on the screen, and what they may lie on. Nothing here looks or presses by itself, so the trial can check it.
import AppKit

let strokesMax = 400, pointsMax = 20_000 // STROKES_MAX, POINTS_MAX
private let gapDefault = 6
/// Finding out what lies under every start and end may take this long in one look.
private let groundNs: UInt64 = 1_000_000_000
private let finderId = "com.apple.finder"

func strokes(_ v: Any?) throws -> [[CGPoint]] {
  guard let all = v as? [[Any]], (1...strokesMax).contains(all.count) else { throw bad("A drawing has 1 to \(strokesMax) lines.") }
  guard all.allSatisfy({ $0.count >= 2 }) else { throw bad("Each line needs at least two points.") }
  guard all.reduce(0, { $0 + $1.count }) <= pointsMax else { throw bad("The drawing has more than \(pointsMax) points.") }
  return try all.map { try $0.map { p in
    guard let p = p as? [Any], p.count == 2, let x = number(p[0]), let y = number(p[1]) else { throw bad("Each point of a drawing is two numbers.") }
    return CGPoint(x: x, y: y)
  } }
}

/// Milliseconds between two points.
func gapMs(_ v: Any?) throws -> Int {
  guard let v else { return gapDefault }
  guard let ms = integer(v), (1...20).contains(ms) else { throw bad("gapMs is 1 to 20.") }
  return ms
}

/// What a point may take on top of its gap, what a line and an act may take on top of their points, and the most an act may take, in ms:
/// about half as much again as they do take. `helperMs` in src/server/desktop.step.ts has the same formula and waits a little longer.
private let pointExtraMs = 9, lineMs = 300, restMs = 3_000, drawingMaxMs = 110_000
/// How long an `act` with a drawing may take; nil for any other message. What is wrong in it is said later, by `Act`.
func drawingMs(_ message: Json) -> UInt64? {
  guard message["m"] as? String == "act", let act = message["act"] as? Json, act["verb"] as? String == Act.Verb.draw.rawValue else { return nil }
  let all = act["strokes"] as? [[Any]] ?? [], points = all.reduce(0) { $0 + $1.count }
  return UInt64(min(drawingMaxMs, points * (((try? gapMs(message["gapMs"])) ?? gapDefault) + pointExtraMs) + all.count * lineMs + restMs))
}

/// The points as they are sent. Some programs keep only every third, so a start, an end and a corner over 20° go out three times. The
/// dashboard, which knows the curves, does that itself: a line whose start comes three times stays as it is.
func sentPoints(_ line: [CGPoint]) -> [CGPoint] {
  if line.count > 2 && line[0] == line[1] && line[1] == line[2] { return line }
  let limit = cos(20 * Double.pi / 180)
  var out: [CGPoint] = [], before: CGVector?
  for (i, p) in line.enumerated() {
    /// The way on; nil where the same point comes once more.
    let next = i + 1 < line.count && line[i + 1] != p ? CGVector(dx: line[i + 1].x - p.x, dy: line[i + 1].y - p.y) : nil
    var turns = i == 0 || i == line.count - 1
    if let a = before, let b = next { turns = turns || (a.dx * b.dx + a.dy * b.dy) / (hypot(a.dx, a.dy) * hypot(b.dx, b.dy)) < limit }
    out += Array(repeating: p, count: turns ? 3 : 1)
    before = next ?? before
  }
  return out
}

/// The lines in global points: from the corner of the element they are for, else from pixels of the picture and the area it shows.
func onScreen(_ lines: [[CGPoint]], _ frame: CGRect?, picture: (px: CGSize, area: CGRect)?) throws -> [[CGPoint]] {
  if let frame { return lines.map { $0.map { CGPoint(x: frame.minX + $0.x, y: frame.minY + $0.y) } } }
  guard let (px, area) = picture else { throw bad("This look at the screen has no picture; use an element number.") }
  let sx = area.width / px.width, sy = area.height / px.height
  return lines.map { $0.map { CGPoint(x: area.minX + $0.x * sx, y: area.minY + $0.y * sy) } }
}

// MARK: what lies under it

private let taken: Set<String> = pressable.union(fieldRoles).union([kAXRowRole, "AXCell", kAXMenuRole, kAXMenuBarRole])

/// Reads the elements for `ground`; the trial has made-up ones. `up` starts with the element itself, innermost first.
struct Below {
  let hit: (CGPoint) throws -> AXUIElement, up: (AXUIElement) -> [(el: AXUIElement, role: String)]

  /// What keeps a line on `canvas` from starting or ending where `el` is: the role of something else, or of something pressable on it.
  func blocker(_ el: AXUIElement, on canvas: AXUIElement) -> String? {
    if CFEqual(el, canvas) { return nil }
    let all = up(el)
    guard let i = all.firstIndex(where: { CFEqual($0.el, canvas) }) else { return all.first?.role ?? "unknown element" }
    return all[..<i].first { taken.contains($0.role) }?.role
  }
}

/// The element all lines start and end on: `given`, or what lies under the first point. All points lie inside of `window`.
func ground(_ lines: [[CGPoint]], window: CGRect, bundleId: String, given: AXUIElement?, _ under: Below) throws -> AXUIElement {
  if bundleId == finderId { throw bad("There is no drawing in Finder: it would move files.") }
  guard let first = lines.first?.first else { throw bad("The drawing has no points.") }
  guard lines.allSatisfy({ $0.allSatisfy(window.contains) }) else { throw bad("A point of the drawing lies outside of the window.") }
  let end = nowNs() + groundNs, canvas = try given ?? under.hit(first)
  // Whatever it lies in gets the press too: a picture in a button is the button, and a link counts however deep in it the canvas is.
  if let role = under.up(canvas).first(where: { taken.contains($0.role) })?.role { throw bad("There is an \(role) here: a line would press it.") }
  for p in lines.flatMap({ [$0[0], $0[$0.count - 1]] }) {
    guard nowNs() < end else { throw bad("The drawing has too many lines for one step here.") }
    if let role = under.blocker(try under.hit(p), on: canvas) { throw bad("A line starts or ends on something else, an \(role).") }
  }
  return canvas
}
