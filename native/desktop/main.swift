// claude-manager's Desktop helper: the only hands and eyes on this Mac, and the brake. It answers our dashboard and nobody
// else, starts no other program, and does nothing by itself. Contract: docs/plans/desktop-build-t2081.md.
import AppKit

/// How long an action may use the look of its own probe.
private let probeLastsNs: UInt64 = 300_000_000
/// How long a request may take from its coming on.
private let jobMs: UInt64 = 8_000
private let memoryMaxMb = 150.0

final class Helper {
  let brake = Brake(), hands: Hands, camera = world.camera(), held: Held
  /// Takes the pictures for the owner, so that the agent's own never wait for one of them.
  private let ownersCamera = world.camera()
  private let tap: Tap, eyes: Eyes
  /// One look or action at a time. Stop, resume, quit and the card never wait for it. `pictures` takes any number, so that a second one is told `busy` by the camera and is not queued.
  private let work = DispatchQueue(label: "work", qos: .userInteractive), pictures = DispatchQueue(label: "pictures", attributes: .concurrent), asking = DispatchQueue(label: "asking"), dock = DispatchQueue(label: "dock")
  /// What the dashboard is told waits for the dashboard; what lets go of a button waits for nobody.
  private let events = DispatchQueue(label: "events", qos: .userInteractive), telling = DispatchQueue(label: "telling", qos: .userInteractive)
  private let state = NSLock()
  private var conn: Conn?, ending: DispatchWorkItem?, known: Grants?, cardOpen = false, watch: Watch?, engine: Background?
  /// How often Esc was pressed, and up to which one the dashboard knows it.
  private var escs = 0, heard = 0
  private var card: Card!
  /// Belong to the work queue: how many jobs it had, and the last look of a `probe` with the number of its job.
  private var jobs = 0, probed: (job: Int, act: Act, look: Look, ns: UInt64)?
  /// Belongs to the work queue: what was in front right before the last press in a place of macOS, as `nowInFront` has it.
  private var was: Any?
  /// Belongs to the work queue: the fields of a form that showed their text once, at `ns`, and wait for their second look together.
  private var fills: [(back: ReadBack, ns: UInt64, verdict: Verdict?)] = []

  init(folder: URL) {
    held = Held(folder: folder)
    held.releaseLeftover(post: world.post) // before anything else
    tap = Tap(brake); hands = Hands(brake: brake, held: held, renew: { [tap] in world.brakeAnew(tap, actionSeconds) }, post: world.post); eyes = world.eyes(camera)
    card = Card(brake: brake, opened: { [weak self] v in self?.sync { self?.cardOpen = v } }) { [weak self] ask, yes in self?.tell(["ev": "card", "ask": ask, "yes": yes]) }
    brake.front = world.front
    // What works behind goes on, or is ended by the brake.
    brake.onOwner = { [weak self] first in self?.events.async { self?.hands.release(); self?.eyes.forgetFront(); if first { self?.tell(["ev": "owner"]) } } }
    brake.onEsc = { [weak self] in
      guard let self else { return }
      sync { self.escs += 1 }
      events.async { self.halt(); self.tell(["ev": "stop"]) }
    }
    brake.set(locked: world.locked())
    watch = Watch(locked: { [weak self] v in
      self?.brake.set(locked: v)
      if v { self?.endEngine(); self?.hands.release() }
      self?.tell(["ev": "screen", "locked": v])
    }, grants: { [weak self] in _ = self?.grants() })
    leaveSoon()
  }

  private func sync<T>(_ f: () -> T) -> T { state.lock(); defer { state.unlock() }; return f() }
  private func tell(_ v: Json) {
    guard let c = sync({ conn }) else { return }
    telling.async { c.send(v) }
  }
  private func told(_ n: Int) { sync { heard = max(heard, n) } }
  /// Everything ends now: button up, no more letters, question gone.
  private func halt() { endEngine(); hands.release(); eyes.forget(); closeCard(nil); work.async { self.fills = []; world.whole.letGo() } }
  private func closeCard(_ ask: String?) { DispatchQueue.main.async { self.card.close(ask) } }

