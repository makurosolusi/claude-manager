// Pictures: one window for the agent, one display for the owner. What must stay secret is painted black before a picture leaves this file.
import AppKit
import ImageIO
import ScreenCaptureKit
import UniformTypeIdentifiers

/// A picture and what it shows.
typealias Shot = (image: CGImage, scene: Scene)

private final class Box<T> { var value: T?; var error: Error? }

class Camera {
  /// One capture at a time, nothing queued behind it.
  let busy = DispatchSemaphore(value: 1)
  private let fields = SecureFields()

  /// Runs `f` as the only capture; `wait` is how long another one may still take.
  private func alone<T>(wait: Double, _ turn: DispatchSemaphore? = nil, _ f: () throws -> T) throws -> T {
    let turn = turn ?? busy
    guard turn.wait(timeout: .now() + wait) == .success else { throw Refused(.busy, "The last picture is still being taken.") }
    defer { turn.signal() }
    // Asking ScreenCaptureKit without the permission would make macOS show a question. This only reads.
    guard CGPreflightScreenCaptureAccess() else { throw Refused(.permission, "Screen Recording is off.") }
    return try autoreleasepool(invoking: f)
  }

  /// One ScreenCaptureKit call.
  private func call<T>(within seconds: Double = 2, _ start: (@escaping (T?, Error?) -> Void) -> Void) throws -> T {
    let box = Box<T>(), done = DispatchSemaphore(value: 0)
    start { box.value = $0; box.error = $1; done.signal() }
    guard done.wait(timeout: .now() + seconds) == .success else { throw Refused(.helper, "macOS gave no picture in time.") }
    if let v = box.value { return v }
    let e = box.error as NSError?
    if e?.domain == SCStreamErrorDomain && e?.code == SCStreamError.userDeclined.rawValue { throw Refused(.permission, "Screen Recording is off.") }
    throw Refused(.helper, "macOS gave no picture (\(e?.domain ?? "unknown") \(e?.code ?? 0)).")
  }
  private func content(within seconds: Double = 2) throws -> SCShareableContent { try call(within: seconds) { SCShareableContent.getExcludingDesktopWindows(false, onScreenWindowsOnly: true, completionHandler: $0) } }
  /// `part` of the display, in its own points; nil: all the filter shows.
  private func shoot(_ filter: SCContentFilter, part: CGRect? = nil, maxWidth: CGFloat, cursor: Bool, within seconds: Double = 2) throws -> CGImage {
    let c = SCStreamConfiguration(), size = pictureSize(part?.size ?? filter.contentRect.size, scale: CGFloat(filter.pointPixelScale), maxWidth: maxWidth)
    c.width = size.w; c.height = size.h
    if let part {
      c.sourceRect = part; c.preservesAspectRatio = false // the part fills the picture to its edges
      c.ignoreShadowsDisplay = true
      if #available(macOS 14.2, *) { c.includeChildWindows = false } // only the windows we name
    }
    c.showsCursor = cursor; c.colorSpaceName = CGColorSpace.sRGB; c.ignoreShadowsSingleWindow = true
    return try call(within: seconds) { SCScreenshotManager.captureImage(contentFilter: filter, configuration: c, completionHandler: $0) }
  }

  /// Can we really take a picture? A switch that shows "on" can be dead.
  func works() -> Bool {
    (try? alone(wait: 1) {
      guard let d = try content().displays.first else { return false }
      _ = try shoot(SCContentFilter(display: d, excludingWindows: []), maxWidth: 64, cursor: false)
      return true
    }) ?? false
  }

