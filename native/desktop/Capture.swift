// Pictures: one window for the agent, one display for the owner. What must stay secret is painted black before a picture leaves this file.
import AppKit
import ImageIO
import ScreenCaptureKit
import UniformTypeIdentifiers

private final class Box<T> { var value: T?; var error: Error? }

final class Camera {
  /// One capture at a time, nothing queued behind it.
  private let busy = DispatchSemaphore(value: 1)
  private let fields = SecureFields()

  /// Runs `f` as the only capture; `wait` is how long another one may still take.
  private func alone<T>(wait: Double, _ f: () throws -> T) throws -> T {
    guard busy.wait(timeout: .now() + wait) == .success else { throw Refused(.busy, "The last picture is still being taken.") }
    defer { busy.signal() }
    // Asking ScreenCaptureKit without the permission would make macOS show a question. This only reads.
    guard CGPreflightScreenCaptureAccess() else { throw Refused(.permission, "Screen Recording is off.") }
    return try autoreleasepool(invoking: f)
  }

  /// One ScreenCaptureKit call; 2 seconds at most.
  private func call<T>(_ start: (@escaping (T?, Error?) -> Void) -> Void) throws -> T {
    let box = Box<T>(), done = DispatchSemaphore(value: 0)
    start { box.value = $0; box.error = $1; done.signal() }
    guard done.wait(timeout: .now() + 2) == .success else { throw Refused(.helper, "macOS gave no picture in time.") }
    if let v = box.value { return v }
    let e = box.error as NSError?
    if e?.domain == SCStreamErrorDomain && e?.code == SCStreamError.userDeclined.rawValue { throw Refused(.permission, "Screen Recording is off.") }
    throw Refused(.helper, "macOS gave no picture (\(e?.domain ?? "unknown") \(e?.code ?? 0)).")
  }
  private func content() throws -> SCShareableContent { try call { SCShareableContent.getExcludingDesktopWindows(false, onScreenWindowsOnly: true, completionHandler: $0) } }
  private func shoot(_ filter: SCContentFilter, maxWidth: CGFloat, cursor: Bool) throws -> CGImage {
    let c = SCStreamConfiguration(), scale = min(CGFloat(filter.pointPixelScale), maxWidth / max(1, filter.contentRect.width))
    c.width = max(1, Int((filter.contentRect.width * scale).rounded())); c.height = max(1, Int((filter.contentRect.height * scale).rounded()))
    c.showsCursor = cursor; c.colorSpaceName = CGColorSpace.sRGB; c.ignoreShadowsSingleWindow = true
    return try call { SCScreenshotManager.captureImage(contentFilter: filter, configuration: c, completionHandler: $0) }
  }

  /// Can we really take a picture? A switch that shows "on" can be dead.
  func works() -> Bool {
    (try? alone(wait: 1) {
      guard let d = try content().displays.first else { return false }
      _ = try shoot(SCContentFilter(display: d, excludingWindows: []), maxWidth: 64, cursor: false)
      return true
    }) ?? false
  }

  /// The window alone, 1280 px wide at most. `black` gives the secret places, asked before and after; nil makes all of it black.
  func window(_ id: CGWindowID, frame: CGRect, black: () -> [CGRect]?) throws -> CGImage {
    try alone(wait: 1.5) {
      let before = black()
      guard let w = try content().windows.first(where: { $0.windowID == id }) else { throw Refused(.changed, "The window is gone.") }
      let image = try shoot(SCContentFilter(desktopIndependentWindow: w), maxWidth: 1280, cursor: false)
      return try painted(image, of: frame, black: both(before, black()))
    }
  }

  /// The display with the window in front, for the owner's live view.
  func screen() throws -> (jpeg: Data, w: Int, h: Int) {
    try alone(wait: 0) {
      let all = Display.all()
      let owner = NSWorkspace.shared.frontmostApplication?.processIdentifier
      let front = windows().first { $0.pid == owner && $0.layer == 0 }
      guard let d = front.flatMap({ Display.of($0.frame, in: all) }) ?? all.first else { throw Refused(.locked, "No display is on.") }
      func secret() -> [CGRect]? {
        let shown = windows().filter { $0.frame.intersects(d.frame) }
        // The app in front first: if the search runs out of time, that is the one that matters.
        var pids = owner.map { [$0] } ?? []
        for w in shown where w.layer == 0 && !pids.contains(w.pid) { pids.append(w.pid) }
        fields.search(pids, within: d.frame)
        guard let f = fields.frames(secureInput: secureInputOn()) else { return nil }
        return f + shown.filter { isNever(pid: $0.pid, owner: $0.owner, title: $0.title) }.map { $0.frame }
      }
      let before = secret()
      guard let sc = try content().displays.first(where: { $0.displayID == d.id }) else { throw Refused(.changed, "The display is gone.") }
      let image = try shoot(SCContentFilter(display: sc, excludingWindows: []), maxWidth: 1440, cursor: true)
      let done = try painted(image, of: d.frame, black: both(before, secret()))
      return (try jpeg(done, quality: 0.55), done.width, done.height)
    }
  }
}