  // MARK: connection

  /// The newest connection counts. Both were proven to be the dashboard; an older one is a leftover of its restart.
  func attach(_ c: Conn) {
    let old = sync { () -> Conn? in let o = conn; conn = c; ending?.cancel(); ending = nil; return o }
    if let old { brake.newEpoch(); halt(); old.close() }
    c.read({ [weak self] in self?.receive($0, c) }, onEnd: { [weak self] in self?.detach(c) })
  }
  private func detach(_ c: Conn) {
    guard sync({ () -> Bool in if conn !== c { return false }; conn = nil; return true }) else { return }
    brake.newEpoch(); halt(); leaveSoon()
  }
  private func leaveSoon() {
    // An Esc nobody heard keeps us here: the next connection must learn of it, and its end asks this again.
    // So does a connection: it may have come before this timer was set, or while it began, too late to cancel it.
    let w = DispatchWorkItem { [weak self] in if let self, sync({ self.conn == nil && self.escs == self.heard }) { leave() } }
    sync { ending?.cancel(); ending = w }
    DispatchQueue.global().asyncAfter(deadline: .now() + world.lingerSeconds, execute: w)
  }
  /// Lets go of everything first. launchd starts us again with the next connection.
  func leave() { brake.set(stopped: true); endEngine(); hands.release(); world.whole.letGo(forGood: true); exit(0) }

  // MARK: messages