  /// The window in front with its menus and popovers, 1280 px wide at most, and what it was when the picture was taken. `black` gives the
  /// secret places in an area, asked before and after; nil makes all of it black. A menu that opens or closes meanwhile costs one more try.
  /// `part`, in global points: a picture of that alone too, taken anew at the display's own pixels, 1280 px at most on its longer side.
  /// `wait`: how long another capture may still take. Who waits for none gets one try only: a live view soon asks again.
  func window(_ id: CGWindowID, on display: CGDirectDisplayID, part: CGRect? = nil, wait: Double = 1.5, scene: () throws -> Scene, black: (CGRect) throws -> [CGRect]?) throws -> (whole: Shot, part: Shot?) {
    try alone(wait: wait) {
      for last in wait > 0 ? [false, true] : [true] {
        let now = try scene(), before = try black(now.area), all = try content()
        let shown = now.windows.compactMap { w in all.windows.first { $0.windowID == w.id } }
        guard let own = shown.last, own.windowID == id else { throw Refused(.changed, "The window is gone.") }
        if shown.count < now.windows.count && !last { continue }
        let image: CGImage, detail: CGImage?
        if now.whole {
          let filter = SCContentFilter(desktopIndependentWindow: own)
          image = try shoot(filter, maxWidth: 1280, cursor: false)
          // `sourceRect` counts from the display, where this window is only in part, so the part is cut out of a full-size picture.
          detail = try part.map { r in
            guard let cut = cutOut(try shoot(filter, maxWidth: .greatestFiniteMagnitude, cursor: false), r, of: now.area).flatMap({ shrunk($0, to: 1280) }) else { throw Refused(.helper, "The picture could not be cut.") }
            return cut
          }
        } else {
          // Not the window's own filter: macOS draws its menus and popovers too, and shrinks everything when one hangs out, without saying so.
          guard let d = all.displays.first(where: { $0.displayID == display }) else { throw Refused(.changed, "The display is gone.") }
          let corner = CGDisplayBounds(display).origin
          let filter = SCContentFilter(display: d, including: shown)
          image = try shoot(filter, part: now.area.offsetBy(dx: -corner.x, dy: -corner.y), maxWidth: 1280, cursor: false)
          detail = try part.map { try shoot(filter, part: $0.offsetBy(dx: -corner.x, dy: -corner.y), maxWidth: partWidth($0.size), cursor: false) }
        }
        let secret = both(before, try black(now.area)), done = try painted(image, of: now.area, black: secret)
        let small = try part.flatMap { r in try detail.map { (image: try painted($0, of: r, black: secret), scene: now.part(r)) } }
        if now.same(try scene()) { return ((done, now), small) }
      }
      throw Refused(.changed, "The windows changed while the picture was taken.")
    }
  }

  /// A small picture of one window in so many seconds: only to see what changed. It is compared in memory and
  /// goes nowhere, so nothing in it is painted black. Finding the window is the slow part, so that is done once for each size.
  /// It waits neither for the agent's own pictures nor for those of another `glance()`, only for its own last one.
  func glance() -> (CGWindowID, Double) throws -> Tiles {
    let glancing = DispatchSemaphore(value: 1)
    var found: (id: CGWindowID, size: CGSize, filter: SCContentFilter)?
    return { [self] id, seconds in
      let end = nowNs() + UInt64(seconds * 1e9)
      func left() -> Double { Double(end - min(end, nowNs())) / 1e9 }
      return try alone(wait: seconds, glancing) {
        let gone = Refused(.changed, "The window is gone.")
        guard let size = windows().first(where: { $0.id == id })?.frame.size else { throw gone }
        if found?.id != id || found?.size != size {
          guard let w = try content(within: left()).windows.first(where: { $0.windowID == id }) else { throw gone }
          found = (id, size, SCContentFilter(desktopIndependentWindow: w))
        }
        return try tiled(try shoot(found!.filter, maxWidth: Tiles.wide(size.width), cursor: false, within: left()))
      }
    }
  }

  /// The one window an agent works in behind others, for the owner's live view. Only a look: it waits for no other capture, and what
  /// the work goes by (`Eyes`) learns nothing of it.
  func behind(_ pin: Pin) throws -> (jpeg: Data, w: Int, h: Int) {
    let front = try Front(pin)
    guard let display = Display.of(front.frame, in: Display.all()) else { throw Refused(.locked, "No display is on.") }
    let shot = try window(front.id, on: display.id, wait: 0, scene: {
      Scene(front.id, frame: front.frame, display: display.frame, all: try withoutOthers(windows(), front.id, own: front.window) { axElements(axValue(front.root, kAXWindowsAttribute)) })
    }, black: { [fields] area in
      try secretsBehind(chromeLike: world.whole.chromeLike(front.pid), refresh: { refresh(front.pid, window: front.frame) }) {
        fields.search([front.pid], within: area)
        return fields.frames(secureInput: secureInputOn(), of: front.pid)
      }
    }).whole
    // The black places were worked out from where it was, and its title may be one of the never list by now.
    guard near(try Front(pin).frame, front.frame) else { throw Refused(.changed, "The window moved while the picture was taken.") }
    return (try jpeg(shot.image, quality: 0.7), shot.image.width, shot.image.height)
  }

  /// A whole display with these windows and nothing else, for `WholeScreen`, which chose them and paints the secret places black.
  func display(_ d: Display, only ids: [CGWindowID], within seconds: Double) throws -> CGImage {
    let end = nowNs() + UInt64(seconds * 1e9)
    func left() -> Double { Double(end - min(end, nowNs())) / 1e9 }
    return try alone(wait: left()) {
      let all = try content(within: left())
      guard let sc = all.displays.first(where: { $0.displayID == d.id }) else { throw Refused(.changed, "The display is gone.") }
      let filter = SCContentFilter(display: sc, including: all.windows.filter { ids.contains($0.windowID) })
      return try shoot(filter, part: CGRect(origin: .zero, size: d.frame.size), maxWidth: 1440, cursor: false, within: left())
    }
  }

