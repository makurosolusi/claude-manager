import { mouthTap } from "@/lib/companion.mouth.ts";

// Where a spoken reply leaves the page (T-877). The browser's echo canceller is only bound to cancel peer-connection audio, so the reply's
// Web Audio (through the mouth's analyser, companion.mouth.ts) is sent through two local peers into a hidden <audio> element: the canceller
// then has the reply as its far-end reference and the talk-over mic hears the owner, not our own voice. When the peers can't pair or the
// element won't play within LOOPBACK_WAIT_MS, the reply stays on the speakers directly ("direct").

/** How long the loopback may take to connect and start playing before the reply stays on the speakers directly. */
export const LOOPBACK_WAIT_MS = 2000;
/** Opus bitrate for the loopback, high enough that the reply doesn't sound like a phone call. */
export const LOOPBACK_BITRATE = 64000;

export type ReplyOutMode = "loopback" | "direct";
export interface ReplyOut { mode: ReplyOutMode; close(): void }

const DIRECT: ReplyOut = { mode: "direct", close() {} };

/** Routes `ctx`'s reply output through a loopback peer connection into `el`; resolves "direct" (speakers as before) when that fails. */
export async function createReplyOut(ctx: AudioContext, el: HTMLAudioElement): Promise<ReplyOut> {
  const tap = mouthTap(ctx);
  if (tap === ctx.destination || typeof RTCPeerConnection !== "function" || typeof ctx.createMediaStreamDestination !== "function") return DIRECT;
  const sink = ctx.createMediaStreamDestination();
  const a = new RTCPeerConnection();
  const b = new RTCPeerConnection();
  let mine: MediaStream | null = null; // what `el` got from here
  const shut = () => {
    a.close();
    b.close();
    if (!mine || el.srcObject !== mine) return; // the element is shared: it may play a newer talk's reply by now
    el.pause();
    el.srcObject = null;
  };
  let over = false; // given up: a step that settles later must change nothing
  const step = async <T>(pending: Promise<T>): Promise<T> => {
    const value = await pending;
    if (over) throw new Error("the loopback was given up");
    return value;
  };
  const exchange = async () => {
    const pass = (to: RTCPeerConnection) => (e: RTCPeerConnectionIceEvent) => {
      if (e.candidate) to.addIceCandidate(e.candidate).catch((err: unknown) => console.debug("[voice] loopback candidate dropped:", err));
    };
    a.onicecandidate = pass(b);
    b.onicecandidate = pass(a);
    const track = sink.stream.getAudioTracks()[0];
    if (!track) throw new Error("the reply stream has no audio track");
    const sender = a.addTrack(track, sink.stream);
    const received = new Promise<MediaStream>((resolve) => { b.ontrack = (e) => resolve(e.streams[0] ?? new MediaStream([e.track])); });
    const connected = new Promise<void>((resolve, reject) => {
      b.onconnectionstatechange = () => {
        if (b.connectionState === "connected") resolve();
        else if (b.connectionState === "failed" || b.connectionState === "closed") reject(new Error(`loopback ${b.connectionState}`));
      };
    });
    const offer = await step(a.createOffer());
    await step(a.setLocalDescription(offer));
    await step(b.setRemoteDescription(offer));
    const answer = await step(b.createAnswer());
    await step(b.setLocalDescription(answer));
    await step(a.setRemoteDescription(answer));
    const params = sender.getParameters();
    if (params.encodings?.length) {
      params.encodings[0]!.maxBitrate = LOOPBACK_BITRATE;
      await step(sender.setParameters(params).catch((err: unknown) => console.warn("[voice] loopback bitrate kept at default:", err)));
    }
    await step(Promise.all([received.then((s) => { if (!over) el.srcObject = mine = s; }), connected]));
    await el.play();
  };
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    const done = exchange();
    done.catch((err: unknown) => console.debug("[voice] loopback settled late:", err)); // after the timeout nobody waits for it
    const late = new Promise<never>((_, reject) => { timer = setTimeout(() => reject(new Error(`loopback not playing after ${LOOPBACK_WAIT_MS} ms`)), LOOPBACK_WAIT_MS); });
    await Promise.race([done, late]);
  } catch (err) {
    over = true;
    console.warn("[voice] reply plays directly, loopback failed:", err);
    shut();
    return DIRECT;
  } finally {
    clearTimeout(timer);
  }
  tap.disconnect(ctx.destination);
  tap.connect(sink);
  let open = true;
  return {
    mode: "loopback",
    close() {
      if (!open) return;
      open = false;
      shut();
      tap.disconnect(sink);
      tap.connect(ctx.destination);
    },
  };
}
