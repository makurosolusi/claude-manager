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

const scenes: Record<string, () => object> = {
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