  /// The display with the window in front, for the owner's live view.
  func screen() throws -> (jpeg: Data, w: Int, h: Int) {
    try alone(wait: 0) {
      let all = Display.all()
      let owner = frontApp()?.processIdentifier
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

/// Cut into its squares. What fills up the end of a row means nothing and is left out.
func tiled(_ image: CGImage) throws -> Tiles {
  let bytes = 4, side = Tiles.side, width = image.width * bytes, height = image.height, step = image.bytesPerRow, across = Tiles.count(image.width)
  guard image.bitsPerPixel == bytes * 8, let pixels = image.dataProvider?.data as Data?, pixels.count >= step * (height - 1) + width else { throw Refused(.helper, "macOS gave no picture.") }
  var parts = [Tiles.Part](repeating: .zero, count: across * Tiles.count(height))
  parts.withUnsafeMutableBytes { to in
    pixels.withUnsafeBytes { from in
      for y in 0..<height {
        for column in 0..<across {
          let x = column * side * bytes, at = ((y / side * across + column) * side + y % side) * side * bytes
          to.baseAddress!.advanced(by: at).copyMemory(from: from.baseAddress!.advanced(by: y * step + x), byteCount: min(side * bytes, width - x))
        }
      }
    }
  }
  return Tiles(width: image.width, height: height, parts: parts)
}

/// The secret places of a window behind others. A covered page that has just become a login form tells of its password field only after a
/// refresh. `chromeLike` nil: it may tell of none at all, so there is no picture before the agent has looked at that program.
func secretsBehind(chromeLike: Bool?, refresh: () -> Void, search: () -> [CGRect]?) throws -> [CGRect]? {
  guard let chromeLike else { throw Refused(.changed, "The agent has not looked at this program yet.") }
  if chromeLike { refresh() }
  return search()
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
func cropped(_ image: CGImage, around frame: CGRect, point: CGPoint, area: CGRect) -> String? {
  guard let piece = pieceArea(of: area, around: frame, point: point) else { return nil }
  return cutOut(image, piece, of: area).flatMap(cardPicture)
}
/// Small enough for the question to the owner.
func cardPicture(_ image: CGImage) -> String? {
  guard let small = shrunk(image, to: 640) else { return nil }
  return (try? jpeg(small, quality: 0.6))?.base64EncodedString()
}

/// This piece of the picture of `area`, both in global points.
func cutOut(_ image: CGImage, _ piece: CGRect, of area: CGRect) -> CGImage? {
  let sx = CGFloat(image.width) / area.width, sy = CGFloat(image.height) / area.height
  let left = ((piece.minX - area.minX) * sx).rounded(), top = ((piece.minY - area.minY) * sy).rounded()
  let right = ((piece.maxX - area.minX) * sx).rounded(), bottom = ((piece.maxY - area.minY) * sy).rounded()
  return image.cropping(to: CGRect(x: left, y: top, width: right - left, height: bottom - top))
}

/// Which part of a picture's area shows a target, in global points: enough around it to tell what is approved (who gets the mail, about
/// what). Moved inside at an edge, never smaller than the area allows; nil for a target outside of it.
func pieceArea(of area: CGRect, around frame: CGRect, point: CGPoint) -> CGRect? {
  let side: CGFloat = 480, width = min(side, area.width), height = min(side, area.height), none = frame.isNull || frame.isEmpty
  // A very large element (a page) says little: show the part around the pointer.
  let middle = CGPoint(x: none || frame.width > side ? point.x : frame.midX, y: none || frame.height > side ? point.y : frame.midY)
  guard area.insetBy(dx: -1, dy: -1).contains(middle) else { return nil }
  return CGRect(x: min(max(area.minX, middle.x - width / 2), area.maxX - width), y: min(max(area.minY, middle.y - height / 2), area.maxY - height), width: width, height: height)
}

/// The picture with neither side over `side` pixels; one that is small enough stays as it is.
private func shrunk(_ image: CGImage, to side: CGFloat) -> CGImage? {
  let scale = side / CGFloat(max(image.width, image.height))
  if scale >= 1 { return image }
  let w = max(1, Int((CGFloat(image.width) * scale).rounded())), h = max(1, Int((CGFloat(image.height) * scale).rounded()))
  guard let space = CGColorSpace(name: CGColorSpace.sRGB),
        let c = CGContext(data: nil, width: w, height: h, bitsPerComponent: 8, bytesPerRow: 0, space: space, bitmapInfo: CGImageAlphaInfo.noneSkipFirst.rawValue) else { return nil }
  c.interpolationQuality = .high
  c.draw(image, in: CGRect(x: 0, y: 0, width: w, height: h))
  return c.makeImage()
}

/// Memory macOS counts against us now, in MB.
func memoryMb() -> Double {
  var r = rusage_info_v4()
  let ok = withUnsafeMutablePointer(to: &r) { $0.withMemoryRebound(to: rusage_info_t?.self, capacity: 1) { proc_pid_rusage(getpid(), RUSAGE_INFO_V4, $0) } }
  return ok == 0 ? Double(r.ri_phys_footprint) / 1_048_576 : 0
}
