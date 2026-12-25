// T-1053 (#408): the strip over the message box presses the box's own Send. The real strip, the real box and the real senders are mounted
// against a made-up server: what he wrote gets there exactly once, with its picture, and never by surprise.
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, test } from "bun:test";
import { useState } from "react";
import { flushSync } from "react-dom";
import { createRoot, type Root } from "react-dom/client";
import type { HealthItem } from "../src/server/managers.types.ts";
import { useSessionActions } from "../src/web/components/manager.session.actions.tsx";
import { useDraftText } from "../src/web/components/request.similar.tsx";
import { useStandStill } from "../src/web/components/workspace.active.stand.tsx";
import { ActiveStrips } from "../src/web/components/workspace.active.strips.tsx";
import { WorkspaceComposer } from "../src/web/components/workspace.composer.tsx";
import { resetSession } from "../src/web/lib/api.write.ts";
import { useAttachments } from "../src/web/lib/workspace.attach.ts";
import { EMPTY_META } from "../src/web/lib/workspace.meta.ts";
import { useWorkspaceSend } from "../src/web/lib/workspace.send.ts";
import { saveUnsent, uuidFor, useUnsent } from "../src/web/lib/workspace.unsent.ts";
import { installTinyDom, tinyBox } from "./tiny.dom.helpers.ts";

type Chat = { status: string; exit: { reason: string; at: string } | null };
interface Node { childNodes: Node[]; nodeName: string; textContent: string; getAttribute?: (k: string) => string | null; hasAttribute?: (k: string) => boolean }

const KEY = "cm.draft.chat:m1";
const stored = new Map<string, string>();
const storage = { getItem: (k: string) => stored.get(k) ?? null, setItem: (k: string, v: string) => void stored.set(k, v), removeItem: (k: string) => void stored.delete(k), key: (i: number) => [...stored.keys()][i] ?? null, get length() { return stored.size; } };
const realFetch = globalThis.fetch;
const hadStorage = Object.getOwnPropertyDescriptor(globalThis, "localStorage");
const hadXhr = Object.getOwnPropertyDescriptor(globalThis, "XMLHttpRequest");

/** The made-up server: what it was asked, in order. */
let asked: { path: string; body: Record<string, unknown> }[] = [];
let recoverFails: string | null = null;
/** Lets the page see the chat as it is now. */
let show: (m: Chat) => void = () => undefined;
let attach: ReturnType<typeof useAttachments>;
let stops = 0;
const roots: Root[] = [];
let restore = () => {};

beforeAll(() => { restore = installTinyDom(); });
beforeEach(() => {
  asked = []; recoverFails = null; stops = 0;
  stored.clear();
  resetSession();
  Object.defineProperty(globalThis, "localStorage", { value: storage, configurable: true });
  Object.defineProperty(globalThis, "XMLHttpRequest", { value: class { upload = {}; open() {} setRequestHeader() {} send() {} }, configurable: true }); // an upload that never ends
  globalThis.fetch = (async (url: string, init?: RequestInit) => {
    const path = String(url).split("/").at(-1)!;
    if (path === "session") return Response.json({ token: "t" });
    if (path === "config") return Response.json({ settings: [] });
    if (path !== "messages" && path !== "recover") return Response.json({ error: "not here" }, { status: 404 });
    asked.push({ path, body: JSON.parse(String(init?.body)) as Record<string, unknown> });
    if (path === "recover" && recoverFails) return Response.json({ error: recoverFails }, { status: 409 });
    return Response.json(path === "recover" ? { id: "m1" } : { accepted: true });
  }) as unknown as typeof fetch;
});
const leave = () => flushSync(() => { for (const r of roots.splice(0)) r.unmount(); });
afterEach(leave);
afterAll(async () => {
  await Bun.sleep(20); // React's own scheduler still looks at `window` once after the last unmount
  restore();
  globalThis.fetch = realFetch;
  for (const [k, d] of [["localStorage", hadStorage], ["XMLHttpRequest", hadXhr]] as const) { if (d) Object.defineProperty(globalThis, k, d); else delete (globalThis as Record<string, unknown>)[k]; }
});