  private func receive(_ v: Json, _ c: Conn) {
    let id = v["id"]
    guard id is String || integer(id) != nil, let id else { c.send(["id": NSNull(), "ok": false, "code": Reason.badInput.rawValue, "message": "The request has no id."]); return }
    let search = v["m"] as? String == "find" ? Result { try Wish(v) } : nil
    let pin = Result { try self.pin(v) }, named = v["m"] as? String == "front" && v["behind"] is String
    let place = v["m"] as? String == "place" ? Result { try PlaceAsk(v) } : nil, within = Result { try On(v["on"]) }
    // A search has its wait and a last round.
    // The notifications lie in no window at work, so his hand does not end a `clear`.
    let run = brake.run(ms: search == nil ? drawingMs(v) ?? jobMs + holdingMs(v) : min(4_000, UInt64((try? search?.get())?.wait ?? 0) + 1_500), behind: named || isClear(v) ? 0 : (try? pin.get())?.pid ?? (try? place?.get())?.behind) // the dashboard gives up after 9 seconds; nothing may happen after that
    func on(_ q: DispatchQueue?, sent: @escaping () -> Void = {}, _ f: @escaping () throws -> Json) {
      let job = {
        do { if q === self.work { self.eyes.may = { [brake = self.brake] in try brake.check(run) }; self.eyes.pin = try pin.get(); self.eyes.on = try within.get() }; if c.send(try f().merging(["id": id, "ok": true]) { $1 }) { sent() } } catch let first as Refused {
          let window = ((try? pin.get()) ?? (named ? self.eyes.pin : nil)).map(Pinned.window) ?? (named ? (v["behind"] as? String).map(Pinned.program) : nil)
          let e = window.map { orPutAway(first, $0, isOver: { self.brake.isOver(run) }) } ?? first
          var out: Json = ["id": id, "ok": false, "code": e.code.rawValue, "message": e.message]
          if let n = e.typed { out["typed"] = n }
          if let near = e.near { out["near"] = near }
          if e.second { out["end"] = "to" }
          if e.began { out["began"] = true }
          if e.partly { out["partly"] = true }
          if let app = e.app { out["app"] = app }
          c.send(out)
        } catch { c.send(["id": id, "ok": false, "code": Reason.helper.rawValue, "message": error.localizedDescription]) }
      }
      if q === work { work.async { self.jobs += 1; job() } } else if let q { q.async(execute: job) } else { job() }
    }
    switch v["m"] as? String {
    case "hello":
      var n = 0
      on(asking, sent: { self.told(n) }) {
        let grants = self.grants().json, stopped = self.sync { n = self.escs; return n > self.heard }
        return ["version": helperVersion, "speaks": 4, "grants": grants, "stopped": stopped] // 2: set, select, pick and choose; 3: `scrollIn` of a find; 4: clear
      }
    case "grants": on(asking) { self.grants().json }
    case "ask-grant": on(nil) {
      guard let which = v["which"] as? String, ["ax", "screen"].contains(which) else { throw bad("Which permission: ax or screen.") }
      DispatchQueue.main.async { world.ask(which) }
      return [:]
    }
    case "see": on(work) {
      guard let image = boolean(v["image"]) else { throw bad("image is true or false.") }
      let zoom = try v["area"].map(Zoom.init)
      guard image || zoom == nil else { throw bad("area is a part of a picture, so image must be true.") }
      try self.ready(run)
      defer { self.leaveIfLarge() }
      return ["snap": try self.eyes.see(image: image, zoom: zoom, since: v["since"] as? String)]
    }
    case "front": on(work) {
      try self.ready(run)
      if let name = v["behind"] as? String {
        let window = try self.eyes.window(of: name)
        self.eyes.pin = window
        run.behind = window.pid
        try self.brake.check(run)
      }
      return ["front": try self.eyes.front()]
    }
    case "place": on(work) {
      guard let ask = try place?.get() else { throw bad("Unknown message.") }
      try self.ready(run)
      return try self.eyes.place(ask)
    }
    case "screen": on(work) {
      try self.ready(run)
      defer { self.leaveIfLarge() }
      // Only a look: the owner's hand does not end it. The last half second is for packing.
      return try WholeScreen(calls: .macOS(self.camera), check: { [brake = self.brake] in
        if brake.isOver(run) { try brake.check(run); throw Refused(.helper, "The look was ended.") }
      }, endNs: run.deadlineNs - 500_000_000).look(pictures: boolean(v["image"]) ?? true) // an older dashboard says nothing: pictures
    }
    case "find": on(work) {
      guard let wish = try search?.get() else { throw bad("There is nothing to look for.") }
      try self.ready(run)
      let out = try self.eyes.find(wish, act: v["act"] as? Json) {
        try self.brake.check(run)
        if wish.scroll { try self.noQuestion() }
      }
      self.probed = self.eyes.looked.map { (self.jobs, $0.act, $0.look, $0.ns) } // as after a `probe`
      return out
    }
    case "read": on(work) {
      let ask = try ReadAsk(v)
      try self.ready(run)
      defer { self.leaveIfLarge() }
      // Only a look: the owner's hand does not end it.
      return try self.eyes.read(ask, endNs: run.deadlineNs - jobMs * 1_000_000 + readNs) { [brake = self.brake] in
        if brake.isOver(run) { try brake.check(run); throw Refused(.helper, "The look was ended.") }
      }
    }
    case "probe": on(work) {
      try self.ready(run)
      let act = try Act(v["act"])
      if act.verb == .clear { return ["probe": try self.clearing(run).probe()] }
      let look = try self.eyes.look(act, crop: boolean(v["crop"]) == true), ns = nowNs()
      var probe = look.json
      if boolean(v["view"]) == true { probe["view"] = self.eyes.view(act, look) }
      self.probed = (self.jobs, act, look, ns) // as old as the look: the screen may change while a picture is taken
      return ["probe": probe]
    }
    case "act": on(work) {
      self.was = nil
      let out = try self.act(v, run)
      return self.was.map { out.merging(["was": $0]) { $1 } } ?? out
    }
    case "settle": on(work) {
      try self.ready(run)
      if boolean(v["fills"]) == true { return ["fills": try self.formTold(run)] }
      let max = integer(v["max"]).flatMap { (1...settleMaxMs).contains($0) ? $0 : nil } ?? settleMaxMs
      try settled(ms: max, self.eyes.calm()) { try self.brake.check(run) }
      return [:]
    }
    // The agent is done with this Mac: no program stays slower because of it.
    case "release": on(work) { world.whole.letGo(); return [:] }
    // Not a Stop: what was asked for until now ends as after a lost connection, and the next request works.
    case "cancel": brake.newEpoch(); endEngine(); hands.release(); on(nil) { [:] }
    case "frame": on(pictures) {
      let pin = try pin.get()
      guard !world.locked() else { throw Refused(.locked, "The Mac is locked.") }
      guard world.ax() else { throw self.lost("Accessibility is off, so password fields could not be found.") }
      defer { self.leaveIfLarge() }
      // A window that is gone is a refusal, never the display: the owner's own window lies in front there.
      let p = try pin.map { try self.ownersCamera.behind($0) } ?? self.ownersCamera.screen()
      return ["data": p.jpeg.base64EncodedString(), "w": p.w, "h": p.h]
    }
    // Not `ready`: it works while the Mac is locked or stopped. It looks itself whether Accessibility is on. Not `lost`: that takes a picture to see which permission is left.
    case "badges": on(dock) { try badges() }
    case "card": on(DispatchQueue.main) {
      let q = try Question(v)
      guard !world.locked() else { throw Refused(.locked, "The Mac is locked.") }
      // Without the tap nobody could tell the owner's click from a program's. A new one each time: the old may see nothing since Accessibility was off.
      guard world.brakeAnew(self.tap, max(0, q.untilMs / 1000 - Date().timeIntervalSince1970) + 5) else { throw self.lost("Accessibility is off, so the answer could not be checked.") }
      guard self.sync({ self.conn === c }) else { throw Refused(.helper, "The connection ended.") }
      self.card.show(q)
      return [:]
    }
    case "card-close": on(nil) { guard let ask = v["ask"] as? String else { throw bad("The question has no id.") }; self.closeCard(ask); return [:] }
    // Its answer to an Esc too. Only this counts as heard: a dashboard that hangs never reads what we wrote.
    case "stop": told(sync { escs }); brake.set(stopped: true); halt(); on(nil) { [:] }
    case "resume": brake.set(stopped: false); on(nil) { [:] }
    case "quit": on(nil) { [:] }; leave()
    default: on(nil) { throw bad("Unknown message.") }
    }
  }

