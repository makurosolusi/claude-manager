// test-only: plays one scene of a chat whose message is read aloud through useStickToEnd (mini.react.ts) and prints where the view stands.
import { render } from "./mini.react.ts";

(globalThis as any).document = { addEventListener() {}, removeEventListener() {} };
(globalThis as any).window = { onscrollend: null };
const { useStickToEnd } = await import("../../src/web/lib/stick.bottom.use.ts");
const { askPassage, setPassage } = await import("../../src/web/lib/reading.follow.ts");
const { clipEnded, clipStarted, noteClipText, STOPPED_MS, subtitleStopped } = await import("../../src/web/lib/subtitle.store.ts");

const BOX = 400, BOX_TOP = 50;
const style = new Map<string, string>();
const inner = { style: { setProperty: (k: string, v: string) => void style.set(k, v), removeProperty: (k: string) => void style.delete(k) } };
const room = () => Number.parseFloat(style.get("--voice-room") ?? "0");
const rows = new Set<object>();
/** Every move of the view: "glide" is a smooth scroll, "set" a jump. */
let moves: string[] = [];
const el = {
  clientHeight: BOX, content: 2200, firstElementChild: inner, focus() {}, at: 1800,
  get scrollHeight() { return Math.max(BOX, this.content + room()); },
  get scrollTop() { return Math.min(this.at, this.scrollHeight - BOX); },
  set scrollTop(v: number) { this.at = Math.max(0, Math.min(v, this.scrollHeight - BOX)); moves.push(`set ${this.at}`); },
  scrollTo(o: { top: number }) { this.at = Math.max(0, Math.min(o.top, this.scrollHeight - BOX)); moves.push(`glide ${this.at}`); },
  getBoundingClientRect: () => ({ top: BOX_TOP }),
  contains: (r: object) => rows.has(r),
};
const rect = (top: number, height: number) => ({ top: BOX_TOP + top - el.scrollTop, bottom: BOX_TOP + top - el.scrollTop + height, height }) as DOMRect;
/** A message of the chat, or of another one. */
const message = (id: string, top: number, height: number, o: { last?: boolean; here?: boolean } = {}) => {
  const row = { isConnected: true, dataset: o.last ? { last: "" } : {}, getBoundingClientRect: () => rect(top, height) } as unknown as HTMLElement;
  if (o.here !== false) rows.add(row);
  return { id, row };
};

let count = 1;
const draw = () => render(() => useStickToEnd(count, null));
let out = draw();
(out.ref as { current: unknown }).current = el;
out = draw();
moves = [];
/** The browser tells that the view moved and then stood still. */
const scrolled = () => { out.onScroll(); out.onScrollEnd(); out = draw(); };
/** His own hand. */
const wheel = (to: number) => { out.onUserScroll({ type: "wheel" }); el.at = to; scrolled(); };

let n = 0, now = "";
const HEIGHT = 20;
/** The voice reads the sentence that stands `top` px into the chat; null: it is not found in its message. */
const read = (m: ReturnType<typeof message>, top: number | null, o: { turn?: string; managerId?: string } = {}) => {
  const id = `c${n++}`, turn = o.turn ?? "t1", managerId = o.managerId ?? "m1";
  if (now) clipEnded(now);
  noteClipText({ id, text: "A sentence of it.", managerId, turn, msgId: m.id });
  clipStarted(id, 1, () => 1);
  now = id;
  setPassage({ id, turn, managerId, msgId: m.id, row: m.row, at: () => (top === null ? null : rect(top, HEIGHT)) });
  scrolled();
};
/** The reply is over; what the chat does once its line went. */
const over = async () => {
  noteClipText({ id: "end", text: "", end: true, turn: "t1" });
  clipEnded(now);
  await Bun.sleep(STOPPED_MS + 50);
  scrolled();
};
const say = (extra: object = {}) => ({ top: el.scrollTop, room: room(), atBottom: out.atBottom, unseen: out.unseen, moves, ...extra });

const scenes: Record<string, () => object | Promise<object>> = {
  long: async () => {
    const m = message("a", 1000, 1200, { last: true }), tops: number[] = [];
    for (const at of [1000, 1600, 2100]) { read(m, at); tops.push(el.scrollTop); }
    const under = room();
    await over();
    return say({ tops, under });
  },
  short: async () => {
    el.content = 900; el.at = 500;
    read(message("a", 860, 40, { last: true }), 870);
    const during = { top: el.scrollTop, room: room() };
    await over();
    return say({ during });
  },
  tiny: async () => { // the chat does not fill its box
    el.content = 300; el.at = 0;
    read(message("a", 260, 40, { last: true }), 270);
    const during = { top: el.scrollTop };
    await over();
    return say({ during });
  },
  writing: () => {
    const m = message("a", 1800, 400, { last: true });
    read(m, 1900);
    el.content += 800; count++;
    out = draw(); scrolled();
    return say();
  },
  wheel: async () => {
    const m = message("a", 1000, 1200, { last: true });
    read(m, 1100);
    wheel(0);
    read(m, 1600);
    const away = el.scrollTop;
    await over(); // the reply ends while he reads elsewhere
    return say({ away });
  },
  wheelBack: () => {
    const m = message("a", 1000, 1200, { last: true });
    read(m, 1100);
    wheel(0);
    read(m, 1600);
    wheel(1500);
    const again = el.scrollTop;
    read(m, 1800);
    return say({ again });
  },
  nudge: () => { // a small scroll that leaves the passage in view is still his
    const m = message("a", 1000, 1200, { last: true });
    read(m, 1100);
    wheel(850);
    read(m, 1150);
    return say();
  },
  tap: () => {
    const m = message("a", 1000, 1200, { last: true });
    read(m, 1100);
    out.onUserScroll({ type: "touchstart" });
    read(m, 1600);
    return say();
  },
  stop: async () => {
    read(message("a", 1000, 1200, { last: true }), 1100);
    subtitleStopped(true);
    await Bun.sleep(STOPPED_MS + 50);
    scrolled();
    return say();
  },
  two: () => {
    const a = message("a", 1000, 200), b = message("b", 1600, 600, { last: true });
    read(a, 1100);
    const first = el.scrollTop;
    read(b, 1700);
    return say({ first });
  },
  other: () => { read(message("x", 100, 100, { here: false }), 120, { managerId: "m2" }); el.content += 300; out = draw(); return say(); },
  unfound: () => { read(message("a", 2000, 200, { last: true }), null); return say(); },
  ask: () => {
    const m = message("a", 1000, 1200);
    wheel(0);
    read(m, 1600);
    const before = el.scrollTop;
    askPassage();
    scrolled();
    return say({ before });
  },
  askFirst: () => { wheel(0); askPassage(["a"]); read(message("a", 1000, 1200), 1600); return say(); },
  send: () => {
    const m = message("a", 1000, 1200);
    read(m, 1100);
    out.follow(); scrolled();
    read(m, 1200);
    return say();
  },
  jump: () => {
    const m = message("a", 1000, 1200);
    read(m, 1100);
    out.jump(); scrolled();
    read(m, 1200);
    return say();
  },
};
console.log(JSON.stringify(await scenes[process.argv[2]!]!()));
process.exit(0);
