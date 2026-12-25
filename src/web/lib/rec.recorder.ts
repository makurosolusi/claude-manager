import { REC_MAX_MS, REC_WARN_MS, type RecAction, type RecActive, type RecCut, type RecEnd, type RecPartQuery, type RecPartResult, type RecStartBody, type RecStateResult } from "../../notes/notes.rec.types.ts";
import { words } from "../../lang/lang.ts";
import { micError, micNote } from "./mic.record.ts";
import { cutAfter, fmtRecTime, REC_CUT } from "./rec.cut.ts";
import { createUploader, type SegmentUpload, type Uploader } from "./rec.upload.ts";
import { FilesError, whyFailed } from "./workspace.files.ts";

// The recorder of a note (docs/plans/record-to-note.md). It lives outside React, so changing pages does not touch it. It records short
// segments that overlap a little where they are cut, and hands them to the uploader (rec.upload.ts). The browser comes in as RecEnv (rec.browser.ts).

/** A recorder that never says it stopped is given up on after this. */
const STOP_WAIT_MS = 2000;
/** No audio for this long while recording: tell the owner. */
const STALL_MS = 5000;
/** A second microphone that is lost this soon after it replaced one: there is no working one, so pause instead of trying on. */
const MIC_STEADY_MS = 10_000;

export const REC_SAY = {
  busy: "The microphone is in use on this page. End the conversation or the voice message first.",
  otherTab: "Another tab is recording. Finish that recording first.",
  running: "A recording is already running.",
  offline: "Can't reach the dashboard. Still recording; keep this tab open.",
  offlineEnd: "Can't reach the dashboard. The last part of the recording is still in this tab; keep it open.",
  muted: "The microphone is silent. Your phone or another app may be using it.",
  stalled: "No sound arrives from the microphone, so nothing is recorded right now.",
  lost: "The microphone was disconnected. Connect one, then press Resume.",
  switched: "The microphone was disconnected. Recording goes on with the default one.",
  slept: "The computer was asleep. That time is not in the recording.",
  limitSoon: "Recordings end by themselves after 3 hours. This one is close to that.",
  saved: "Recording saved.",
  limit: "The recording reached 3 hours, so it was finished. It is saved.",
  disk: "The disk is almost full, so the recording was finished. It is saved.",
  elsewhere: "The recording was finished in another place.",
} as const;
export const cutShort = (ms: number): string => `The recording had already ended. Its last ${fmtRecTime(Math.max(ms, 1000))} could not be added.`;

export type RecPhase = "idle" | "starting" | "recording" | "paused" | "stopping";
export interface RecView {
  phase: RecPhase;
  note: string | null;
  title: string;
  /** Recorded so far, pauses not counted. */
  ms: number;
  muted: boolean;
  /** The microphone is open but hands over nothing at all, not even silence. */
  stalled: boolean;
  /** Why the audio does not get through; it waits in this tab. */
  problem: string | null;
  /** Something the owner should know that is not an upload problem. */
  hint: string | null;
  /** The last recording of this tab ended: what to say, and its note. */
  ended: { note: string; text: string; good: boolean } | null;
}
export const REC_IDLE: RecView = { phase: "idle", note: null, title: "", ms: 0, muted: false, stalled: false, problem: null, hint: null, ended: null };

