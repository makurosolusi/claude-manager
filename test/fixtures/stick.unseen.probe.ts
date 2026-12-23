// test-only: runs useStickToEnd on the minimal hook runtime (mini.react.ts). Run in its own process; exits 0 when the count is right.
import { render } from "./mini.react.ts";

(globalThis as any).document = { addEventListener() {}, removeEventListener() {} };
const { useStickToEnd } = await import("../../src/web/lib/stick.bottom.use.ts");
let count = 5;
const draw = () => render(() => useStickToEnd(count));
let out = draw();
const el = { clientHeight: 400, scrollHeight: 4000, scrollTop: 0, firstElementChild: null, scrollTo() {} };
(out.ref as { current: unknown }).current = el;
out.onScroll(); // the reader is 3600 px above the end
draw();
count = 8; // three messages arrive
out = draw();
console.log(JSON.stringify({ atBottom: out.atBottom, unseen: out.unseen }));
process.exit(out.atBottom === false && out.unseen === 3 ? 0 : 1);