  // MARK: behind other windows

  /// The window a request is about when it need not be in front. `front` may name its program instead.
  private func pin(_ v: Json) throws -> Pin? {
    guard let behind = v["behind"] else { return nil }
    // Those two only know the program yet.
    if v["m"] as? String == "place" || v["m"] as? String == "front" && behind is String { return nil }
    guard let b = behind as? Json, let pid = integer(b["pid"]).flatMap(pid_t.init(exactly:)), let id = integer(b["windowId"]).flatMap(CGWindowID.init(exactly:)) else { throw bad("behind needs a pid and a windowId.") }
    return Pin(pid: pid, windowId: id)
  }

  /// Made for the first step that needs it, and kept until something stops it.
  private func startedEngine() -> Background {
    if let engine = sync({ engine }) { return engine }
    let made = world.engine() // outside the lock, which Stop needs: this takes a while
    sync { engine = made }
    return made
  }

  /// It sends nothing once this has returned, and the next step gets a new one. What ends a step tells the brake first: a step
  /// that is only now about to get its engine is refused there.
  private func endEngine() { sync { () -> Background? in defer { engine = nil }; return engine }?.cancel() }

  /// One judged step. What the engine refuses is the answer: nothing is sent twice, and our own hands never take over.
  private func behind(_ deed: Deed, _ act: Act, to aim: Aim, _ back: ReadBack?, _ run: Run, still: (_ moving: Bool) throws -> Void, inField: () throws -> Bool) throws -> Json {
    let engine = startedEngine()
    var began = false, asked = false
    /// A step in parts moves what was judged: a page scrolls, a field grows, a Tab gives the keyboard on. From the second part on, its place says
    /// nothing any more.
    func fits() throws {
      if asked && act.verb == .fill && !aim.web {
        guard try inField() else { throw Refused(.changed, "The keyboard went elsewhere, so the rest was not typed.") }
      } else { try still(asked && (act.verb == .scroll || act.verb == .key || act.isControl)) }
      asked = true
      try brake.check(run)
    }
    var typed: Int?
    do {
      let left = try engine.send(deed, to: aim, still: fits, may: { [brake] in try brake.check(run) }, deadlineNs: run.deadlineNs)
      began = left || engine.began
      if left, act.verb == .type || act.verb == .fill { typed = act.text.unicodeScalars.count }
      if act.verb == .key, act.times > 1 { typed = left ? act.times : engine.typed } // what its keys press can be gone after some of them
      if !left, let typed, typed > 0 { throw Refused(.helper, "Only \(typed) of \(act.times) presses went out.") }
      guard began else { throw Refused(.helper, "The program did not do the step (error \(AXError.invalidUIElement.rawValue)).") }
      if fieldRoles.contains(aim.role), act.verb == .fill || act.verb == .select || (act.verb == .click && act.button != .right && left) { eyes.went(into: aim) }
      back?.step = engine.step; back?.hasSeconds = engine.hasSeconds
      var out = try told(back, act, run, typed: typed, isSure: left && !engine.wasDoubted)
      if act.verb != .fill { out["confirmed"] = out["outcome"] as? String == "done" } // for a dashboard that does not know `outcome` yet
      return out
    } catch let e as Refused {
      var why = e
      // It says so for all that ends it. Only the brake knows whether that was the owner.
      if e.code == .stopped {
        do { try brake.check(run); why = Refused(.helper, "The action was ended.") } catch let of as Refused { why = of }
      }
      why.began = e.began || began
      why.typed = e.typed ?? typed
      throw why
    }
  }

