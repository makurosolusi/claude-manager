// One dashboard page for voice.relay.test.ts, in a Worker so each page has its own modules: the real ManagersSocket, listenVoice and
// ClipPlayer on a fake <audio>. The test tells it what the owner does; it reports what it fetched, played and showed.

declare const self: { onmessage: ((e: MessageEvent) => void) | null; postMessage: (m: unknown) => void };
const g = globalThis as Record<string, any>;
const say = (kind: string, id = "") => self.postMessage({ kind, id });

let gesture = false;
/** As WebKit treats it: play() works only inside a gesture until it has worked once. */
class FakeAudio {
  src = ""; srcObject = null; onended: (() => void) | null = null; onerror = null; blessed = false;
  play() {
    if (!this.blessed && !gesture) return Promise.reject(new DOMException("no", "NotAllowedError"));
    this.blessed = true;
    if (this.src.startsWith("clip:")) say("played", this.src.slice(5));
    return Promise.resolve();
  }
  pause() { if (this.src.startsWith("clip:")) say("quiet", this.src.slice(5)); }
}
const stored = new Map<string, string>();
const win = new EventTarget();
Object.assign(g, { Audio: FakeAudio, window: win, document: { visibilityState: "visible" },
  localStorage: { getItem: (k: string) => stored.get(k) ?? null, setItem: (k: string, v: string) => void stored.set(k, v) } });
const ids = new WeakMap<Blob, string>();
URL.createObjectURL = (b) => (ids.has(b as Blob) ? `clip:${ids.get(b as Blob)}` : "silent");
URL.revokeObjectURL = () => undefined;
g.fetch = async (url: string) => {
  if (url === "/api/session") return Response.json({ token: "t" });
  if (url === "/api/voice/stop") { say("host-stop"); return Response.json({}); }
  const id = url.split("/").at(-1)!;
  say("fetched", id);
  const blob = new Blob([id]);
  ids.set(blob, id);
  return { ok: true, status: 200, blob: async () => blob };
};

const { ManagersSocket } = await import("../src/web/lib/managers.socket.ts");
const v = await import("../src/web/lib/voice.browser.ts");
const { openTabAudio, tabAudio } = await import("../src/web/lib/voice.unlock.ts");
const { onSpeechKey, pauseSpeech, resumeSpeech, getSpeech } = await import("../src/web/lib/voice.stop.ts");
/** The page's own limit for a lost line, under the server's GRACE_MS in the test. */
const LINE_MS = 300;

let raw: WebSocket;
let retry = () => {};
win.addEventListener(v.PREF_EVENT, () => v.tellPage()); // as use.voice.seen.ts does
const el = () => tabAudio() as unknown as FakeAudio;
const act: Record<string, (arg: string) => unknown> = {
  open(port) {
    const socket = new ManagersSocket({ url: `ws://127.0.0.1:${port}/api/managers/ws`, getToken: async () => "t".repeat(64), setTimer: (fn) => { retry = fn; return 1; }, clearTimer: () => {},
      createSocket: (u) => (raw = new WebSocket(u, { headers: { origin: `http://127.0.0.1:${port}` } } as never)) as never });
    v.listenVoice(socket, (t) => say("toast", t.id), LINE_MS);
    socket.on("connection", (f: { up: boolean }) => say(f.up ? "up" : "down"));
  },
  click() { v.noteInput(); gesture = true; openTabAudio(); gesture = false; v.tellPage(true); },
  ended() { const id = el().src.slice(5); say("quiet", id); say("heard", id); el().onended?.(); },
  drop() { (raw as unknown as { terminate(): void }).terminate(); },
  back() { retry(); },
  close() { raw.close(1000); },
  pause() { pauseSpeech(); },
  goon() { resumeSpeech(); },
  state() { say("state", getSpeech().state); },
  off() { v.setBrowserVoice(false); },
  hide() { g.document.visibilityState = "hidden"; v.tellPage(); },
  preview(id) { v.playClipHere(id); },
  esc() { onSpeechKey({ key: "Escape", target: null, defaultPrevented: false, preventDefault() {}, stopPropagation() {} } as unknown as KeyboardEvent); },
};
self.onmessage = async (e) => {
  const { cmd, arg } = e.data as { cmd: string; arg: string };
  await act[cmd]!(arg);
  say("did", cmd);
};
say("loaded");
