import { VoiceKeep } from "../src/host/voice.keep.ts";
import type { Ws } from "../src/server/managers.hub.ts";
import { createVoiceRelay } from "../src/server/voice.relay.ts";

// Dashboard pages, the lines, the server and the owner on one made-up clock, for voice.lease.test.ts. The relay and the page code are the
// real ones; made up are the clock, the lines, the sound and what the owner does. After every event it checks that one page speaks at most.

const built = await Bun.build({ entrypoints: [new URL("./voice.lease.entry.ts", import.meta.url).pathname], format: "cjs", target: "browser", define: { "process.env.NODE_ENV": '"production"' } });
if (!built.success) throw new AggregateError(built.logs, "the page code did not build");
const NAMES = ["module", "exports", "require", "globalThis", "window", "document", "Audio", "localStorage", "fetch", "URL", "location", "setTimeout", "clearTimeout", "setInterval", "clearInterval", "Date", "performance", "console"];
const pageCode = new Function(...NAMES, await built.outputs[0]!.text());
type PageCode = typeof import("./voice.lease.entry.ts");

export type Clip = { type: "voice"; id: string; text: string; at: number; managerId: string; turn?: string; seq?: number; end?: true; stop?: true };
/** `of`: the page whose computer runs it; it stands still while that sleeps. */
interface Job { at: number; fn: () => void; dead: boolean; of?: object }
/** What the hub remembers (managers.hub.ts VOICE_SEEN_MAX). */
const HUB_IDS = 50;
/** A page that wakes may sound this long, visible and hidden: it cannot know at once that it slept. */
const WAKES_MS = { visible: 250, hidden: 1000 };
export const SENTENCE = "Twenty letters here.";

export class World {
  t = 0;
  private jobs: Job[] = [];
  readonly pages: (Tab | OldTab)[] = [];
  relay: ReturnType<typeof createVoiceRelay> | null = null;
  private readonly host = new VoiceKeep(() => this.t);
  private readonly hub = new Set<string>();
  private readonly conns = new Set<Conn>();
  readonly lengths = new Map<string, number>();
  readonly saidAt = new Map<string, number>();
  readonly heard = new Set<string>();
  /** Sent to a page of an earlier build on a dead line: it cannot say that it did not get them. */
  readonly missed = new Set<string>();
  /** Every time two pages spoke at once. */
  readonly overlaps: string[] = [];
  readonly log: string[] = [];
  /** Also log what goes over the lines. */
  frames = false;
  readonly random: () => number;
  /** How long one frame takes. */
  delay: () => number = () => 5;
  constructor(random: () => number = () => 0.5) { this.random = random; this.serve(); }

  note(s: string) { this.log.push(`${(this.t / 1000).toFixed(2)} ${s}`); }
  after(ms: number, fn: () => void, of?: object): Job {
    const j = { at: this.t + Math.max(0, ms), fn, dead: false, of };
    this.jobs.push(j);
    return j;
  }
  /** What runs on that computer happens `ms` later. */
  freeze(of: object, ms: number) { for (const j of this.jobs) if (j.of === of) j.at += ms; }
  async run(ms: number): Promise<void> {
    const until = this.t + ms;
    await flush();
    for (;;) {
      this.jobs = this.jobs.filter((j) => !j.dead);
      let next: Job | null = null;
      for (const j of this.jobs) if (j.at <= until && (!next || j.at < next.at)) next = j;
      if (!next) break;
      this.t = Math.max(this.t, next.at);
      next.dead = true;
      next.fn();
      this.check();
      await flush();
      this.check();
    }
    this.t = until;
  }
  /** Does it now and lets what follows at once happen. */
  async act(fn: () => void): Promise<void> { fn(); this.check(); await flush(); this.check(); }
  check() {
    const on = this.pages.filter((p) => p.speaking() !== null && !(p instanceof Tab && this.t - p.woke <= WAKES_MS[p.hidden() ? "hidden" : "visible"]));
    if (on.length > 1) this.overlaps.push(`${(this.t / 1000).toFixed(2)}: ${on.map((p) => `${p.name}=${p.speaking()}`).join(" ")}`);
  }