  /// What came of a step that went out. The owner's hand or the end of its time ends only the looking: they refuse the next step, not this one.
  private func judged(_ run: Run, _ look: () throws -> Verdict) throws -> Verdict {
    do { return try look() } catch is Refused where !brake.isEnded(run) { return .sent }
  }
  /// The answer of a step that went out. `back`: nil when it has no value to read, and then it is done. `isSure`: no program answered with an error.
  private func told(_ back: ReadBack?, _ act: Act, _ run: Run, typed: Int?, isSure: Bool = true) throws -> Json {
    guard let back else { return answer(isSure ? nil : .sent, act, typed: typed) }
    let once = isKept(act), verdict = try judged(run) { try back.verdict(once: once) { [brake] in try brake.check(run) } }
    var out = answer(verdict, act, typed: typed)
    if once, case .done = verdict { fills.append((back, nowNs(), nil)); out["proof"] = "text-once" }
    return out
  }

  // The fields of a form wait once together, not one after the other: `later` of a fill says how many wait already, and `settle` with `fills` tells of all.

  /// Whether the second look at this field is asked for later. One that does not fit what waits here is waited for at once.
  private func isKept(_ act: Act) -> Bool { act.verb == .fill && integer(act.raw["later"]) == fills.count }
  /// Takes the second look at those that had none yet; `of`: only at the field that this step is about to fill anew.
  private func proveFills(_ run: Run, of step: ReadBack? = nil) throws {
    for i in fills.indices where fills[i].verdict == nil && step.map(fills[i].back.isIn) != false {
      let fill = fills[i]
      fills[i].verdict = try judged(run) { try fill.back.stillFilled(since: fill.ns) { [brake] in try brake.check(run) } }
    }
  }
  private func formTold(_ run: Run) throws -> [String] {
    defer { fills = [] }
    try proveFills(run)
    return fills.map { fill in
      switch fill.verdict {
      case .done: return "done"
      case .other: return "other"
      default: return "sent"
      }
    }
  }

  /// What the dashboard is told of a step that went out. No verdict: it has no value that could be read back, and the next look shows what came of it.
  private func answer(_ verdict: Verdict?, _ act: Act, typed: Int?) -> Json {
    var out: Json = [:], same: Any = NSNull()
    switch verdict {
    case nil: out["outcome"] = "done"
    case let .done(proof): out["outcome"] = "done"; out["proof"] = proof.rawValue; same = true
    case .sent: out["outcome"] = "sent"
    case .other: out["outcome"] = "other"; same = false
    }
    if let typed { out["typed"] = typed }
    if act.verb == .fill { out["same"] = same } // for a dashboard that does not know `outcome` yet
    return out
  }

