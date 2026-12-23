/**
 * The smooth picture and sound of the Video widget (T-1169): a script run inside the video page sends the shown
 * <video>'s own decoded picture and sound (captureStream) to the dashboard tab over local WebRTC, so neither the page's
 * repaint rate nor its speaker is in the path. server/browser.video.api.ts runs it and passes offer and answer.
 *
 * On the data channel `cm` the page sends, on change and at most 10 a second,
 * {rect: {x,y,w,h} | null, page: {w,h}, playing, title: null}: rect is where the picture lies in the page (lay it there
 * with object-fit: cover), null when there is nothing to lay over it (no video, something on top, or it cannot be
 * captured). Never titles, addresses or texts. It accepts {sound: true|false} for the shown video and the next ones.
 * A navigation ends the script; the receiver then asks for a new stream. Everything sent comes from the site's page, so
 * the receiver treats it as untrusted.
 */

export const MAX_VIDEO_BITRATE = 8_000_000;
/** How often the page looks for the next video and reports a change: at most 10 messages a second. */
const TICK_MS = 100;
/** Loopback candidates come at once; this only keeps a browser that never says "complete" from hanging the request. */
const GATHER_MS = 3_000;
/** A box around this one video, at most this many times its width, is its player (any height: a wide clip in a tall column). */
const PLAYER_WIDTH = 1.1;

/** Evaluates to the offer of a new connection named `key`; a connection from an earlier run is closed first. */
export const senderScript = (key: string): string => `(async () => {
  window.cmStream?.close();
  const pc = new RTCPeerConnection();
  const channel = pc.createDataChannel("cm");
  const sender = (kind) => pc.addTransceiver(kind, { direction: "sendonly" }).sender;
  const senders = { video: sender("video"), audio: sender("audio") };
  const streams = new WeakMap(), sent = {}, refused = new WeakSet();
  let sound = null, last = "", busy = false;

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
  const send = async (video) => {
    try {
      if (!streams.has(video)) streams.set(video, video.captureStream());
      for (const track of streams.get(video).getTracks()) {
        if (track.readyState !== "live" || sent[track.kind] === track) continue;
        if (track.kind === "video") track.contentHint = "motion";
        await senders[track.kind].replaceTrack(track);
        sent[track.kind] = track;
      }
    } catch {
      refused.add(video); // a protected or cross-origin video: its rect stays null, so the plain picture is shown
    }
  };
  const tick = async () => {
    if (busy) return;
    busy = true;
    const video = shownVideo();
    if (video && sound !== null) { video.muted = !sound; if (sound && video.volume === 0) video.volume = 1; }
    if (video && video.readyState >= 2 && !refused.has(video)) await send(video);
    // The element's own mute does not reach its captured sound, so the track is switched off too.
    if (sent.audio) sent.audio.enabled = sound !== false;
    const laid = video && !refused.has(video) && uncovered(video);
    const message = JSON.stringify({ rect: laid ? picture(video) : null, page: { w: innerWidth, h: innerHeight }, playing: !!video && playing(video), title: null });
    if (message !== last && channel.readyState === "open") channel.send((last = message));
    busy = false;
  };
  channel.onmessage = (e) => {
    let wanted;
    try { wanted = JSON.parse(e.data)?.sound; } catch { return; } // not ours: ignored
    if (typeof wanted === "boolean") sound = wanted;
  };
  const timer = setInterval(tick, ${TICK_MS});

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