  // ---- the server and the host
  serve() {
    if (this.relay) return;
    const from = this.t;
    const relay = createVoiceRelay({ send: (ws, f) => (ws as unknown as Conn).toPage(f), now: () => this.t - from,
      later: (fn, ms) => { const j = this.after(ms, fn); return () => { j.dead = true; }; } });
    this.relay = relay;
    this.hub.clear();
    this.replay();
  }
  /** The hub listens to the host (again), which then says once more what it said lately. */
  replay() { for (const ev of this.host.lately()) this.toRelay(ev as Clip); }
  /** So much was said meanwhile that the hub knows none of the earlier ids. */
  fillHub() { this.hub.clear(); for (let i = 0; i < HUB_IDS; i++) this.hub.add(`other-${i}`); }
  private toRelay(ev: Clip) {
    if (!this.relay || this.hub.has(ev.id)) return;
    this.hub.add(ev.id);
    if (this.hub.size > HUB_IDS) this.hub.delete(this.hub.values().next().value!);
    this.relay.announce(ev);
  }
  /** The server dies; every line ends. */
  kill() {
    this.note("server gone");
    this.relay?.stop();
    this.relay = null;
    for (const c of [...this.conns]) c.end(0, 0);
  }
  announce(ev: Clip) {
    this.note(`says ${ev.id}`);
    if (!ev.end) this.lengths.set(ev.id, this.lengths.get(ev.id) ?? 1000 + Math.floor(this.random() * 1500));
    this.host.put(ev);
    this.toRelay(ev);
  }
  say(id: string, turn?: string, seq?: number, ms = 2000) {
    this.lengths.set(id, ms);
    this.saidAt.set(id, this.t);
    this.announce({ type: "voice", id, text: SENTENCE, at: this.t, managerId: "m", ...(turn === undefined ? {} : { turn, seq }) });
  }
  endTurn(turn: string, seq: number) { this.announce({ type: "voice", id: `${turn}-end`, text: "", at: this.t, managerId: "m", turn, seq, end: true }); }
  stopAll() { this.announce({ type: "voice", id: `stop-${this.t}`, text: "", at: this.t, managerId: "m", end: true, stop: true }); }
  connect(page: Tab | OldTab): Conn { const c = new Conn(this, page); this.conns.add(c); return c; }
  forget(c: Conn) { this.conns.delete(c); }
}
const flush = () => new Promise<void>((r) => setImmediate(r));

/** One WebSocket between a page and the server: frames arrive in order, each after its delay. */
export class Conn {
  readyState = 0;
  onopen: ((e: unknown) => void) | null = null;
  onmessage: ((e: { data: unknown }) => void) | null = null;
  onclose: ((e: { code: number }) => void) | null = null;
  private whole = true;
  private joined = false;
  private upAt = 0;
  private downAt = 0;
  private left = false;
  constructor(private readonly w: World, private readonly page: Tab | OldTab) {
    w.after(w.delay(), () => this.awake(() => {
      if (!w.relay || !this.whole) return this.end(0, 0);
      this.readyState = 1;
      this.onopen?.({});
    }));
  }
  send(data: string) {
    if (!this.whole) return;
    this.upAt = Math.max(this.upAt, this.w.t + this.w.delay());
    this.w.after(this.upAt - this.w.t, () => {
      if (this.w.frames) this.w.note(`  ${this.whole ? "" : "LOST "}of ${this.page.name}: ${data}`);
      if (!this.whole || !this.w.relay) return;
      const f = JSON.parse(data);
      if (f.type === "vpage" && this.page instanceof Tab) this.page.toldTo = this.w.relay;
      if (f.type !== "hello") return this.w.relay.onFrame(this as unknown as Ws, f);
      this.joined = true;
      this.toPage({ type: "ready" });
      this.w.relay.join(this as unknown as Ws, f.page);
    });
  }
  toPage(f: object) {
    if (!this.whole) return this.missed(f as Clip);
    const data = JSON.stringify(f);
    this.downAt = Math.max(this.downAt, this.w.t + this.w.delay());
    this.w.after(this.downAt - this.w.t, () => this.awake(() => {
      if (this.w.frames) this.w.note(`  ${this.whole ? "" : "LOST "}to ${this.page.name}: ${data}`);
      if (this.whole && this.page.alive) this.onmessage?.({ data });
      else this.missed(f as Clip);
    }));
  }
  /** What comes while the page sleeps, it hears as it wakes. */
  private awake(fn: () => void) {
    const left = this.page instanceof Tab ? this.page.woke - this.w.t : 0;
    if (left > 0) this.w.after(left, () => this.awake(fn)); else fn();
  }
  private missed(f: Clip) { if (f.type === "voice" && !f.end && this.page instanceof OldTab) this.w.missed.add(f.id); }
  /** Nothing gets through any more; each side notices after its own time. */
  end(pageMs: number, serverMs: number, code = 1006) {
    this.whole = false;
    const relay = this.w.relay;
    this.w.after(serverMs, () => {
      if (this.left || !this.joined) return;
      this.left = true;
      if (relay === this.w.relay) relay?.leave(this as unknown as Ws);
    });
    this.w.after(pageMs, () => this.awake(() => {
      if (this.readyState === 3) return;
      this.readyState = 3;
      this.w.forget(this);
      if (this.page.alive) this.onclose?.({ code });
    }));
  }
  close(code = 1000) { this.end(0, this.w.delay(), code); }
}