  // MARK: the work

  /// What every look and action needs. In this order: a locked Mac says so before a missing permission does.
  private func ready(_ run: Run) throws {
    let locked = world.locked()
    brake.set(locked: locked)
    if locked { throw Refused(.locked, "The Mac is locked.") }
    guard world.ax() else { throw lost("Accessibility is off.") }
    guard world.brakeReady(tap, actionSeconds) else { throw Refused(.permission, "macOS gave no working brake, so nothing may act.") }
    try brake.check(run)
  }

  private func noQuestion() throws { if sync({ cardOpen }) { throw Refused(.asking, "A question is open.") } }

  /// Every check again, although the dashboard made them: what counts is what is true at the moment of the click.
  private func act(_ v: Json, _ run: Run) throws -> Json {
    let act = try Act(v["act"])
    guard let expect = v["expect"] as? String, !expect.isEmpty else { throw bad("The action has no expected target.") }
    if act.verb == .clear { return try clear(act, expect, run) }
    // Sent when the verdict also stood on what is around the target; without it a change there is fine.
    let around = v["around"] as? String
    guard v["around"] == nil || around?.isEmpty == false else { throw bad("What is around the target cannot be empty.") }
    func fits(_ look: Look) -> Bool { look.hash == expect && (around == nil || look.around == around) }
    // What a check or uncheck is to leave the box at; any other click has no value to read.
    let on = boolean(v["set"]), gap = try gapMs(v["gapMs"]), front = eyes.pin == nil
    var deed = act.op != nil || front && !act.isControl ? nil : try Deed(act, front: front), judgedAt: CGPoint?
    if act.verb != .fill || integer(act.raw["later"]) == 0 { fills = [] } // another form, or none
    if act.op == .full, !front { throw frontOnly } // a full screen is a desktop of its own, which comes to the front
    try ready(run)
    // Of a hidden Dock or menu bar an icon is pressed without the pointer. What only the pointer can do, as a double click, brings the place out.
    if front, act.verb == .click, eyes.isHidden(act) || eyes.hidesTriangle(act) { deed = try? Deed(act) }
    func same() throws -> Look {
      try noQuestion()
      let look = try eyes.look(act)
      if look.secure { throw Refused(.secure, "This is a password field.") }
      guard fits(look) else { throw Refused(.changed, "The screen changed.") }
      judgedAt = look.at
      if eyes.on?.zone != nil { was = eyes.nowInFront() }
      return look
    }
    func still(dragging: Bool, at start: CGPoint? = nil) throws {
      if world.locked() { throw Refused(.locked, "The Mac is locked.") }
      try eyes.still(act, dragging: dragging, at: start)
      try noQuestion()
    }
    func inField() throws -> Bool {
      if world.locked() { throw Refused(.locked, "The Mac is locked.") }
      try noQuestion()
      return try eyes.inField(act)
    }
    // The dashboard's probe of a moment ago is that first look. The one after the pointer arrived is always made.
    func first() throws -> Look {
      guard [.click, .drag, .hover].contains(act.verb), let p = probed, p.job == jobs - 1, nowNs() - p.ns < probeLastsNs,
            fits(p.look), !p.look.secure, NSDictionary(dictionary: p.act.raw).isEqual(to: act.raw), eyes.knows(act.snap) else { return try same() }
      try noQuestion()
      return p.look
    }
    /// Each press checks anew that the control lies there.
    func byHand(_ move: Hand) throws {
      func go(_ verb: String, _ p: CGPoint, to: CGPoint? = nil, hold: [String] = []) throws {
        let one = try Act(["verb": verb, "snap": act.snap, "at": ["ref": 0], "to": ["ref": 0], "hold": hold] as Json)
        try hands.perform(one, at: p, to: to, run: run, again: {}, still: { try still(dragging: $0, at: p) })
      }
      var began = false
      do {
        switch move {
        case let .mark(from, to):
          try go("click", from); began = true
          if to != from { try go("click", to, hold: ["shift"]) }
        case let .drag(from, to): try go("drag", from, to: to)
        case let .clicks(points): for (i, p) in points.enumerated() { try go("click", p, hold: i == 0 ? [] : ["cmd"]); began = true }
        case let .wheel(dx, dy):
          let one = try Act(["verb": "scroll", "snap": act.snap, "at": ["ref": 0], "dx": dx, "dy": dy, "hold": act.raw["hold"] ?? [String]()] as Json)
          try hands.perform(one, at: judgedAt, to: nil, run: run, again: {}, still: { _ in try still(dragging: true, at: judgedAt) })
        }
      } catch var e as Refused { e.began = began || hands.began; throw e }
    }
    if let op = act.op {
      if !brake.sawHand { try hands.proveInPlace(run) }
      _ = try same()
      let step = try eyes.windowStep { [brake] in try brake.check(run) }
      do {
        let got = try step.run(op)
        var out = answer(got.verdict, act, typed: nil)
        if let holds = got.holds { out["holds"] = rect(holds) }
        if let asks = got.asks { out["asks"] = asks }
        return out
      } catch var e as Refused { e.began = step.began; throw e }
    }
    if let file = act.file {
      if !brake.sawHand { try hands.proveInPlace(run) }
      _ = try same()
      let step = try eyes.panelStep(send: { [hands] verb, what, look in
        let one = try Act(["verb": verb, "snap": act.snap, verb == "type" ? "text" : "keys": what] as Json)
        try hands.perform(one, at: nil, to: nil, run: run, again: {}, still: { try still(dragging: $0); try look() })
      }, still: { try still(dragging: false) }, check: { [brake] in try brake.check(run) })
      do {
        let got = try step.run(file)
        var out = answer(got.verdict, act, typed: nil)
        if let asks = got.asks { out["asks"] = asks }
        return out
      } catch var e as Refused {
        // As `judged` has it: once the last press went out, his hand or the end of the time ends only the looking.
        if step.pressed, !brake.isEnded(run) { return answer(.sent, act, typed: nil) }
        e.began = step.began
        throw e
      }
    }
    let types = act.verb == .type || act.verb == .fill || (act.verb == .key && act.times > 1), changed = Refused(.changed, "The screen changed.")
    if deed != nil {
      /// Only the judged element tells whether a number goes in as text.
      func made(_ aim: Aim) throws -> (act: Act, deed: Deed, back: ReadBack?) {
        let sent = try asSent(act, to: aim, read: axValue), back = eyes.readBack(sent, on: on)
        if let back { try proveFills(run, of: back) }
        return (sent, try Deed(sent, front: front), back)
      }
      // A probe or a quick look does not see that a list has put another row on the same button, so the full look comes after the proof.
      // His own hand is as good a proof, and a move of ours would tug at his pointer.
      if !brake.sawHand { try hands.proveInPlace(run) }
      // Nothing slow may lie between that look and the step, so what the step needs is made ready before it, by what the probe judged.
      _ = startedEngine()
      var aim = try? eyes.aim(nil), step = try aim.map(made)
      for _ in 0..<2 {
        _ = try same()
        var judged = try eyes.aim(aim)
        if front { judged.hand = byHand }
        if let aim, let step, CFEqual(aim.el, judged.el) { return try behind(step.deed, step.act, to: judged, step.back, run, still: { try still(dragging: $0) }, inField: inField) }
        aim = judged; step = try made(judged)
      }
      throw changed
    }
    let look = try first(), end = eyes.comes(act, end: true)
    /// Where the pointer goes; for what is hidden, once it is out.
    var lies = look.at
    let start = eyes.comes(act).map { c in Comes(edge: c.edge, now: { lies = try c.now(); return lies }, late: c.late) }
    func again() throws {
      if act.verb == .fill, let back = eyes.readBack(act, on: nil) { try proveFills(run, of: back) }
      let now = try same()
      // The hash says nothing of where an icon lies that can hide.
      guard now.at == lies, look.to == nil || now.to == look.to else { throw changed }
    }
    var over = false
    do {
      try hands.perform(act, at: look.at, to: look.to, run: run, again: again, still: { try still(dragging: $0) }, waits: { try eyes.waits() }, restMs: look.json["end"] == nil && end == nil ? 0 : dropRestMs, field: Field(ready: inField),
                        pen: Pen(lines: look.lines, gapMs: gap, start: { try still(dragging: false, at: $0) }), comes: (start, end))
      over = true
      return try told(eyes.readBack(act, on: on), act, run, typed: types ? hands.typed : nil)
    } catch var e as Refused {
      if types { e.typed = hands.typed }
      e.began = hands.began || over
      throw e
    }
  }

