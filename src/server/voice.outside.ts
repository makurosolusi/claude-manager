import { managersSettings } from "../config/config.managers.check.ts";
import { loadConfigSync } from "../config/config.store.ts";
import type { OutsideAction } from "../shortcuts/shortcuts.defaults.ts";
import { type OwnerLang, pickLang } from "../telegram/telegram.lang.ts";
import type { KeysEvent, KeysLine, KeySign, OutsideRules } from "./keys.types.ts";
import type { TermWs as Ws } from "./managers.term.ts";
import type { ServerFrame, VoiceFrame } from "./managers.types.ts";

// What a voice key pressed in another app does (docs/plans/voice-shortcuts-outside-t2496.md): one page on this computer gets it,
// and its microphone stays open only while the sign on the screen shows.

const ANSWER_MS = 1500;
const SIGN_MS = 1500;
const BEAT_MS = 2000;
const NOTE_MS = 6000;
/** A dashboard is opened at most once in this time. */
export const REOPEN_MS = 5000;
const SAY_MAX = 80;
/** `inputAt` of a page that was never used, before every other time (also one from before this server started). */
export const NEVER = -Number.MAX_SAFE_INTEGER;
const OPEN = 1;
const STATES = ["on", "paused", "off", "blocked", "none"];
const TEXT = {
  opening: { en: "Opening the dashboard. Press again.", id: "Membuka dashboard. Tekan sekali lagi." },
  silent: { en: "The dashboard did not answer. Reload it.", id: "Dashboard tidak menjawab. Muat ulang halamannya." },
} as const;

/** What the choice of a page looks at. */
export interface PageFacts { talk: boolean; mic: boolean; inputAt: number }

/** The page the key would end comes first (the dictating one for the dictate key, the talking one for any other), then the one used last. */
export function bestFirst(action: OutsideAction): (a: PageFacts, b: PageFacts) => number {
  const [first, then] = action === "dictate" ? (["mic", "talk"] as const) : (["talk", "mic"] as const);
  return (a, b) => Number(b[first]) - Number(a[first]) || Number(b[then]) - Number(a[then]) || b.inputAt - a.inputAt;
}

/** Words for the sign: one short line, or nothing. */
export const signText = (text = ""): string | undefined => [...text.replace(/\p{Cc}/gu, "")].slice(0, SAY_MAX).join("") || undefined;

export interface OutsideDeps {
  /** A read-only dashboard, or one without a token: nothing happens. */
  off: boolean;
  sockets: Iterable<Ws>;
  port: number;
  send: (ws: Ws, frame: ServerFrame) => void;
  page: (ws: Ws) => PageFacts | null;
  /** Pages that did not answer a press: no press goes to them. Whoever takes their messages removes them at the next one. */
  silent: WeakSet<Ws>;
  /** The pages on the computer with this listener; by default those on this one. */
  here?: (ws: Ws) => boolean;
  openDashboard?: () => void;
  lang?: () => OwnerLang;
  now?: () => number;
  /** Runs `fn` after `ms`; returns what cancels it. */
  later?: (fn: () => void, ms: number) => () => void;
}

/** The newest press sent to a page. `mic`: that page last said its microphone is open. */
interface Press { ws: Ws; press: string; action: OutsideAction; mic: boolean }

export function openInBrowser(port: number): void {
  if (process.platform !== "darwin") return;
  const url = `http://127.0.0.1:${port}/`;
  const failed = (why: string) => console.warn(`dashboard: open ${url} for a voice key: ${why}`);
  try {
    const proc = Bun.spawn(["open", url], { stdin: "ignore", stdout: "ignore", stderr: "ignore" });
    void proc.exited.then((code) => code === 0 || failed(`exit ${code}`));
  } catch (err) {
    failed((err as Error).message);
  }
}