/** A page with the real code: its own modules, clock, sound and storage. */
export class Tab {
  alive = true;
  on = true;
  /** What its wall clock shows beyond the true time. */
  offset: number;
  conn: Conn | null = null;
  /** The server start that knows what this page holds. */
  toldTo: World["relay"] = null;
  readonly v: PageCode;
  readonly socket: InstanceType<PageCode["ManagersSocket"]>;
  /** When it fell silent and began to sound, for what is said to be heard without a pause. */
  readonly quiet: number[] = [];
  readonly win = new EventTarget();
  private readonly stored = new Map<string, string>();
  private readonly doc = Object.assign(new EventTarget(), { visibilityState: "visible" });
  private gesture = false;
  private readonly sounds = new Set<{ now: string | null; at: number }>();
  /** Its computer sleeps until then, or woke then. */
  woke = -Infinity;
  /** For how long in all. */
  private slept = 0;
  private stop: () => void;
  constructor(private readonly w: World, readonly name: string, o: { clicked?: boolean; hidden?: boolean; offset?: number } = {}) {
    this.offset = o.offset ?? 0;
    if (o.hidden) this.doc.visibilityState = "hidden";
    const module = { exports: {} as PageCode };
    const g = this.globals();
    pageCode(...NAMES.map((n) => (n === "module" ? module : n === "exports" ? module.exports : g[n])));
    this.v = module.exports;
    this.win.addEventListener(this.v.PREF_EVENT, () => this.v.tellPage()); // as use.voice.seen.ts does
    this.doc.addEventListener("visibilitychange", () => this.v.tellPage());
    this.win.addEventListener("storage", (e) => this.v.onStorage(e as StorageEvent));
    w.pages.push(this);
    if (o.clicked !== false) this.click();
    this.socket = new this.v.ManagersSocket({ url: "ws://x", getToken: async () => "t", createSocket: () => (this.conn = w.connect(this)) as never,
      setTimer: (fn, ms) => (g.setTimeout as (f: () => void, ms: number) => number)(fn, ms), clearTimer: (h) => (g.clearTimeout as (h: unknown) => void)(h), random: w.random });
    this.stop = this.v.listenVoice(this.socket, () => undefined);
  }
  private globals(): Record<string, unknown> {
    const w = this.w;
    const tab = this;
    const jobs = new Map<number, Job>();
    let n = 0;
    const hidden = () => this.doc.visibilityState === "hidden";
    const timer = (fn: () => void, ms: number, every: boolean) => {
      const id = ++n;
      const plan = () => {
        const run = () => {
          if (!this.alive) return;
          if (every) plan(); else jobs.delete(id);
          fn();
        };
        // a browser wakes a hidden page once a second
        jobs.set(id, w.after(ms, () => (hidden() ? void jobs.set(id, w.after(1000 - (w.t % 1000), run, tab)) : run()), tab));
      };
      plan();
      return id;
    };
    const clear = (id: number) => { const j = jobs.get(id); if (j) j.dead = true; jobs.delete(id); };
    const stored = this.stored;
    const ids = new WeakMap<object, string>();
    class Sound {
      onended: (() => void) | null = null;
      onerror = null;
      srcObject = null;
      now: string | null = null;
      private url = "";
      at = 0;
      private pos = 0;
      private job: Job | null = null;
      private blessed = false;
      constructor() { tab.sounds.add(this); }
      get src() { return this.url; }
      set src(u: string) { this.pause(); this.url = u; this.pos = 0; }
      get currentTime() { return (this.pos + (this.now === null ? 0 : w.t - this.at)) / 1000; }
      get duration() { return (w.lengths.get(this.url.slice(5)) ?? 50) / 1000; }
      play() {
        if (!this.blessed && !tab.gesture) return Promise.reject(new DOMException("no", "NotAllowedError"));
        this.blessed = true;
        if (!this.url.startsWith("clip:") || this.now !== null) return Promise.resolve();
        const id = this.url.slice(5);
        this.now = id;
        this.at = w.t;
        w.note(`${tab.name} sounds ${id} from ${this.pos}`);
        this.job = w.after(this.duration * 1000 - this.pos, () => {
          if (!tab.alive) return;
          this.now = null;
          w.heard.add(id);
          w.note(`${tab.name} heard ${id}`);
          this.onended?.();
        }, tab);
        return Promise.resolve();
      }
      pause() {
        if (this.now === null) return;
        w.note(`${tab.name} quiet ${this.now}`);
        tab.quiet.push(w.t);
        this.pos += w.t - this.at;
        this.now = null;
        if (this.job) this.job.dead = true;
      }
    }
    const answer = (ms: number, o: object) => new Promise((r) => w.after(ms, () => r({ ok: true, status: 200, json: async () => o, blob: async () => o }), tab));
    const DateHere = class extends Date { constructor() { super(w.t + tab.offset); } static override now() { return 1_000_000_000 + w.t + tab.offset; } };
    return {
      require: (id: string) => { throw new Error(`not bundled: ${id}`); },
      globalThis: { crypto }, window: this.win, document: this.doc, Audio: Sound, console: { ...console, warn: (...a: unknown[]) => w.note(`${this.name} warns ${a.join(" ")}`) },
      localStorage: { getItem: (k: string) => stored.get(k) ?? null, setItem: (k: string, v: string) => void stored.set(k, v) },
      fetch: (url: string) => {
        if (!url.includes("/clip/")) return answer(1, { token: "t" });
        const blob = {};
        ids.set(blob, url.split("/").at(-1)!);
        return answer(this.w.random() * 300, blob);
      },
      URL: { createObjectURL: (b: object) => (ids.has(b) ? `clip:${ids.get(b)}` : "silent"), revokeObjectURL: () => undefined },
      location: { protocol: "http:", host: "x" },
      setTimeout: (fn: () => void, ms = 0) => timer(fn, ms, false), clearTimeout: clear, setInterval: (fn: () => void, ms = 0) => timer(fn, ms, true), clearInterval: clear,
      Date: DateHere, performance: { now: () => w.t - this.slept },
    };
  }
  /** Its computer sleeps: timers and sound stand still, only the wall clock goes on. */
  sleep(ms: number) {
    this.w.note(`${this.name} sleeps for ${ms}`);
    this.w.freeze(this, ms);
    for (const s of this.sounds) s.at += ms;
    this.slept += ms;
    this.woke = this.w.t + ms;
  }
  asleep(): boolean { return this.woke > this.w.t; }
  speaking(): string | null { return this.alive && !this.asleep() ? ([...this.sounds].find((s) => s.now !== null)?.now ?? null) : null; }
  /** It has something it cannot play before a click. */
  offers(): boolean { return this.alive && this.v.clipHeld(); }
  has(): string[] { return this.v.givenClips().map((c) => c.id); }
  hidden(): boolean { return this.doc.visibilityState === "hidden"; }
  state() { return this.v.getSpeech().state; }
  click() {
    this.w.note(`${this.name} click`);
    this.gesture = true;
    this.v.noteInput();
    this.v.openTabAudio();
    this.gesture = false;
    this.v.tellPage(true);
  }
  show(on: boolean) { this.w.note(`${this.name} ${on ? "shown" : "hidden"}`); this.doc.visibilityState = on ? "visible" : "hidden"; this.doc.dispatchEvent(new Event("visibilitychange")); }
  pause() { if (this.v.pauseSpeech()) this.w.note(`${this.name} pause`); }
  goOn() { if (this.v.resumeSpeech()) this.w.note(`${this.name} go on`); }
  voice(on: boolean) { this.w.note(`${this.name} voice ${on ? "on" : "off"}`); this.on = on; this.v.setBrowserVoice(on); }
  /** He switches voice in another tab of this browser. */
  voiceBeside(on: boolean) {
    this.w.note(`${this.name} hears voice ${on ? "on" : "off"}`);
    this.on = on;
    this.stored.set("cm.voice.browser", on ? "on" : "off");
    this.win.dispatchEvent(Object.assign(new Event("storage"), { key: "cm.voice.browser" }));
  }
  /** As browsers do when he leaves the page: the goodbye, and only then hidden. */
  leave() { this.w.note(`${this.name} leaves`); this.win.dispatchEvent(new Event("pagehide")); this.show(false); }
  /** Back to it from the browser's memory. */
  comeBack() { this.show(true); this.win.dispatchEvent(new Event("pageshow")); }
  /** The line dies without a word; the page and the server notice later. */
  cut(pageMs: number, serverMs = pageMs) { this.w.note(`${this.name} line dead, seen after ${pageMs} / ${serverMs}`); this.conn?.end(pageMs, serverMs); }
  /** `kind`: closed as it should be, or gone without a word (a crash, the lid). */
  close(kind: "closed" | "gone", code = 1001, serverMs = 5) {
    this.w.note(`${this.name} ${kind}`);
    if (kind === "closed") this.leave();
    this.alive = false;
    if (kind === "closed") this.w.after(5, () => this.conn?.end(0, serverMs, code)); // what it said last still gets out
    else this.conn?.end(0, serverMs, code);
  }
}