  private func clearing(_ run: Run) -> Clearing {
    Clearing(world.places, actions: BehindCalls.macOS.actions, words: closingWords(notificationWords(), languages: Locale.preferredLanguages)) { [brake] in try brake.check(run) }
  }
  /// `typed`: how many are gone.
  private func clear(_ act: Act, _ expect: String, _ run: Run) throws -> Json {
    try ready(run)
    try noQuestion()
    let step = clearing(run)
    guard try step.probe()["hash"] as? String == expect else { throw Refused(.changed, "The screen changed.") }
    do { try step.run() } catch var e as Refused { e.began = step.began; e.typed = step.closed; throw e }
    return answer(step.closed > 0 ? nil : .sent, act, typed: step.closed)
  }

  /// The real state; tells the dashboard when it differs from the last one.
  @discardableResult private func grants() -> Grants {
    // No picture can be taken of a locked Mac; that is not a lost permission.
    let now = Grants(ax: world.ax(), screen: world.locked() ? sync { known?.screen } ?? CGPreflightScreenCaptureAccess() : world.screen(camera))
    let before = sync { () -> Grants? in let k = known; known = now; return k }
    if let before, before != now { tell(now.json.merging(["ev": "grants"]) { $1 }) }
    return now
  }
  private func lost(_ message: String) -> Refused { asking.async { self.grants() }; return Refused(.permission, message) }

