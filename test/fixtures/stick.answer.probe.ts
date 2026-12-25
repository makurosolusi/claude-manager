// test-only: plays one scene of a chat with an answer through useStickToEnd (mini.react.ts) and prints where the view stands.
import { render } from "./mini.react.ts";

(globalThis as any).document = { addEventListener() {}, removeEventListener() {} };
const { useStickToEnd } = await import("../../src/web/lib/stick.bottom.use.ts");

/** The box shows 400 px; `node(top)` is an answer whose first line is `top` px into the content. */
const el = {
  clientHeight: 400, scrollHeight: 1000, firstElementChild: null, focus() {}, at: 0,
  get scrollTop() { return this.at; },
  set scrollTop(v: number) { this.at = Math.max(0, Math.min(v, this.scrollHeight - this.clientHeight)); },
  scrollTo(o: { top: number }) { this.scrollTop = o.top; },
  getBoundingClientRect: () => ({ top: 50 }),
};
const node = (top: number) => ({ getBoundingClientRect: () => ({ top: 50 + top - el.scrollTop }) }) as unknown as HTMLElement;

let count = 1;
let answer: { id: string; fresh: () => boolean; node: () => HTMLElement | null } | null = null;
const draw = () => render(() => useStickToEnd(count, answer));
let out = draw();
(out.ref as { current: unknown }).current = el;
out = draw();
/** An answer of `height` px lands under what is there. */
const land = (id: string, height: number, fresh = true) => {
  const top = el.scrollHeight;
  el.scrollHeight += height;
  count++;
  answer = { id, fresh: () => fresh, node: () => node(top) };
  out = draw();
  out.onScroll();
  out = draw();
};
const say = (extra: object = {}) => ({ top: el.scrollTop, end: el.scrollHeight - 400, atBottom: out.atBottom, reading: out.reading, unseen: out.unseen, ...extra });

/** A chat list of two 100 px rows at the end of the box, for the scenes that watch rows move. */
const moves: string[] = [];
const row = (id: string, top: number) => ({
  id, offsetTop: top, offsetHeight: 100, parentElement: { style: { overflowY: "" } }, isConnected: true,
  getAttribute: () => null, querySelector: () => null,
  animate: (frames: { transform: string }[]) => (moves.push(`${id} ${frames[0]!.transform}`), { cancel() {} }),
});
const chat = () => {
  Object.assign(globalThis, { getComputedStyle: () => ({ getPropertyValue: () => "200ms" }) });
  const rows = [row("a", 800), row("b", 900)];
  Object.assign(el, { clientWidth: 300, offsetTop: 0, querySelector: () => ({ children: rows }) });
  return rows;
};
/** A third row arrives under the two, as tall as a card. */
const arrive = (rows: ReturnType<typeof row>[]) => { rows.push(row("c", 1000)); el.scrollHeight += 100; out = draw(); };

const scenes: Record<string, () => object> = {
  glide: () => { const rows = chat(); el.scrollTop = 600; out = draw(); arrive(rows); return say({ moves }); },
  away: () => { const rows = chat(); el.scrollTop = 100; out.onScroll(); out = draw(); arrive(rows); return say({ moves }); },
  // At the very top the browser does not anchor: a page of history pushes the rows down and the view goes with them.
  atTop: () => { const rows = chat(); el.scrollTop = 0; out.onScroll(); out = draw(); for (const r of rows) r.offsetTop += 300; el.scrollHeight += 300; out = draw(); return say({ moves }); },
  long: () => { land("a", 900); return say(); },
  short: () => { land("a", 200); return say(); },
  read: () => { land("a", 900, false); return say(); },
  // Rows far off screen report a small size until they are drawn: the same answer turns out to be long a moment later.
  grows: () => { land("a", 120); el.scrollHeight += 800; out = draw(); return say(); },
  scrolledUp: () => { el.scrollTop = 100; out.onScroll(); out = draw(); land("a", 900); return say(); },
  hisScroll: () => { land("a", 900); out.onUserScroll(); el.scrollTop = 1200; out.onScroll(); el.scrollHeight += 300; out = draw(); return say(); },
  nextTurn: () => { land("a", 200); answer = null; el.scrollHeight += 2000; out = draw(); return say(); },
  jump: () => { land("a", 900); out.jump(); out = draw(); return say(); },
  follow: () => { land("a", 900); answer = null; out.follow(); el.scrollHeight += 500; out = draw(); return say(); },
};
console.log(JSON.stringify(scenes[process.argv[2]!]!()));
process.exit(0);
