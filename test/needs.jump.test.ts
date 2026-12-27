// Jumping to what waits on him: the card on the page, else the message the server names, never whatever row is last.
import { afterAll, beforeAll, beforeEach, expect, test } from "bun:test";
import { parseLocate, revealTarget, type LocateTarget } from "../src/web/lib/chat.locate.ts";
import { parseHash } from "../src/web/lib/hash.route.ts";
import { jumpToNeed } from "../src/web/lib/needs.jump.ts";

const NAMES = ["document", "location", "history", "matchMedia", "requestAnimationFrame", "fetch", "addEventListener", "dispatchEvent"] as const;
const before = NAMES.map((name) => Object.getOwnPropertyDescriptor(globalThis, name));
const set = (name: string, value: unknown) => Object.defineProperty(globalThis, name, { value, configurable: true, writable: true });

const scrolled: string[] = [];
const row = (name: string, mid: string | null) => ({
  id: `msg-${name}`,
  textContent: name,
  getAttribute: (a: string) => (a === "data-mid" ? mid : null),
  querySelectorAll: () => [],
  scrollIntoView: () => void scrolled.push(name),
  hasAttribute: () => true,
  focus: () => {},
  classList: { add: () => {}, remove: () => {} },
});
const reply = row("reply", "msg_reply");
const status = row("Waiting for 2 helpers", null);
let card: ReturnType<typeof row> | null = null;

const page = { hash: "" };
const asked: string[] = [];
const shown: LocateTarget[] = [];
/** What the server answers next, per call. */
let answers: (() => Promise<Response>)[] = [];
const answer = (body: unknown) => () => Promise.resolve(Response.json(body));

beforeAll(() => {
  set("document", { getElementById: () => card, querySelectorAll: () => [reply, status], activeElement: null });
  set("location", page);
  set("history", { state: null, replaceState: (_s: unknown, _t: string, url: string) => void (page.hash = url.slice(url.indexOf("#"))) });
  set("matchMedia", () => ({ matches: true }));
  set("requestAnimationFrame", (fn: () => void) => void setTimeout(fn, 0));
  set("fetch", (url: string) => {
    asked.push(url);
    return answers.shift()!();
  });
  // The chat's own listener (useChatLocate): it takes the address and shows the target.
  set("dispatchEvent", () => {
    const t = parseLocate(parseHash(page.hash).params.get("locate"));
    if (t) {
      shown.push(t);
      if (t.kind === "msg") void revealTarget(t);
    }
    return true;
  });
});

beforeEach(() => {
  page.hash = "#/workspace?chat=m1";
  card = null;
  answers = [];
  scrolled.length = asked.length = shown.length = 0;
});

afterAll(() => {
  NAMES.forEach((name, i) => {
    const own = before[i];
    if (own) Object.defineProperty(globalThis, name, own);
    else Reflect.deleteProperty(globalThis, name);
  });
});

const item = { keys: ["question:7"], title: "Which colour should the button be?", managerId: "m1", taskId: 5, at: 1000, kind: "question" as const };

test("a question worded differently lands on the reply, not on the helper status row at the end", async () => {
  answers = [answer({ id: "msg_reply", words: "", task: 5 })];
  jumpToNeed(item);
  await Bun.sleep(100);
  expect(scrolled).toContain("reply");
  expect(scrolled).not.toContain("Waiting for 2 helpers");
  const url = new URL(asked[0]!, "http://localhost");
  expect(url.pathname).toBe("/api/managers/m1/place");
  expect(Object.fromEntries(url.searchParams)).toEqual({ at: "1000", words: item.title, task: "5" });
  expect(shown).toEqual([{ kind: "msg", id: "msg_reply", words: "", task: 5 }]);
});

test("a finished request asks for the last message about it", async () => {
  answers = [answer(null)];
  jumpToNeed({ ...item, kind: "finished" });
  await Bun.sleep(50);
  expect(new URL(asked[0]!, "http://localhost").searchParams.get("done")).toBe("1");
});

test("nothing found, or a failed call, says so in the chat and scrolls nowhere", async () => {
  answers = [answer(null), () => Promise.reject(new Error("offline"))];
  jumpToNeed(item);
  await Bun.sleep(50);
  jumpToNeed(item);
  await Bun.sleep(50);
  expect(shown).toEqual([{ kind: "none", why: "missing" }, { kind: "none", why: "failed" }]);
  expect(scrolled).toEqual([]);
});

test("the card on the page is where it is answered: no call", () => {
  card = row("card", null);
  jumpToNeed({ ...item, keys: ["approval:a1"] });
  expect(scrolled).toEqual(["card"]);
  expect(asked).toEqual([]);
});

test("another chat opens first, then the same jump", async () => {
  page.hash = "#/workspace?chat=m2";
  answers = [answer({ id: "msg_reply", words: "" })];
  jumpToNeed(item);
  expect(asked).toEqual([]);
  page.hash = "#/workspace?chat=m1";
  await Bun.sleep(300);
  expect(scrolled).toContain("reply");
});

test("of two clicks the newest wins, also when the older answer comes later", async () => {
  answers = [() => Bun.sleep(80).then(() => Response.json({ id: "msg_old", words: "" })), answer({ id: "msg_reply", words: "" })];
  jumpToNeed(item);
  jumpToNeed({ ...item, keys: ["question:8"] });
  await Bun.sleep(150);
  expect(shown).toEqual([{ kind: "msg", id: "msg_reply", words: "" }]);
});