const SAY_WORDS = words(
  REC_SAY,
  {
    busy: "Mikrofon sedang dipakai di halaman ini. Akhiri percakapan atau pesan suara dulu.",
    otherTab: "Tab lain sedang merekam. Selesaikan rekaman itu dulu.",
    running: "Rekaman sudah berjalan.",
    offline: "Dashboard tidak terjangkau. Masih merekam; biarkan tab ini terbuka.",
    offlineEnd: "Dashboard tidak terjangkau. Bagian terakhir rekaman masih di tab ini; biarkan tetap terbuka.",
    muted: "Mikrofon diam. Ponsel atau aplikasi lain mungkin sedang memakainya.",
    stalled: "Tidak ada suara dari mikrofon, jadi saat ini tidak ada yang direkam.",
    lost: "Mikrofon terputus. Sambungkan satu, lalu tekan Lanjutkan.",
    switched: "Mikrofon terputus. Rekaman berlanjut dengan mikrofon bawaan.",
    slept: "Komputer sempat tidur. Waktu itu tidak ada di rekaman.",
    limitSoon: "Rekaman berakhir sendiri setelah 3 jam. Rekaman ini sudah hampir 3 jam.",
    saved: "Rekaman tersimpan.",
    limit: "Rekaman mencapai 3 jam, jadi diselesaikan. Sudah tersimpan.",
    disk: "Disk hampir penuh, jadi rekaman diselesaikan. Sudah tersimpan.",
    elsewhere: "Rekaman diselesaikan di tempat lain.",
  },
);

/** A recorder or mic sentence in the page's language (REC_SAY is what is kept and compared); any other text as it is. */
export function recSay(text: string): string {
  const key = (Object.keys(REC_SAY) as (keyof typeof REC_SAY)[]).find((k) => REC_SAY[k] === text);
  return key ? SAY_WORDS()[key] : micNote(text);
}

/** What hears speech in a stream:the highest probability since the last call (null: not known). */
export interface Listener { prob(): number | null; wake(): void; close(): void }
type Listen = Pick<EventTarget, "addEventListener" | "removeEventListener">;

/** The browser, as the recorder uses it; tests pass fakes. */
export interface RecEnv {
  now(): number;
  later(fn: () => void, ms: number): () => void;
  /** Why this browser can't record, or null. */
  unavailable(): string | null;
  openMic(): Promise<MediaStream>;
  recorder(stream: MediaStream): MediaRecorder;
  listen(stream: MediaStream): Listener;
  /** Takes the one-recorder lock; null when another tab has it. */
  lock(): Promise<(() => void) | null>;
  /** Keeps the screen on; null where that does not exist. */
  awake(): Promise<{ release(): unknown } | null>;
  micBusy(): boolean;
  holdMic(): () => void;
  visible(): boolean;
  window: Listen;
  document: Listen;
  remember(note: string | null): void;
  start(body: RecStartBody): Promise<RecActive>;
  part(note: string, q: RecPartQuery, mime: string, audio: Blob): Promise<RecPartResult>;
  act(note: string, action: RecAction): Promise<RecStateResult>;
}

/** One MediaRecorder and what it recorded that is not uploaded yet. */
interface Live { r: MediaRecorder; up: SegmentUpload; chunks: Blob[]; ms: number; tick: number; cut: RecCut | null; done: boolean; stopped: Promise<void>; onStop: () => void }
interface Mic { stream: MediaStream; ears: Listener; since: number; replaced: boolean; close: () => void }
interface Session { note: string; up: Uploader; mic: Mic | null; cur: Live | null; prev: Live | null; /** Length of the segments before `cur`. */ before: number; free: (() => void)[] }

const failureText = (err: unknown, stopping: boolean): string | null => {
  if (!err) return null;
  const status = err instanceof FilesError ? err.status : 0;
  if (status === 0 || status === 503) return stopping ? REC_SAY.offlineEnd : REC_SAY.offline;
  return `The dashboard could not save the last part: ${whyFailed(err).replace(/\.$/, "")}. It is tried again; keep this tab open.`;
};