export function createOutside(d: OutsideDeps) {
  const now = d.now ?? (() => performance.now());
  const later = d.later ?? ((fn, ms) => { const h = setTimeout(fn, ms); return () => clearTimeout(h); });
  const openDashboard = d.openDashboard ?? (() => openInBrowser(d.port));
  const lang = d.lang ?? (() => pickLang(managersSettings(loadConfigSync()).settings.ownerLanguage, ""));
  let line: KeysLine | null = null;
  let locked = false;
  let stopped = false;
  let shown = false; // the listener says a sign shows
  let active: Press | null = null;
  let held: Press | null = null; // the dictate press whose key is still down
  let openedAt = -Infinity;
  let answer: (() => void) | null = null;
  let confirm: (() => void) | null = null;
  let unsign: (() => void) | null = null;
  let beat: { press: string; cancel: () => void } | null = null;

  const here = d.here ?? ((ws: Ws) => ws.data.own === true || (ws.data.own === undefined && ws.data.hostPort === d.port));
  const pages = () => [...d.sockets].filter((ws) => ws.data.hello && ws.readyState === OPEN && !d.silent.has(ws) && here(ws)).flatMap((ws) => { const p = d.page(ws); return p ? [{ ws, ...p }] : []; });
  const pick = (action: OutsideAction): Ws | null => (active ? active.ws : pages().sort(bestFirst(action))[0]?.ws ?? null);

  function sign(s: KeySign) {
    unsign?.();
    unsign = null;
    if (s.kind === "off") shown = false; // ahead of the listener, so its late "gone" cannot end the next recording
    line?.sign(s);
  }
  /** Words that go away by themselves; no words, no sign. */
  function note(text?: string) {
    if (!text) return sign({ kind: "off" });
    sign({ kind: "note", text });
    unsign = later(() => sign({ kind: "off" }), NOTE_MS);
  }

  /** Beats go on exactly while there is a press and its sign shows. */
  function pulse() {
    const want = shown ? active : null;
    if (beat?.press === want?.press) return;
    beat?.cancel();
    beat = null;
    if (!want) return;
    const b = (beat = { press: want.press, cancel: () => {} });
    const tick = () => {
      d.send(want.ws, { type: "vbeat", press: want.press });
      b.cancel = later(tick, BEAT_MS);
    };
    tick();
  }

  function clear() {
    answer?.();
    confirm?.();
    answer = confirm = active = null;
    pulse();
  }
  /** Ends whatever runs in that page. */
  function lose(text?: string) {
    if (!active) return;
    d.send(active.ws, { type: "vkey", press: active.press, action: active.action, down: false, lost: true });
    held = null;
    clear();
    note(text);
  }

  function down(action: OutsideAction) {
    const ws = pick(action);
    if (!ws) {
      held = null;
      open();
      return note(TEXT.opening[lang()]);
    }
    const mic = active?.mic ?? false; // still open from the press before
    answer?.();
    active = { ws, press: crypto.randomUUID(), action, mic };
    if (action === "dictate") held = active;
    d.send(ws, { type: "vkey", press: active.press, action, down: true });
    answer = later(() => {
      d.silent.add(ws);
      lose(TEXT.silent[lang()]);
    }, ANSWER_MS);
    pulse();
  }
  function up(action: OutsideAction) {
    if (action !== "dictate" || !held) return;
    d.send(held.ws, { type: "vkey", press: held.press, action, down: false });
    held = null;
  }
  function open() {
    if (now() - openedAt < REOPEN_MS) return;
    openedAt = now();
    openDashboard();
  }

  function showing(on: boolean) {
    const gone = shown && !on;
    shown = on;
    if (on) {
      confirm?.();
      confirm = null;
    } else if (gone && active?.mic) return lose();
    pulse();
  }

  const rules = {
    attach(next: KeysLine | null) {
      if (d.off || stopped) return;
      lose(); // the new listener shows no sign for it
      unsign?.();
      unsign = null;
      line = next;
      locked = shown = false;
      pulse();
    },
    event(ev: KeysEvent) {
      if (d.off || stopped) return;
      if (ev.ev === "key") return locked ? undefined : ev.down ? down(ev.id) : up(ev.id);
      if (ev.ev === "sign") return showing(ev.on);
      if (ev.ev === "open") return open();
      if (ev.ev === "locked") locked = ev.locked;
      if (ev.ev === "stop" || (ev.ev === "locked" && ev.locked)) {
        lose();
        sign({ kind: "off" });
      }
    },
  } satisfies OutsideRules;

  return {
    ...rules,
    /** An earlier press still runs in a page here: the next one belongs to it. */
    busy: () => active !== null,
    /** The pages a press could go to, to be compared with those of other dashboards. */
    pages: (): PageFacts[] => (d.off || stopped ? [] : pages().map((p) => ({ talk: p.talk, mic: p.mic, inputAt: p.inputAt === 0 ? NEVER : p.inputAt }))),
    onFrame(ws: Ws, f: Extract<VoiceFrame, { type: "vkeyed" }>) {
      if (d.off || stopped || !active || active.ws !== ws || f.press !== active.press) return;
      if (!STATES.includes(f.state) || (f.say !== undefined && typeof f.say !== "string")) return;
      const say = signText(f.say);
      answer?.();
      answer = null;
      active.mic = f.state === "on";
      if (f.state !== "on") {
        confirm?.();
        confirm = null;
      }
      if (f.state === "on") {
        sign({ kind: "on", text: say });
        if (!shown) confirm ??= later(() => lose(), SIGN_MS);
      } else if (f.state === "paused") sign({ kind: "note", text: say });
      else {
        clear();
        note(say);
      }
    },
    /** That page's socket closed. */
    leave(ws: Ws) {
      if (held?.ws === ws) held = null;
      if (d.off || stopped || active?.ws !== ws) return;
      clear();
      sign({ kind: "off" });
    },
    stop() {
      stopped = true;
      clear();
      unsign?.();
      unsign = null;
    },
  };
}

export type Outside = ReturnType<typeof createOutside>;
