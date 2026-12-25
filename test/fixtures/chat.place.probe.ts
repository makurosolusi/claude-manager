// test-only: opens a chat he left in the middle through useStickToEnd and useChatPlace (mini.react.ts), its rows already on the page
// but not yet `ready` (that comes after a paint), and prints where the view stands.
import { render } from "./mini.react.ts";

/** The box shows 400 px of 2000; row "m3" starts 500 px into the content. */
const el = {
  clientHeight: 400, scrollHeight: 2000, firstElementChild: null, at: 0,
  get scrollTop() { return this.at; },
  set scrollTop(v: number) { this.at = Math.max(0, Math.min(v, this.scrollHeight - this.clientHeight)); },
  getBoundingClientRect: () => ({ top: 50 }),
  addEventListener() {}, removeEventListener() {},
};
const row = { id: "m3", getBoundingClientRect: () => ({ top: 50 + 500 - el.scrollTop }) };
const kept = JSON.stringify({ rows: [["m3", 20]], answer: "a1" });
Object.assign(globalThis, {
  location: { hash: "" },
  localStorage: { getItem: () => kept, setItem() {}, removeItem() {} },
  document: { addEventListener() {}, removeEventListener() {}, getElementById: (id: string) => (id === row.id ? row : null) },
});

const { useStickToEnd } = await import("../../src/web/lib/stick.bottom.use.ts");
const { useChatPlace } = await import("../../src/web/lib/chat.place.ts");

let count = 0, ready = false, box: typeof el | null = null;
const draw = () => render(() => {
  const scroll = useStickToEnd(count);
  (scroll.ref as { current: unknown }).current = box;
  useChatPlace("c1", scroll, { ready, answer: "a1", unread: () => false, loadEarlier: async () => false });
  return scroll;
});
draw(); // still connecting: no box, no messages
box = el;
count = 5;
let out = draw();
const first = { top: el.scrollTop, atBottom: out.atBottom, unseen: out.unseen };
out.onUserScroll();
el.scrollTop = 900;
out.onScroll();
ready = true;
out = draw();
console.log(JSON.stringify({ first, afterHisScroll: el.scrollTop }));
process.exit(0);
