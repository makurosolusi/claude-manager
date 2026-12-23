/**
 * Proof (T-1169): a helper tab in our windowless Chrome captures the video tab with its sound (getDisplayMedia) and
 * sends it over local WebRTC to a receiving page. Not wired into the dashboard; video.stream.proof.ts measures it.
 */

/** Chrome flags for a capture without a picker: the tab whose title holds `title` is picked, and pages may start sound. */
export const captureChromeArgs = (title: string): string[] => [`--auto-select-tab-capture-source-by-title=${title}`, "--autoplay-policy=no-user-gesture-required"];

/** Capture size cap and rate asked of the tab, and the sender's bitrate ceiling. */
export const CAPTURE_FPS = 30;
export const MAX_VIDEO_BITRATE = 8_000_000;

/** In both pages: send this side's description once ICE gathering is done, and wait for the other side's. */
const SIGNAL_JS = `
const gathered = (pc) => new Promise((done) => {
  const check = () => pc.iceGatheringState === "complete" && done();
  pc.addEventListener("icegatheringstatechange", check);
  check();
});
const put = (name, desc) => fetch("/signal/" + name, { method: "POST", body: JSON.stringify(desc) });
const take = async (name) => {
  for (;;) {
    const r = await fetch("/signal/" + name);
    if (r.status === 200) return r.json();
    await new Promise((next) => setTimeout(next, 200));
  }
};`;

/** The helper tab: one trusted click on #go starts the capture and offers it. window.state holds what happened. */
export const SENDER_HTML = `<!doctype html><title>cm video sender</title><button id="go">start</button><script>
${SIGNAL_JS}
window.state = { step: "idle" };
document.getElementById("go").onclick = async () => {
  try {
    const media = await navigator.mediaDevices.getDisplayMedia({
      video: { frameRate: { ideal: ${CAPTURE_FPS}, max: ${CAPTURE_FPS} } },
      audio: { suppressLocalAudioPlayback: true, echoCancellation: false, noiseSuppression: false, autoGainControl: false },
    });
    const pc = window.pc = new RTCPeerConnection();
    for (const track of media.getTracks()) {
      if (track.kind === "video") track.contentHint = "motion";
      const sender = pc.addTrack(track, media);
      if (track.kind !== "video") continue;
      const p = sender.getParameters();
      p.degradationPreference = "maintain-framerate";
      p.encodings = [{ maxBitrate: ${MAX_VIDEO_BITRATE} }];
      await sender.setParameters(p);
    }
    await pc.setLocalDescription(await pc.createOffer());
    await gathered(pc);
    await put("offer", pc.localDescription);
    await pc.setRemoteDescription(await take("answer"));
    window.state = { step: "sending", tracks: media.getTracks().map((t) => t.kind + ":" + t.label), video: media.getVideoTracks()[0].getSettings() };
  } catch (e) {
    window.state = { step: "failed", error: e.name + ": " + e.message };
  }
};
</script>`;

/**
 * The other way, run inside the video page itself: take the playing <video> element's own decoded picture and sound
 * (captureStream), so neither the tab's repaint rate nor its speaker is in the path. Follows the next video by swapping
 * tracks on two fixed transceivers. Evaluates to the offer; window.cmAnswer(answer) completes the connection.
 */
export const ELEMENT_SENDER_JS = `(async () => {
  ${SIGNAL_JS}
  const pc = window.pc = new RTCPeerConnection();
  const senders = { video: pc.addTransceiver("video", { direction: "sendonly" }).sender, audio: pc.addTransceiver("audio", { direction: "sendonly" }).sender };
  const state = window.cmState = { swaps: 0, error: null };
  const streams = new WeakMap(), sent = {};
  const shown = (v) => { const r = v.getBoundingClientRect(); return Math.max(0, Math.min(r.bottom, innerHeight) - Math.max(r.top, 0)); };
  const follow = async () => {
    const video = [...document.querySelectorAll("video")].sort((a, b) => (b.paused ? 0 : 1) - (a.paused ? 0 : 1) || shown(b) - shown(a))[0];
    if (!video || video.readyState < 2) return;
    try {
      if (!streams.has(video)) streams.set(video, video.captureStream());
      for (const track of streams.get(video).getTracks()) {
        if (track.readyState !== "live" || sent[track.kind] === track) continue;
        sent[track.kind] = track;
        if (track.kind === "video") track.contentHint = "motion";
        await senders[track.kind].replaceTrack(track);
        state.swaps++;
      }
    } catch (e) {
      state.error = "captureStream: " + e.name + ": " + e.message;
    }
  };
  setInterval(follow, 100);
  window.cmAnswer = async (answer) => {
    await pc.setRemoteDescription(answer);
    const p = senders.video.getParameters();
    p.degradationPreference = "maintain-framerate";
    p.encodings.forEach((e) => (e.maxBitrate = ${MAX_VIDEO_BITRATE}));
    await senders.video.setParameters(p);
    return true;
  };
  await pc.setLocalDescription(await pc.createOffer());
  await gathered(pc);
  return pc.localDescription;
})()`;

/** The receiving page: plays the stream and counts the pictures it really presents. */
export const RECEIVER_HTML = `<!doctype html><title>cm video receiver</title><style>body{margin:0;background:#000}video{width:400px;height:710px;object-fit:contain}</style><video id="v" autoplay playsinline></video><script>
${SIGNAL_JS}
window.presented = 0;
(async () => {
  const video = document.getElementById("v");
  const pc = window.pc = new RTCPeerConnection();
  const media = new MediaStream();
  pc.ontrack = (e) => { media.addTrack(e.track); video.srcObject = media; };
  const count = () => { window.presented++; video.requestVideoFrameCallback(count); };
  video.requestVideoFrameCallback(count);
  await pc.setRemoteDescription(await take("offer"));
  await pc.setLocalDescription(await pc.createAnswer());
  await gathered(pc);
  await put("answer", pc.localDescription);
})();
</script>`;

/** Serves the two pages and passes offer and answer between them, on loopback only. */
export function startSignal(): { url: string; reset(): void; stop(): void } {
  const notes = new Map<string, string>();
  const html = (body: string) => new Response(body, { headers: { "content-type": "text/html" } });
  const server = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    async fetch(req) {
      const { pathname } = new URL(req.url);
      if (pathname === "/send") return html(SENDER_HTML);
      if (pathname === "/recv") return html(RECEIVER_HTML);
      if (!pathname.startsWith("/signal/")) return new Response("not found", { status: 404 });
      if (req.method === "POST") {
        notes.set(pathname, await req.text());
        return new Response("ok");
      }
      const note = notes.get(pathname);
      return note === undefined ? new Response(null, { status: 204 }) : new Response(note);
    },
  });
  return { url: `http://127.0.0.1:${server.port}`, reset: () => notes.clear(), stop: () => void server.stop(true) };
}
