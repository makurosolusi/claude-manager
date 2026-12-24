/**
 * The smooth picture and sound of the Video widget (T-1169): a script run inside the video page sends the shown
 * <video>'s own decoded picture and sound (captureStream) to the dashboard tab over local WebRTC, so neither the page's
 * repaint rate nor its speaker is in the path. server/browser.video.api.ts runs it and passes offer and answer.
 *
 * On the data channel `cm` the page sends, on change and at most 10 a second,
 * {rect: {x,y,w,h} | null, holes: [[x,y,w,h]], page: {w,h}, playing, title: null}: rect is where the picture lies in
 * the page (lay it there with object-fit: cover), null when there is nothing to lay over it (no video, something on top,
 * or it cannot be captured). holes are the site's own controls and texts over it, where the live picture must show.
 * `video` in it counts the videos shown so far. Never titles, addresses or texts. It accepts {sound: true|false} for the
 * shown video and the next ones. At most once every STATS_MS it also sends {stats: {reason, kbps, encoded, sent,
 * encodeMs, w, h, lateMs, soundPct}}: how the sending side is doing (web/lib/video.stats.ts).
 * A navigation ends the script; the receiver then asks for a new stream. Everything sent comes from the site's page, so
 * the receiver treats it as untrusted.
 */

export const MAX_VIDEO_BITRATE = 8_000_000;
/** How often the page looks for the next video and reports a change: at most 10 messages a second. */
const TICK_MS = 100;
const STATS_MS = 5_000;
/** Loopback candidates come at once; this only keeps a browser that never says "complete" from hanging the request. */
const GATHER_MS = 3_000;
/** A box around this one video, at most this many times its width, is its player (any height: a wide clip in a tall column). */
const PLAYER_WIDTH = 1.1;

/** The page reports at most this many holes (site controls and texts over the video), and the receiver takes no more. */
export const HOLES_MAX = 12;
/** A hole bigger than this share of the video is a full-size layer, not a control: never cut out. */
export const HOLE_MAX_SHARE = 0.4;
/** Holes are looked for at most this often. */
const HOLES_GAP_MS = 500;
/** Looking for them holds the page's thread at most about this long at a time. */
const HOLES_SLICE_MS = 6;
/** The distance between the points asked for what lies over the video: smaller than a line of text or an icon. */
const GRID = { x: 24, y: 18 };
/** Room around a control, and how close two of them may be before they become one hole. In page pixels. */
const HOLE_PAD = 2;
const HOLE_JOIN = 6;

export interface Box { x: number; y: number; w: number; h: number }

/**
 * Joins boxes at most `gap` apart, as long as the joined box stays at most `maxArea`. Sent into the page as source
 * text, so it must not refer to anything outside itself.
 */
export function joinBoxes(boxes: Box[], gap: number, maxArea: number): Box[] {
  const out: Box[] = [];
  for (let box of boxes) {
    for (let i = 0; i < out.length; ) {
      const o = out[i]!;
      const x = Math.min(o.x, box.x), y = Math.min(o.y, box.y);
      const w = Math.max(o.x + o.w, box.x + box.w) - x, h = Math.max(o.y + o.h, box.y + box.h) - y;
      const near = o.x <= box.x + box.w + gap && box.x <= o.x + o.w + gap && o.y <= box.y + box.h + gap && box.y <= o.y + o.h + gap;
      if (near && w * h <= maxArea) {
        box = { x, y, w, h };
        out.splice(i, 1);
        i = 0; // the bigger box may now reach ones passed already
      } else i++;
    }
    out.push(box);
  }
  return out;
}