function Page({ first, health, working }: { first: Chat; health: HealthItem[]; working: boolean }) {
  const [m, setM] = useState(first);
  show = (next) => flushSync(() => setM(next));
  const act = useSessionActions("m1");
  attach = useAttachments("root");
  const draft = useDraftText();
  const out = useWorkspaceSend("m1");
  const [unsent, setUnsent] = useUnsent("m1");
  const facts = { startup: null, budgetStop: false, sending: out.pending.some((p) => !p.error) };
  const still = useStandStill(m as never, { s: { health: m.exit ? health : [] }, act, attach, draft, unsent, setUnsent, host: "up", settled: true } as never, facts as never);
  return (
    <div>
      <ActiveStrips {...still} chat="m1" readOnly={false} act={act} modeNote={null} wentOn={null} usage={null} modeError={null} onDismissModeError={() => {}} />
      <WorkspaceComposer allowQuestion onDraft={draft.type} draftKey="chat:m1" outside={still.box} working={working} onStop={() => { stops++; }} onNewChat={() => {}} meta={EMPTY_META} attach={attach} placeholder="Reply"
        onSend={(t, images, question, dictated, landed) => out.send(t, images, false, question, dictated, landed, uuidFor(unsent, t))} blockedReason={m.status === "exited" ? "This chat is stopped." : undefined} />
    </div>
  );
}

const all = (n: Node): Node[] => [n, ...n.childNodes.flatMap(all)];
const propsOf = (n: Node) => Object.entries(n).find(([k]) => k.startsWith("__reactProps$"))?.[1] as Record<string, (e: object) => void>;

/** Opens the chat with `words` (and a picture) kept in the box. */
function open(first: Chat, o: { words?: string; picture?: boolean; health?: HealthItem[]; working?: boolean } = {}) {
  if (o.words || o.picture) stored.set(KEY, JSON.stringify({ text: o.words ?? "", images: o.picture ? [{ id: "p1", name: "a.png" }] : [], at: Date.now() }));
  const box = tinyBox();
  const root = createRoot(box);
  roots.push(root);
  flushSync(() => root.render(<Page first={first} health={o.health ?? []} working={o.working ?? false} />));
  flushSync(() => {});
  const nodes = () => all(box as unknown as Node);
  const button = () => nodes().find((n) => n.hasAttribute?.("data-stand-still"));
  return {
    text: () => box.textContent ?? "",
    strip: () => { const b = button(); return b ? [b.textContent, b.hasAttribute!("disabled") ? "off" : "on"] : null; },
    /** `times` presses before the page is drawn again. */
    press: (times = 1) => { const b = button()!; if (b.hasAttribute!("disabled")) throw new Error("the button is off"); flushSync(() => { for (let i = 0; i < times; i++) propsOf(b).onClick!({}); }); },
    type: (value: string) => { flushSync(() => propsOf(nodes().find((n) => n.nodeName === "TEXTAREA")!).onChange!({ target: { value } })); flushSync(() => {}); },
    words: () => (propsOf(nodes().find((n) => n.nodeName === "TEXTAREA")!) as unknown as { value: string }).value,
    settle: async () => { await Bun.sleep(40); flushSync(() => {}); },
  };
}
const exit = (reason: string) => ({ reason, at: "2026-12-23T10:00:00.000Z" });
const RUNS: Chat = { status: "waiting", exit: null };
const STOPPED: Chat = { status: "exited", exit: exit("owner") };
const RESTARTED: Chat = { status: "suspended", exit: exit("host-restart") };
const UNSAFE: Chat = { status: "exited", exit: exit("crash-unsafe") };
const CHECK = "It crashed while a git step was open; check the result before it retries.";
const warn = (code: string, message: string): HealthItem => ({ code, severity: "warn", message, primaryAction: { label: "Go on", verb: "recover", args: {} } });
const paths = () => asked.map((a) => a.path);
const messages = () => asked.filter((a) => a.path === "messages").map((a) => a.body);

describe("the strip's Send is the box's own", () => {
  test("cut off by a restart: his words and their picture arrive once, also after two quick presses", async () => {
    const p = open(RESTARTED, { words: "go on with the footer", picture: true, health: [warn("host-restart", "cut")] });
    expect(p.strip()).toEqual(["Send", "on"]);
    p.press(2);
    await p.settle();
    expect(paths()).toEqual(["messages"]);
    expect(messages()[0]).toMatchObject({ text: "go on with the footer", attachments: ["p1"] });
    expect(p.words()).toBe("");
    expect(attach.items).toEqual([]);
  });

  test("a picture alone goes too, and Stop is never pressed while a turn runs", async () => {
    const p = open(RESTARTED, { picture: true, health: [warn("host-restart", "cut")], working: true });
    p.press();
    await p.settle();
    expect(messages()).toMatchObject([{ attachments: ["p1"] }]);
    expect(stops).toBe(0);
  });

  test("while a file is going up the button is off and says why; so it is when the message is too long", async () => {
    const p = open(RESTARTED, { words: "with a file", health: [warn("host-restart", "cut")] });
    flushSync(() => void attach.add([new File(["x"], "a.txt", { type: "text/plain" })]));
    flushSync(() => {});
    expect(p.strip()).toEqual(["Send", "off"]);
    expect(p.text()).toContain("A file is still uploading.");
    flushSync(() => attach.clear());
    flushSync(() => {});
    expect(p.strip()).toEqual(["Send", "on"]);
    p.type("x".repeat(200_000));
    expect(p.strip()).toEqual(["Send", "off"]);
    expect(p.text()).toContain("too long.");
    expect(asked).toEqual([]);
  });
});

