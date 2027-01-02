import { isDictating, onMicLock } from "./conversation.lock.ts";
import type { ManagersSocket } from "./managers.socket.ts";
import { audioReady, onVoiceEvent, soundOn, tabPlayer, talking, type VoiceEvent } from "./voice.browser.ts";
import { clipState, doneClips, forgetClips, givenClips, isQueued, onClipState, takeClip } from "./voice.given.ts";
import { PageLease } from "./voice.lease.page.ts";
import { onGoOn, onSpeechChange, ownSpeech, pausedByOwner, setSpeechEars, setSpeechElsewhere, stopAllSpeech } from "./voice.stop.ts";
import { setUnheard } from "./voice.unheard.ts";
import type { EarsSign } from "../../server/managers.types.ts";

// This page and the dashboard server (server/voice.relay.ts): it says what it can do and is doing, plays the clips it is given while it has
// the lease, and drops them when another page takes over.

type VoiceLine = Pick<ManagersSocket, "on" | "up" | "sendVoice">;
let line: VoiceLine | null = null;
let lease: PageLease | null = null;
let inputAt: number | null = null; // his last click or key here
let goOn = false; // he pressed Go on and the server has not heard it yet
let reads = false; // what speaks here is a reply the server gave
/** The turns given here lately. What still comes of a lost one goes to another page, or comes again under another name. */
const turns = new Map<string, "here" | "lost">();
const TURNS_MAX = 64;
/** Whether he paused here and a player is active, as last told. */
let told = { paused: false, reading: false };
let toldMic = false; // a dictation runs here, as last told

function holds(): boolean {
  if (givenClips().length > 0) reads = true;
  else if (ownSpeech().state === "idle") reads = false;
  return reads;
}

/** The reply is no longer this page's; the host is not told. */
function lose(): void {
  for (const turn of turns.keys()) turns.set(turn, "lost");
  forgetClips();
  stopAllSpeech({ host: false });
  reads = false;
  lease?.check();
}

/** Tells the dashboard server what this page can do and is doing, so it picks the page that reads the next reply. */
export function tellPage(input = false): void {
  if (input) inputAt = Date.now();
  report(input);
}
function report(input: boolean, newLine = false): void {
  if (!line || !lease || lease.gone) return;
  const off = !soundOn() && givenClips("tab").length > 0; // voice was switched off here
  if (off) lose();
  const fresh = lease.fresh();
  if (!holds() || pausedByOwner()) lease.check(); // before the server hears so: it gives the voice away then
  told = { paused: pausedByOwner(), reading: ownSpeech().state !== "idle" || holds() };
  const mic = isDictating();
  const sent = line.sendVoice({ type: "vpage", ...(mic ? { mic: true as const } : {}), audio: audioReady(), visible: document.visibilityState === "visible", input, ...(input ? { ago: Date.now() - inputAt! } : {}), talk: talking(), on: soundOn(), asks: true,
    ...told, ...(goOn ? { hand: true as const } : {}), ...(newLine ? { fresh: fresh && !told.paused, have: givenClips(), done: doneClips() } : {}) });
  if (sent) {
    goOn = false;
    toldMic = mic;
  }
  if (off) line.sendVoice({ type: "vbye" });
  lease.check();
}

/** A player started, ended or paused; pausing is his own hand on this page. */
function speechTold(): void {
  const paused = pausedByOwner();
  if (paused !== told.paused || (ownSpeech().state !== "idle" || holds()) !== told.reading) tellPage(paused && !told.paused);
}

/** Plays the clips the dashboard server gives this page and tells it how far each is; returns what ends that. */
export function listenVoice(socket: VoiceLine, toast: (t: { id: string; text: string }) => void, askMs?: number): () => void {
  line = socket;
  const mine = (lease = new PageLease({ ask: (n) => socket.sendVoice({ type: "vask", n }), holds, lose, askMs }));
  onClipState((f) => mine.gone || socket.sendVoice(f));
  const back = () => { report(inputAt !== null, true); mine.ask(); };
  // Browsers fire visibilitychange after pagehide, and a conversation ends then: nothing of that may reach the server after the goodbye.
  let gaveBack = false; // the goodbye went over the line there is now
  const bye = () => { mine.leave(); gaveBack = socket.sendVoice({ type: "vbye" }); };
  const shown = () => {
    if (!mine.gone) return; // a page that just loaded
    if (gaveBack) lose(); // the server has it; the one on a new line may not, so there the page says what it still has
    mine.gone = false;
    report(inputAt !== null, true); // as `back`; what it still has starts the asking anew
  };
  const win = window;
  win.addEventListener?.("pagehide", bye);
  win.addEventListener?.("pageshow", shown);
  const offs = [
    onSpeechChange(speechTold),
    onMicLock(() => { if (isDictating() !== toldMic) tellPage(); }),
    onGoOn(() => { if (!holds()) return; goOn = true; tellPage(true); }),
    () => { win.removeEventListener?.("pagehide", bye); win.removeEventListener?.("pageshow", shown); },
    socket.on("voice", (ev: VoiceEvent) => {
      const given = !ev.elsewhere && !ev.end && soundOn(); // switched off here a moment ago: the server takes it back as it hears so
      if (given && ev.turn !== undefined) {
        if (turns.get(ev.turn) === "lost") return;
        turns.set(ev.turn, "here");
        if (turns.size > TURNS_MAX) turns.delete(turns.keys().next().value!);
      }
      if (given && !takeClip(ev)) return;
      if (ev.stop) forgetClips();
      if (given) mine.check(); // before it can sound
      onVoiceEvent(ev, { visible: document.visibilityState === "visible", enqueue: (c) => tabPlayer().enqueue(c), toast });
      if (given && !isQueued(ev.id)) clipState(ev.id, "end"); // of a reply a newer one replaced
      mine.check();
    }),
    socket.on("vmay", (f: { n: number; ms: number }) => mine.answer(f.n, f.ms)),
    socket.on("vdrop", () => { lose(); mine.giveUp(); if (!mine.gone) socket.sendVoice({ type: "vbye" }); }),
    socket.on("vplaying", (f: { on: boolean }) => setSpeechElsewhere(f.on)),
    socket.on("vunheard", (f: { on: boolean }) => setUnheard(f.on)),
    socket.on("vears", (f: { state: "idle" } | EarsSign) => setSpeechEars(f.state === "idle" ? null : f, (what) => socket.sendVoice({ type: "vears", do: what }))),
    socket.on("connection", (f: { up: boolean }) => { gaveBack = false; if (f.up) back(); else { setSpeechElsewhere(false); setSpeechEars(null); setUnheard(false); } }),
  ];
  if (socket.up) back();
  return () => { for (const off of offs) off(); forgetClips(); setSpeechEars(null); setUnheard(false); turns.clear(); reads = toldMic = false; mine.check(); line = lease = null; };
}