  /// Above `memoryMaxMb` we start afresh, after the answer went out. Never during an action, which holds the work queue, under an open question or with an Esc nobody heard.
  private func leaveIfLarge() {
    let needed = { [self] in sync { cardOpen || escs > heard } }
    guard memoryMb() > memoryMaxMb, !needed() else { return }
    asking.asyncAfter(deadline: .now() + 0.2) { self.work.async { if !needed() { log("over \(Int(memoryMaxMb)) MB, starting afresh"); self.leave() } } }
  }
}

func serve(_ socket: Int32, folder: URL, made: (Helper) -> Void = { _ in }) -> Never {
  signal(SIGPIPE, SIG_IGN)
  AXUIElementSetMessagingTimeout(AXUIElementCreateSystemWide(), 0.5) // for every call: an app that hangs must not hang us
  let app = NSApplication.shared
  app.setActivationPolicy(.accessory)
  let helper = Helper(folder: folder)
  made(helper)
  let ends = [SIGTERM, SIGINT, SIGHUP].map { s -> DispatchSourceSignal in
    signal(s, SIG_IGN)
    let source = DispatchSource.makeSignalSource(signal: s, queue: .global(qos: .userInteractive))
    source.setEventHandler { helper.leave() }
    source.resume()
    return source
  }
  acceptLoop(socket, allowed: { world.allowed($0) }) { helper.attach($0) }
  withExtendedLifetime(ends) { app.run() }
  exit(0)
}

#if CM_TRIAL
trialMain()
#else
guard let socket = launchdSocket(), let folder = socketFolder(socket) else {
  // Started by hand: there is nobody to answer, and nothing is touched.
  log("not started by launchd; version \(helperVersion)")
  exit(78)
}
serve(socket, folder: folder)
#endif
