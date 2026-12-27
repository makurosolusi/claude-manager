import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, spyOn, test } from "bun:test";
import { createElement } from "react";
import { flushSync } from "react-dom";
import { createRoot, type Root } from "react-dom/client";
import { Keep } from "../src/web/components/keep.tsx";
import { WorkspaceComposer } from "../src/web/components/workspace.composer.tsx";
import { setCurrentLang } from "../src/lang/lang.ts";
import { resetStore } from "../src/web/lib/api.store.ts";
import { chatDraftKey, loadDraft, saveDraft } from "../src/web/lib/chat.draft.ts";
import { useAttachments } from "../src/web/lib/workspace.attach.ts";
import type { Done } from "../src/web/lib/workspace.commands.ts";
import { EMPTY_META } from "../src/web/lib/workspace.meta.ts";
import { installTinyDom, tinyBox } from "./tiny.dom.helpers.ts";

// T-2054 (S4): `/plan <words>` and Send, then he leaves the chat before the host answered. Pressing Send was his order: the words go
// to the chat they were typed in, once, and never on his return.

type Node = { nodeName: string; childNodes: Node[]; textContent: string; getAttribute?: (k: string) => string | null } & Record<string, unknown>;
const LINE = "/plan fix login";
const old = { fetch: globalThis.fetch, observer: globalThis.MutationObserver, storage: Object.getOwnPropertyDescriptor(globalThis, "localStorage") };
const saved = new Map<string, string>();
let restore = (): void => undefined;
let box: HTMLElement;
let root: Root;
let warn: ReturnType<typeof spyOn>;
/** `chat: words +pictures` for every message that went out. */
let sent: string[] = [];
/** Whether the host takes the message; a test may hold the answer back. */
let accepts: () => Promise<boolean>;
/** The mode changes asked for, by chat, each answered by the test. */
let plans: { chat: string; answer: (r: Done) => Promise<void> }[] = [];

beforeAll(() => {
  restore = installTinyDom();
  Object.assign(window.location, { hostname: "localhost" });
  globalThis.MutationObserver = window.ResizeObserver as unknown as typeof MutationObserver;
  globalThis.fetch = (async (input: string) => (String(input).startsWith("/api/session") ? Response.json({ token: "t", write: true }) : Response.json({ error: "not here" }, { status: 404 }))) as unknown as typeof fetch;
  Object.defineProperty(globalThis, "localStorage", { configurable: true, value: { getItem: (k: string) => saved.get(k) ?? null, setItem: (k: string, v: string) => void saved.set(k, v), removeItem: (k: string) => void saved.delete(k), key: () => null, length: 0 } });
});
afterAll(async () => {
  await Bun.sleep(20);
  Object.assign(globalThis, { fetch: old.fetch, MutationObserver: old.observer });
  if (old.storage) Object.defineProperty(globalThis, "localStorage", old.storage);
  else Reflect.deleteProperty(globalThis, "localStorage");
  restore();
});
beforeEach(() => {
  setCurrentLang("en");
  saved.clear();
  sent = []; plans = [];
  accepts = async () => true;
  warn = spyOn(console, "warn").mockImplementation(() => {});
  box = tinyBox();
  root = createRoot(box);
});
afterEach(async () => { flushSync(() => root.unmount()); resetStore(); warn.mockRestore(); await Bun.sleep(1); });

const settle = async () => { for (let i = 0; i < 6; i++) await Bun.sleep(1); flushSync(() => {}); };
function Chat({ id }: { id: string }) {
  const attach = useAttachments("/p");
  return createElement(WorkspaceComposer, {
    managerId: id, draftKey: chatDraftKey(id), attach, working: false, onStop: () => {}, onNewChat: () => {}, meta: EMPTY_META, placeholder: "Reply",
    onSend: (text: string, images: unknown[]) => { sent.push(`${id}: ${text} +${images.length}`); return accepts(); },
    commands: { plan: () => new Promise<Done>((done) => plans.push({ chat: id, answer: async (r) => { done(r); await settle(); } })) },
  } as never);
}
/** Opens a chat: the one he leaves is held hidden (`kept`) or taken off the page. */
const open = async (id: string, kept: boolean) => {
  flushSync(() => root.render(<Keep id={id} max={kept ? 2 : 1}><Chat key={id} id={id} /></Keep>));
  await settle();
};
const all = (match: (n: Node) => boolean, n: Node = box as unknown as Node): Node[] => [...(match(n) ? [n] : []), ...n.childNodes.flatMap((c) => all(match, c))];
// The shown page stands first.
const page = () => all((n) => n.getAttribute?.("data-kept-hidden") == null, (box as unknown as Node).childNodes[0]!);
const area = () => {
  const el = page().find((n) => n.nodeName === "TEXTAREA")!;
  return Object.entries(el).find(([k]) => k.startsWith("__reactProps$"))![1] as { value: string; onChange: (e: object) => void; onKeyDown: (e: object) => void };
};
const type = async (value: string) => { flushSync(() => area().onChange({ target: { value } })); await settle(); };
const press = async () => { flushSync(() => area().onKeyDown({ key: "Enter", nativeEvent: {}, preventDefault() {} })); await settle(); };
const said = (role: string) => page().filter((n) => n.getAttribute?.("role") === role).map((n) => n.textContent).join("");
const draftOf = (id: string) => loadDraft(chatDraftKey(id))?.text;
const ok: Done = { ok: true };