describe("a message he sent while Claude was off", () => {
  const ID = "00000000-0000-4000-8000-000000000001";
  test("one press sends it under its first id, and nothing is left to send", async () => {
    saveUnsent("m1", { uuid: ID, text: "build it" }, storage);
    const p = open(RUNS, { words: "build it" });
    expect(p.text()).toContain("Not sent yet. Send it now?");
    p.press();
    await p.settle();
    expect(messages()).toMatchObject([{ text: "build it", uuid: ID }]);
    expect(stored.has("cm.unsent.m1")).toBe(false);
    expect(p.strip()).toBeNull();
  });

  test("words he only writes, and a box he emptied, have no strip", () => {
    expect(open(RUNS, { words: "build it" }).strip()).toBeNull();
    saveUnsent("m1", { uuid: ID, text: "build it" }, storage);
    const p = open(RUNS, { words: "build it" });
    p.type("");
    expect(p.strip()).toBeNull();
    expect(stored.has("cm.unsent.m1")).toBe(false);
  });
});

describe("a stopped chat", () => {
  test("two quick presses resume it once; the words and the picture go once it runs", async () => {
    const p = open(STOPPED, { words: "one more thing", picture: true });
    p.press(2);
    expect(p.strip()).toEqual(["Send", "off"]);
    await p.settle();
    expect(paths()).toEqual(["recover"]);
    expect(p.words()).toBe("one more thing");
    expect(p.strip()).toEqual(["Send", "off"]); // still coming up
    show(RUNS);
    await p.settle();
    show({ ...RUNS, status: "working" });
    await p.settle();
    expect(paths()).toEqual(["recover", "messages"]);
    expect(messages()[0]).toMatchObject({ text: "one more thing", attachments: ["p1"] });
  });

  test("a resume that fails leaves the words in the box and says why; a later resume does not send them by itself", async () => {
    recoverFails = "every manager is busy";
    const p = open(STOPPED, { words: "one more thing" });
    p.press();
    await p.settle();
    expect(p.text()).toContain("every manager is busy");
    expect(p.words()).toBe("one more thing");
    expect(p.strip()).toEqual(["Send", "on"]);
    show(RUNS);
    await p.settle();
    expect(messages()).toEqual([]);
    expect(p.words()).toBe("one more thing");
  });

  test("it comes up and stops again at once: the same", async () => {
    const p = open(STOPPED, { words: "one more thing" });
    p.press();
    await p.settle();
    show({ status: "exited", exit: { reason: "crash", at: "2026-12-23T10:05:00.000Z" } });
    await p.settle();
    expect(p.strip()).toEqual(["Send", "on"]);
    show(RUNS);
    await p.settle();
    expect(messages()).toEqual([]);
    expect(p.words()).toBe("one more thing");
  });

  test("he leaves before it runs: nothing is sent, and the words are there when he comes back", async () => {
    const p = open(STOPPED, { words: "one more thing", picture: true });
    p.press();
    leave();
    await Bun.sleep(40);
    const again = open(RUNS);
    await again.settle();
    expect(messages()).toEqual([]);
    expect(again.words()).toBe("one more thing");
    expect(attach.items.map((a) => a.id)).toEqual(["p1"]);
  });

  test("he writes on while it comes up: half a sentence is not sent, one press sends all of it", async () => {
    const p = open(STOPPED, { words: "one more" });
    p.press();
    p.type("one more thing");
    await p.settle();
    show(RUNS);
    await p.settle();
    expect(messages()).toEqual([]);
    expect(p.text()).toContain("Not sent yet. Send it now?");
    p.press();
    await p.settle();
    expect(messages()).toMatchObject([{ text: "one more thing" }]);
  });
});

test("cut off with a git step open: the warning stays beside his words, and one press resumes, then sends them once", async () => {
  const p = open(UNSAFE, { words: "then deploy", health: [warn("crash-unsafe", CHECK), { ...warn("message-unsent", "kept"), facts: { said: "earlier", more: 0 } }] });
  expect(p.text()).toContain("check the result before it retries");
  expect(p.strip()).toEqual(["Send", "on"]);
  p.press();
  await p.settle();
  expect(p.text()).toContain("check the result before it retries");
  show(RUNS);
  await p.settle();
  expect(paths()).toEqual(["recover", "messages"]);
  expect(messages()).toMatchObject([{ text: "then deploy" }]);
});