/** Evaluates to the offer of a new connection named `key`; a connection from an earlier run is closed first. */
export const senderScript = (key: string): string => `(async () => {
  window.cmStream?.close();
  const pc = new RTCPeerConnection();
  const channel = pc.createDataChannel("cm");
  const sender = (kind) => pc.addTransceiver(kind, { direction: "sendonly" }).sender;
  const senders = { video: sender("video"), audio: sender("audio") };
  const streams = new WeakMap(), sent = {}, refused = new WeakSet();
  let sound = null, last = "", busy = false, holes = [], holed = null, holedAt = 0;

  const visible = (v) => { const r = v.getBoundingClientRect(); return Math.max(0, Math.min(r.right, innerWidth) - Math.max(r.left, 0)) * Math.max(0, Math.min(r.bottom, innerHeight) - Math.max(r.top, 0)); };
  const playing = (v) => !v.paused && !v.ended;
  const shownVideo = () => [...document.querySelectorAll("video")].filter((v) => visible(v) > 0).sort((a, b) => playing(b) - playing(a) || visible(b) - visible(a))[0];
  // The middle shows the video itself or its player's controls, not a layer such as a sign-in box.
  const uncovered = (v) => {
    const r = v.getBoundingClientRect();
    const hit = document.elementFromPoint((Math.max(r.left, 0) + Math.min(r.right, innerWidth)) / 2, (Math.max(r.top, 0) + Math.min(r.bottom, innerHeight)) / 2);
    if (!hit || hit === v) return !!hit;
    if (hit.closest("dialog, [role=dialog], [aria-modal=true]")) return false;
    for (let box = v.parentElement; box && box !== document.body && box !== document.documentElement; box = box.parentElement) {
      if (box.getBoundingClientRect().width > r.width * ${PLAYER_WIDTH} || box.querySelectorAll("video").length > 1) return false;
      if (box.contains(hit)) return true;
    }
    return false;
  };
  // Where the picture lies: a "contain" video leaves bars inside its box.
  const picture = (v) => {
    let { x, y, width: w, height: h } = v.getBoundingClientRect();
    if (v.videoWidth && ["contain", "scale-down"].includes(getComputedStyle(v).objectFit)) {
      const k = Math.min(w / v.videoWidth, h / v.videoHeight);
      x += (w - v.videoWidth * k) / 2; y += (h - v.videoHeight * k) / 2; w = v.videoWidth * k; h = v.videoHeight * k;
    }
    return { x: Math.round(x), y: Math.round(y), w: Math.round(w), h: Math.round(h) };
  };
  const joinBoxes = ${joinBoxes};
  // What he could see over the picture: texts, icons and pictures above the video, each widened to its button or link.
  // Asking what lies at each point is the costly part, so a run asks every other row and keeps the last run's answers.
  const found = [new Set(), new Set()];
  let half = 0, since = 0;
  // On a heavy page a run takes tens of milliseconds, so it lets the video have the thread every few.
  const breathe = async () => {
    if (performance.now() - since < ${HOLES_SLICE_MS}) return;
    await new Promise((done) => setTimeout(done));
    since = performance.now();
  };
  const look = async (v, at, k) => {
    found[k] = new Set();
    for (let y = Math.max(at.y, 0) + ${GRID.y / 2} + k * ${GRID.y}; y < Math.min(at.y + at.h, innerHeight); y += ${2 * GRID.y}) {
      for (let x = Math.max(at.x, 0) + ${GRID.x / 2}; x < Math.min(at.x + at.w, innerWidth); x += ${GRID.x}) {
        for (const el of document.elementsFromPoint(x, y)) {
          if (el === v || el.contains(v)) break;
          found[k].add(el.closest("svg") || el);
        }
        await breathe();
      }
    }
  };
  const holesOver = async (v, at, fresh) => {
    const max = at.w * at.h * ${HOLE_MAX_SHARE}, boxes = [];
    since = performance.now();
    await look(v, at, (half ^= 1));
    if (fresh) await look(v, at, half ^ 1); // another video: both halves at once, nothing kept from the one before
    const things = new Set([...found[0], ...found[1]]);
    const add = (r) => {
      const x = Math.max(r.left - ${HOLE_PAD}, at.x), y = Math.max(r.top - ${HOLE_PAD}, at.y);
      const w = Math.min(r.right + ${HOLE_PAD}, at.x + at.w) - x, h = Math.min(r.bottom + ${HOLE_PAD}, at.y + at.h) - y;
      if (w < 8 || h < 8 || w * h > max) return false;
      boxes.push({ x: Math.round(x), y: Math.round(y), w: Math.round(w), h: Math.round(h) });
      return true;
    };
    for (const thing of things) {
      await breathe();
      const words = [...thing.childNodes].filter((n) => n.nodeType === 3 && n.nodeValue.trim());
      const around = thing.closest("a, button, [role=button], [role=link]");
      const control = around && !around.contains(v) ? around : null;
      // An icon often lets clicks through (pointer-events: none), so only its button answers for the point.
      const art = ["img", "svg", "canvas", "input"].includes(thing.localName) || getComputedStyle(thing).backgroundImage.startsWith("url(") || !!control?.querySelector("svg, img");
      if ((!words.length && !art) || !thing.checkVisibility({ opacityProperty: true, visibilityProperty: true })) continue;
      if (control && add(control.getBoundingClientRect())) continue;
      if (art) { add(thing.getBoundingClientRect()); continue; }
      // Line by line: a text's element is often far wider than what is written in it.
      for (const node of words) {
        const range = document.createRange();
        range.selectNodeContents(node);
        for (const line of range.getClientRects()) add(line);
      }
    }
    return joinBoxes(boxes, ${HOLE_JOIN}, max).sort((a, b) => b.w * b.h - a.w * a.h).slice(0, ${HOLES_MAX}).map((b) => [b.x, b.y, b.w, b.h]);
  };
  // A new source adds its tracks to the element's capture, and the earlier ones stay "live" but give nothing: only the
  // newest of a kind is sent, or the sender goes back and forth between them on every tick.
  const capture = (video) => {
    const stream = video.captureStream(), newest = {};
    const keep = (track) => (newest[track.kind] = track);
    stream.getTracks().forEach(keep);
    stream.addEventListener("addtrack", (e) => keep(e.track));
    return newest;
  };
  const send = async (video) => {
    try {
      if (!streams.has(video)) streams.set(video, capture(video));
      for (const track of Object.values(streams.get(video))) {
        if (track.readyState !== "live" || sent[track.kind] === track) continue;
        if (track.kind === "video") track.contentHint = "motion";
        await senders[track.kind].replaceTrack(track);
        sent[track.kind] = track;
      }
    } catch {
      refused.add(video); // a protected or cross-origin video: its rect stays null, so the plain picture is shown
    }
  };
  // The video shown last and how many there have been; a reused element that loads another source counts too.
  let current = null, videos = 0;
  const watched = new WeakSet();
  const count = (v) => {
    if (!watched.has(v)) { watched.add(v); v.addEventListener("loadstart", () => v === current && videos++); }
    if (v !== current) { current = v; videos++; }
  };
  const tick = async () => {
    if (busy) return;
    busy = true;
    const video = shownVideo();
    if (video) count(video);
    if (video && sound !== null) { video.muted = !sound; if (sound && video.volume === 0) video.volume = 1; }
    if (video && video.readyState >= 2 && !refused.has(video)) await send(video);
    // The element's own mute does not reach its captured sound, so the track is switched off too.
    if (sent.audio) sent.audio.enabled = sound !== false;
    const laid = video && !refused.has(video) && uncovered(video);
    const rect = laid ? picture(video) : null;
    // Another video's holes are not this one's: it is looked at again at once.
    if (rect && (video !== holed || Date.now() - holedAt >= ${HOLES_GAP_MS})) { holes = await holesOver(video, rect, video !== holed); holed = video; holedAt = Date.now(); }
    const message = JSON.stringify({ rect, holes: rect ? holes : [], page: { w: innerWidth, h: innerHeight }, playing: !!video && playing(video), video: videos, title: null });
    if (message !== last && channel.readyState === "open") channel.send((last = message));
    busy = false;
  };
  channel.onmessage = (e) => {
    let wanted;
    try { wanted = JSON.parse(e.data)?.sound; } catch { return; } // not ours: ignored
    if (typeof wanted === "boolean") sound = wanted;
  };
  // How late this page's timer runs shows a busy thread; the rest is what the encoder did since the last report.
  let ticked = performance.now(), reported = ticked, late = 0, before = {}, heardBefore = {};
  const report = async () => {
    const lateMs = Math.round(late);
    late = 0;
    try {
      let out = {}, heard = {}, pair = {};
      (await pc.getStats()).forEach((s) => {
        if (s.type === "outbound-rtp" && s.kind === "video") out = s;
        if (s.type === "outbound-rtp" && s.kind === "audio") heard = s;
        if (s.type === "candidate-pair" && s.nominated && s.state === "succeeded") pair = s;
      });
      const grown = (name) => (out[name] || 0) - (before[name] || 0);
      const encoded = grown("framesEncoded");
      // Seconds of sound sent per 100 s: 50 packets of 20 ms are one second.
      const seconds = (heard.timestamp - heardBefore.timestamp) / 1000;
      const soundPct = seconds > 0 ? ((heard.packetsSent - heardBefore.packetsSent) * 2) / seconds : undefined;
      heardBefore = heard;
      const stats = {
        reason: out.qualityLimitationReason, kbps: (out.targetBitrate || pair.availableOutgoingBitrate || 0) / 1000,
        encoded, sent: grown("framesSent"), encodeMs: encoded > 0 ? (grown("totalEncodeTime") * 1000) / encoded : 0,
        w: out.frameWidth, h: out.frameHeight, lateMs, soundPct,
      };
      before = out;
      if (channel.readyState === "open") channel.send(JSON.stringify({ stats }));
    } catch {
      return; // the connection closed meanwhile: nothing to report
    }
  };
  const timer = setInterval(() => {
    const now = performance.now();
    late = Math.max(late, now - ticked - ${TICK_MS});
    ticked = now;
    if (now - reported >= ${STATS_MS}) { reported = now; report(); }
    tick();
  }, ${TICK_MS});

  window.cmStream = {
    key: ${JSON.stringify(key)},
    close: () => { clearInterval(timer); pc.close(); },
    answer: async (description) => {
      await pc.setRemoteDescription(description);
      const p = senders.video.getParameters();
      p.degradationPreference = "maintain-framerate";
      p.encodings.forEach((e) => (e.maxBitrate = ${MAX_VIDEO_BITRATE}));
      await senders.video.setParameters(p);
    },
  };
  await pc.setLocalDescription(await pc.createOffer());
  await new Promise((done) => {
    const check = () => pc.iceGatheringState === "complete" && done();
    pc.addEventListener("icegatheringstatechange", check);
    check();
    setTimeout(done, ${GATHER_MS});
  });
  return { type: pc.localDescription.type, sdp: pc.localDescription.sdp };
})()`;

/** Completes the connection `key`; false when the page no longer holds it (navigated away, or a newer one took over). */
export const answerScript = (key: string, sdp: string): string => `(async () => {
  if (window.cmStream?.key !== ${JSON.stringify(key)}) return false;
  await window.cmStream.answer(${JSON.stringify({ type: "answer", sdp })});
  return true;
})()`;
