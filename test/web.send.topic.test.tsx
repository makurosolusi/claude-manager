// T-2106 (#299): a message still on its way shows the same "About: …" line it will show once the chat has read it.
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, test } from "bun:test";
import { flushSync } from "react-dom";
import { createRoot, type Root } from "react-dom/client";
import { PendingBubbles } from "../src/web/components/workspace.chat.pending.tsx";
import { resetSession } from "../src/web/lib/api.write.ts";
import { NEED_ROLE, setFocusPick } from "../src/web/lib/companion.focus.ts";
import { useWorkspaceSend } from "../src/web/lib/workspace.send.ts";
import { installTinyDom, tinyBox } from "./tiny.dom.helpers.ts";

const TITLE = "Card spacing";
const LINE = `Owner is pointing at: ${NEED_ROLE} "${TITLE}" on /workspace (ref need:question:1)`;
const SHOWN = `About: ${TITLE}`;

const realFetch = globalThis.fetch;
const roots: Root[] = [];
let restore = () => {};
/** The text of each message the made-up server was asked to take; the first `refuse` asks fail. */
let posted: string[] = [];
let refuse = 0;
let out: ReturnType<typeof useWorkspaceSend>;
let box: ReturnType<typeof tinyBox>;

beforeAll(() => { restore = installTinyDom(); });
beforeEach(() => {
  posted = []; refuse = 0;
  resetSession();
  globalThis.fetch = (async (url: string, init?: RequestInit) => {
    if (String(url).endsWith("/session")) return Response.json({ token: "t" });
    posted.push((JSON.parse(String(init?.body)) as { text: string }).text);
    return posted.length <= refuse ? Response.json({ error: "no room" }, { status: 400 }) : Response.json({ accepted: true });
  }) as unknown as typeof fetch;
});
afterEach(() => { flushSync(() => { for (const r of roots.splice(0)) r.unmount(); }); setFocusPick(null); });
afterAll(async () => {
  await Bun.sleep(20); // React's own scheduler still looks at `window` once after the last unmount
  restore();
  globalThis.fetch = realFetch;
});

type Rec = Parameters<typeof useWorkspaceSend>[2];
function Page({ rec }: { rec?: Rec }) {
  out = useWorkspaceSend("m1", undefined, rec);
  return <ul><PendingBubbles pending={out.pending} running name="Claude" onDismissPending={out.dismiss} onRetryPending={out.retry} onEditPending={() => {}} /></ul>;
}
function open(rec?: Rec) {
  box = tinyBox();
  const root = createRoot(box);
  roots.push(root);
  flushSync(() => root.render(<Page rec={rec} />));
  flushSync(() => {});
}
const settle = async () => { await Bun.sleep(40); flushSync(() => {}); };
const shown = () => box.textContent ?? "";
const times = (what: string) => shown().split(what).length - 1;
const point = () => setFocusPick({ ref: "need:question:1", role: NEED_ROLE, label: TITLE, route: "/workspace", from: "alt", chat: "m1" });
const send = async (text: string, images?: { id: string; name: string }[]) => {
  flushSync(() => void out.send(text, images));
  flushSync(() => {});
  await settle();
};

describe("the waiting bubble says what he pointed at", () => {
  test("his words and the line under them, each once; the request carries it once", async () => {
    open(); point();
    await send("Do it");
    expect(times("Do it")).toBe(1);
    expect(times(SHOWN)).toBe(1);
    expect(shown().indexOf("Do it")).toBeLessThan(shown().indexOf(SHOWN));
    expect(shown()).not.toContain("[Owner");
    expect(out.pending[0]!.text).toBe("Do it");
    expect(posted).toEqual([`Do it\n\n[${LINE}]`]);
  });

  test("with a picture: words, line and picture count, each once", async () => {
    open(); point();
    await send("Do it", [{ id: "p1", name: "a.png" }]);
    for (const what of ["Do it", SHOWN, "With 1 image"]) expect(times(what)).toBe(1);
  });

  test("nothing picked: no line", async () => {
    open();
    await send("Do it");
    expect(shown()).toContain("Do it");
    expect(shown()).not.toContain("About:");
    expect(out.pending[0]).not.toHaveProperty("context");
  });

  test("listed from the host's record: the line once, and the pick stays his", async () => {
    point();
    open({ status: "working", waiting: [{ uuid: "u1", text: `Do it\n\n[${LINE}]` }] } as unknown as Rec);
    await settle();
    expect(times(SHOWN)).toBe(1);
    expect(shown()).not.toContain("[Owner");
    expect(out.pending[0]).not.toHaveProperty("context");
  });

  test("refused, then Try again: the same line, sent once more with it once", async () => {
    refuse = 1;
    open(); point();
    await send("Do it");
    expect(shown()).toContain("Not sent: no room");
    expect(times(SHOWN)).toBe(1);
    flushSync(() => out.retry(out.pending[0]!.key));
    await settle();
    expect(shown()).not.toContain("Not sent");
    expect(times(SHOWN)).toBe(1);
    expect(posted).toEqual([`Do it\n\n[${LINE}]`, `Do it\n\n[${LINE}]`]);
  });

  test("Edit on a failed message gives back only his words", async () => {
    refuse = 1;
    open(); point();
    await send("Do it");
    let got: ReturnType<typeof out.take> = null;
    flushSync(() => { got = out.take(out.pending[0]!.key); });
    expect(got!.text).toBe("Do it");
  });
});