for (const kept of [true, false]) describe(kept ? "the chat he left is held hidden" : "the chat he left is gone from the page", () => {
  const leave = async (line = LINE) => {
    await open("a", kept);
    await type(line);
    await press();
    await open("b", kept);
    await type("other words");
  };

  test("the words go to their own chat, once, after the mode is set; its draft is empty", async () => {
    await leave();
    expect(sent).toEqual([]);
    await plans[0]!.answer(ok);
    expect(sent).toEqual(["a: fix login +0"]);
    expect([area().value, said("alert"), draftOf("a")]).toEqual(["other words", "", undefined]);
    await open("a", kept);
    await Bun.sleep(320); // longer than a draft waits to be saved
    expect([area().value, said("status"), draftOf("a")]).toEqual(["", "Mode: Plan only", undefined]);
    await press();
    expect([sent, plans.length]).toEqual([["a: fix login +0"], 1]);
    await open("b", kept);
    expect(area().value).toBe("other words");
  });

  test("the staged picture goes with the words", async () => {
    saveDraft(chatDraftKey("a"), "", [{ id: "11111111-1111-1111-1111-111111111111", name: "a.png" }]);
    await leave();
    await plans[0]!.answer(ok);
    expect([sent, loadDraft(chatDraftKey("a"))]).toEqual([["a: fix login +1"], undefined]);
  });

  test("the mode change fails: nothing is sent, the words stay, and he reads why when he is back", async () => {
    await leave();
    await plans[0]!.answer({ ok: false, why: "Mode was not changed: host down." });
    expect([sent, area().value, said("alert"), draftOf("a")]).toEqual([[], "other words", "", LINE]);
    await open("a", kept);
    expect([sent, area().value, said("alert")]).toEqual([[], LINE, "Mode was not changed: host down."]);
    await type("/plan fix logins");
    expect(said("alert")).toBe("");
    await open("b", kept);
    await open("a", kept);
    expect(said("alert")).toBe("");
  });

  test("back before the answer: still waiting, a second Enter does nothing, the words go once and the box empties", async () => {
    await leave();
    await open("a", kept);
    expect([area().value, said("status")]).toEqual([LINE, "One moment…"]);
    await press();
    expect(plans).toHaveLength(1);
    await plans[0]!.answer(ok);
    expect([sent, area().value, said("status")]).toEqual([["a: fix login +0"], "", "Mode: Plan only"]);
    await Bun.sleep(320);
    expect(draftOf("a")).toBeUndefined();
  });

  test("the message itself is refused: the words are kept, and he is told", async () => {
    accepts = async () => false;
    await leave();
    await plans[0]!.answer(ok);
    expect([sent, draftOf("a")]).toEqual([["a: fix login +0"], LINE]);
    await open("a", kept);
    expect(said("alert")).toBe("Mode: Plan only. Your message was not sent.");
    expect(sent).toHaveLength(1);
  });

  test("words that are a command themselves are not run or sent behind his back", async () => {
    await leave("/plan /clear");
    await plans[0]!.answer(ok);
    expect([sent, draftOf("a")]).toEqual([[], "/plan /clear"]);
  });
});

test("back in a new box before the answer: what he changed there stays and nothing goes, as on screen", async () => {
  await open("a", false);
  await type(LINE);
  await press();
  await open("b", false);
  await open("a", false);
  await type("something else");
  await Bun.sleep(320);
  await plans[0]!.answer(ok);
  expect([sent, area().value, draftOf("a")]).toEqual([[], "something else", "something else"]);
});

test("an answer that comes while he is in the box: a message he sends meanwhile does not wait", async () => {
  await open("a", false);
  await type(LINE);
  await press();
  await type("just this");
  await press();
  expect(sent).toEqual(["a: just this +0"]);
  await plans[0]!.answer(ok);
  expect([sent, area().value]).toEqual([["a: just this +0"], ""]);
});