export function createRecorder(env: RecEnv) {
  let view = REC_IDLE;
  let s: Session | null = null;
  const subs = new Set<() => void>();
  const set = (patch: Partial<RecView>) => {
    if ((Object.keys(patch) as (keyof RecView)[]).every((k) => patch[k] === view[k])) return;
    view = { ...view, ...patch };
    subs.forEach((f) => f());
  };
  // Pause, resume, stop and a lost microphone each take a moment; they run one after the other.
  let last: Promise<unknown> = Promise.resolve();
  const serial = (fn: () => Promise<void>): Promise<void> => {
    const run = last.then(fn);
    last = run.catch((err: unknown) => console.error("recording: a step failed", err));
    return run;
  };

  // --- keeping the screen on: only while recording and visible; the browser drops it when the tab is hidden
  let wantAwake = false;
  let awake: { release(): unknown } | null = null;
  const stayAwake = async (on: boolean): Promise<void> => {
    wantAwake = on;
    const old = awake;
    awake = null;
    try {
      await old?.release();
      if (!on || !env.visible()) return;
      const got = await env.awake();
      if (wantAwake && !awake) awake = got;
      else await got?.release();
    } catch (err) {
      console.warn("recording: the screen may turn off", err);
    }
  };

  // --- a microphone that stops delivering
  let stopWaiting = () => {};
  const expectAudio = (on: boolean): void => {
    stopWaiting();
    stopWaiting = on ? env.later(() => set({ stalled: true }), STALL_MS) : () => {};
    set({ stalled: false });
  };

  // --- segments
  const total = (x: Session): number => x.before + (x.cur?.ms ?? 0);

  function flush(live: Live, cut?: RecCut): void {
    if (!live.chunks.length && !cut) return;
    live.up.add(new Blob(live.chunks), Math.round(live.ms), cut);
    live.chunks = [];
  }
  function finish(live: Live): void {
    if (live.done) return;
    live.done = true;
    flush(live, live.cut ?? "end");
    live.onStop();
  }
  function stopLive(live: Live): void {
    if (live.r.state === "inactive") finish(live);
    else live.r.stop();
  }

  /** Starts a recorder on `mic`; throws when the browser refuses. */
  function open(x: Session, mic: Mic): Live {
    const r = env.recorder(mic.stream);
    const at = env.now();
    let onStop = () => {};
    const stopped = new Promise<void>((resolve) => { onStop = resolve; });
    r.start(REC_CUT.SLICE_MS);
    expectAudio(true);
    const live: Live = { r, up: x.up.open(at, r.mimeType), chunks: [], ms: 0, tick: at, cut: null, done: false, stopped, onStop };
    r.ondataavailable = (e) => onSlice(x, mic, live, e.data);
    r.onstop = () => {
      const byItself = live.cut === null;
      finish(live);
      if (byItself) void micLost(x, mic); // nobody asked it to stop: its microphone is gone
    };
    r.onerror = () => void micLost(x, mic);
    return live;
  }

  /** Starts the next segment before the current one stops. When it can't start, the current one goes on. */
  function cut(x: Session, mic: Mic, live: Live, how: RecCut): boolean {
    let next: Live;
    try {
      next = open(x, mic);
    } catch (err) {
      console.warn("recording: the next segment could not start; this one goes on", err);
      return false;
    }
    live.cut = how;
    x.before += live.ms;
    x.cur = next;
    return true;
  }

  /** The clock of the recording: runs about once a second for each recorder, also in a hidden tab. */
  function onSlice(x: Session, mic: Mic, live: Live, audio: Blob): void {
    if (live.done) return;
    const now = env.now();
    const gapMs = now - live.tick;
    live.tick = now;
    if (gapMs > 0 && gapMs <= REC_CUT.GAP_MS) live.ms += gapMs;
    if (audio.size) live.chunks.push(audio);
    if (live.cut !== null || live !== x.cur) { if (live.chunks.length >= REC_CUT.PART_SLICES) flush(live); return; }
    expectAudio(true);
    if (x.prev) { stopLive(x.prev); x.prev = null; } // the overlap is over
    const how = cutAfter({ ms: live.ms, gapMs, prob: mic.ears.prob() });
    if (how && cut(x, mic, live, how === "gap" ? "end" : how)) {
      if (how === "hard") x.prev = live; // it goes on until the next one delivered its first second
      else stopLive(live);
      if (how === "gap") set({ hint: REC_SAY.slept });
    }
    if (!live.cut && live.chunks.length >= REC_CUT.PART_SLICES) flush(live);
    const ms = total(x);
    const read = live.ms >= REC_CUT.SOFT_MS && (view.hint === REC_SAY.slept || view.hint === REC_SAY.switched);
    set({ ms, ...(ms >= REC_WARN_MS ? { hint: REC_SAY.limitSoon } : read ? { hint: null } : {}) });
    if (ms >= REC_MAX_MS) void stop();
  }

  async function closeSegments(x: Session): Promise<void> {
    expectAudio(false);
    for (const live of [x.prev, x.cur]) {
      if (!live) continue;
      live.cut ??= "end";
      stopLive(live);
      let cancel = () => {};
      await Promise.race([live.stopped, new Promise<void>((resolve) => { cancel = env.later(resolve, STOP_WAIT_MS); })]);
      cancel();
      finish(live);
    }
    x.before = total(x);
    x.prev = x.cur = null;
    set({ ms: x.before });
  }

  // --- the microphone
  async function openMic(replaced = false): Promise<Mic> {
    const stream = await env.openMic();
    const track = stream.getAudioTracks()[0];
    const ears = env.listen(stream);
    const mic: Mic = { stream, ears, since: env.now(), replaced, close: () => {} };
    const onEnded = () => { if (s) void micLost(s, mic); };
    const onMute = () => set({ muted: track?.muted ?? false });
    track?.addEventListener("ended", onEnded);
    track?.addEventListener("mute", onMute);
    track?.addEventListener("unmute", onMute);
    mic.close = () => {
      track?.removeEventListener("ended", onEnded);
      track?.removeEventListener("mute", onMute);
      track?.removeEventListener("unmute", onMute);
      stream.getTracks().forEach((t) => t.stop());
      ears.close();
    };
    onMute();
    return mic;
  }
  function closeMic(x: Session): void {
    x.mic?.close();
    x.mic = null;
    set({ muted: false });
    void stayAwake(false);
  }

  /** The microphone is gone: close the segment, go on with the default one, else pause. */
  const micLost = (x: Session, mic: Mic): Promise<void> => serial(async () => {
    if (s !== x || x.mic !== mic || view.phase !== "recording") return;
    const hopeless = mic.replaced && env.now() - mic.since < MIC_STEADY_MS;
    await closeSegments(x);
    closeMic(x);
    if (!hopeless) {
      try {
        x.mic = await openMic(true);
        x.cur = open(x, x.mic);
        void stayAwake(true);
        set({ hint: REC_SAY.switched });
        return;
      } catch (err) {
        console.warn("recording: no other microphone", err);
        closeMic(x);
      }
    }
    x.up.act("pause");
    set({ phase: "paused", hint: REC_SAY.lost });
  });

  // --- the session
  const tellFailure = (x: Session) => { if (s === x) set({ problem: failureText(x.up.failure(), view.phase === "stopping") }); };

  function over(x: Session, text: string, good: boolean): void {
    if (s !== x) return;
    s = null;
    x.free.reverse().forEach((f) => f());
    void stayAwake(false);
    env.remember(null);
    view = { ...REC_IDLE, ended: { note: x.note, text, good } };
    subs.forEach((f) => f());
  }

  function createSession(active: RecActive, free: (() => void)[]): Session {
    const note = active.note;
    const x: Session = { note, mic: null, cur: null, prev: null, before: active.seconds * 1000, free, up: createUploader({
      part: (q, mime, audio) => env.part(note, q, mime, audio),
      act: (action) => env.act(note, action),
      now: env.now,
      later: env.later,
      onChange: () => tellFailure(x),
      onFinished: () => over(x, REC_SAY.saved, true),
      onOver: (ended: RecEnd | null, unsentMs: number) => void serial(async () => {
        if (s !== x) return;
        await closeSegments(x);
        closeMic(x);
        if (ended === "limit" || ended === "disk") over(x, REC_SAY[ended], true);
        else if (unsentMs > 0) over(x, cutShort(unsentMs), false);
        else over(x, REC_SAY.elsewhere, true);
      }),
    }, active.nextSeg) };
    const onLeave = (e: Event) => { if (x.up.waiting() > 0) e.preventDefault(); }; // the browser asks before audio is lost
    const onBack = () => {
      if (!env.visible()) return;
      x.up.retryNow();
      x.mic?.ears.wake();
      if (view.phase === "recording") void stayAwake(true);
    };
    env.window.addEventListener("beforeunload", onLeave);
    env.window.addEventListener("online", onBack);
    env.document.addEventListener("visibilitychange", onBack);
    free.push(() => {
      x.up.close();
      env.window.removeEventListener("beforeunload", onLeave);
      env.window.removeEventListener("online", onBack);
      env.document.removeEventListener("visibilitychange", onBack);
    });
    return x;
  }

  /** Takes the lock and the microphone, then the recording from `from`. Returns why not, or null when it records. */
  async function begin(from: () => Promise<RecActive>, first: RecAction | null): Promise<string | null> {
    if (view.phase !== "idle") return REC_SAY.running;
    const why = env.unavailable() ?? (env.micBusy() ? REC_SAY.busy : null);
    if (why) return why;
    view = { ...REC_IDLE, phase: "starting" };
    subs.forEach((f) => f());
    const free: (() => void)[] = [env.holdMic()];
    let mic: Mic | null = null;
    let active: RecActive | null = null;
    try {
      const unlock = await env.lock();
      if (!unlock) throw new Error(REC_SAY.otherTab);
      free.push(unlock);
      mic = await openMic().catch((cause: unknown) => { throw new Error(micError(cause), { cause }); });
      active = await from();
      const x = createSession(active, free);
      if (first) x.up.act(first);
      x.mic = mic;
      x.cur = open(x, mic);
      s = x;
      env.remember(active.note);
      void stayAwake(true);
      set({ phase: "recording", note: active.note, title: active.title, ms: x.before });
      return null;
    } catch (err) {
      mic?.close();
      free.reverse().forEach((f) => f());
      expectAudio(false);
      set(REC_IDLE);
      // The note was made but nothing can be recorded: don't leave it running.
      if (active && !first) env.act(active.note, "finish").catch((e: unknown) => console.warn("recording: could not finish the empty recording", e));
      return whyFailed(err);
    }
  }

  const stop = (): Promise<void> => {
    if (!s || view.phase === "stopping" || view.phase === "starting") return last.then(() => undefined);
    const x = s;
    return serial(async () => {
      if (s !== x || view.phase === "stopping") return;
      set({ phase: "stopping", hint: null });
      tellFailure(x);
      await closeSegments(x);
      closeMic(x);
      x.up.act("finish"); // the lock and the hold stay until the host has everything
    });
  };

  return {
    subscribe: (f: () => void) => { subs.add(f); return () => { subs.delete(f); }; },
    snapshot: () => view,
    /** Makes the note and records into it. Returns why not, or null. */
    start: (body: RecStartBody) => begin(() => env.start(body), null),
    /** Goes on with a recording whose page is gone (a reload). Returns why not, or null. */
    continue: (active: RecActive) => begin(async () => active, "resume"),
    /** Closes the segment and lets go of the microphone. */
    pause: (): Promise<void> => serial(async () => {
      if (!s || view.phase !== "recording") return;
      const x = s;
      set({ phase: "paused", hint: null });
      await closeSegments(x);
      closeMic(x);
      x.up.act("pause");
    }),
    resume: (): Promise<void> => serial(async () => {
      if (!s || view.phase !== "paused") return;
      const x = s;
      try {
        x.mic = await openMic();
        x.up.act("resume");
        x.cur = open(x, x.mic);
        void stayAwake(true);
        set({ phase: "recording", hint: null });
      } catch (err) {
        if (x.mic) x.up.act("pause"); // the recorder did not start after "resume" was sent
        closeMic(x);
        set({ hint: micError(err) });
      }
    }),
    stop,
    /** The message about the last recording was read. */
    dismiss: () => set({ ended: null }),
  };
}
export type Recorder = ReturnType<typeof createRecorder>;