private func both(_ a: [CGRect]?, _ b: [CGRect]?) -> [CGRect]? { a.flatMap { a in b.map { a + $0 } } }

/// The picture of `area` (global points) with these places black; nil: all of it.
func painted(_ image: CGImage, of area: CGRect, black: [CGRect]?) throws -> CGImage {
  if black?.isEmpty == true { return image }
  let w = image.width, h = image.height
  guard let space = CGColorSpace(name: CGColorSpace.sRGB),
        let c = CGContext(data: nil, width: w, height: h, bitsPerComponent: 8, bytesPerRow: 0, space: space, bitmapInfo: CGImageAlphaInfo.premultipliedFirst.rawValue | CGBitmapInfo.byteOrder32Little.rawValue) else {
    throw Refused(.helper, "The picture could not be painted.")
  }
  let whole = CGRect(x: 0, y: 0, width: w, height: h), sx = CGFloat(w) / area.width, sy = CGFloat(h) / area.height
  c.draw(image, in: whole)
  c.setFillColor(CGColor(red: 0, green: 0, blue: 0, alpha: 1))
  for r in black ?? [area] {
    let r = r.insetBy(dx: -4, dy: -4) // the field may have moved a little during the capture
    c.fill(CGRect(x: (r.minX - area.minX) * sx, y: CGFloat(h) - (r.maxY - area.minY) * sy, width: r.width * sx, height: r.height * sy))
  }
  guard let out = c.makeImage() else { throw Refused(.helper, "The picture could not be painted.") }
  return out
}

func jpeg(_ image: CGImage, quality: Double) throws -> Data {
  let d = NSMutableData()
  guard let to = CGImageDestinationCreateWithData(d, UTType.jpeg.identifier as CFString, 1, nil) else { throw Refused(.helper, "The picture could not be packed.") }
  CGImageDestinationAddImage(to, image, [kCGImageDestinationLossyCompressionQuality: quality] as CFDictionary)
  guard CGImageDestinationFinalize(to) else { throw Refused(.helper, "The picture could not be packed.") }
  return d as Data
}

/// The target with some of what is around it, from the agent's own (already blackened) picture; nil when there is nothing to show.
func cropped(_ image: CGImage, around frame: CGRect, point: CGPoint, window: CGRect) -> String? {
  let sx = CGFloat(image.width) / window.width, sy = CGFloat(image.height) / window.height
  let base = frame.isNull || frame.isEmpty ? CGRect(origin: point, size: .zero) : frame
  var r = CGRect(x: (base.minX - window.minX) * sx, y: (base.minY - window.minY) * sy, width: base.width * sx, height: base.height * sy).insetBy(dx: -60, dy: -30)
  // A very large element (a page) says little: show the part around the pointer.
  if r.width > 480 { r.origin.x = (point.x - window.minX) * sx - 240; r.size.width = 480 }
  if r.height > 240 { r.origin.y = (point.y - window.minY) * sy - 120; r.size.height = 240 }
  let inside = r.integral.intersection(CGRect(x: 0, y: 0, width: image.width, height: image.height))
  guard !inside.isEmpty, let part = image.cropping(to: inside) else { return nil }
  return (try? jpeg(part, quality: 0.7))?.base64EncodedString()
}

/// Memory macOS counts against us now, in MB.
func memoryMb() -> Double {
  var r = rusage_info_v4()
  let ok = withUnsafeMutablePointer(to: &r) { $0.withMemoryRebound(to: rusage_info_t?.self, capacity: 1) { proc_pid_rusage(getpid(), RUSAGE_INFO_V4, $0) } }
  return ok == 0 ? Double(r.ri_phys_footprint) / 1_048_576 : 0
}