/** A page of an earlier build: it plays what it is given at once and one after the other, and says nothing about it. */
export class OldTab {
  alive = true;
  readonly on = true;
  private readonly queue: string[] = [];
  private now: string | null = null;
  private job: Job | null = null;
  private conn!: Conn;
  constructor(private readonly w: World, readonly name: string) { w.pages.push(this); this.open(); }
  private open() {
    const c = (this.conn = this.w.connect(this));
    c.onopen = () => c.send(JSON.stringify({ type: "hello", token: "t" }));
    c.onmessage = (e) => {
      const f = JSON.parse(String(e.data));
      if (f.type !== "voice") return;
      if (f.stop) { this.queue.length = 0; this.now = null; if (this.job) this.job.dead = true; return this.w.note(`${this.name} stopped`); }
      if (f.end || f.elsewhere) return;
      this.queue.push(f.id);
      this.next();
    };
    c.onclose = () => void this.w.after(1000, () => { if (this.alive) this.open(); });
  }
  private next() {
    if (this.now !== null || !this.queue.length || !this.alive) return;
    const id = (this.now = this.queue.shift()!);
    this.w.note(`${this.name} sounds ${id}`);
    this.job = this.w.after(this.w.lengths.get(id)!, () => { this.now = null; this.w.heard.add(id); this.next(); });
  }
  speaking(): string | null { return this.alive ? this.now : null; }
  cut(pageMs: number, serverMs = pageMs) { this.w.note(`${this.name} line dead, seen after ${pageMs} / ${serverMs}`); this.conn.end(pageMs, serverMs); }
  close() { this.w.note(`${this.name} closed`); this.alive = false; if (this.job) this.job.dead = true; this.conn.end(0, 5); }
}
