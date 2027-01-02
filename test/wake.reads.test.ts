import { afterEach, beforeEach, expect, spyOn, test } from "bun:test";
import { resetSession } from "../src/web/lib/api.write.ts";
import { resetVoiceBrowser, setBrowserVoice, soundOn } from "../src/web/lib/voice.browser.ts";
import { anyCalled, noteWritten, wasCalled } from "../src/web/lib/voice.called.ts";
import { putReplies, switchReplies } from "../src/web/lib/voice.replies.ts";
import { earMuted, earReads, end, follow, maySwitch, READS_KEY, resetReads, start } from "../src/web/lib/wake.reads.ts";

// What the ear does to the speakers of the chats he looks at (T-2782), against a small host.

const g = globalThis as Record<string, unknown>;
const saved = { localStorage: g.localStorage, fetch: globalThis.fetch };
let store: Map<string, string>;
let on: Set<string>;
let ready: boolean;
let known: boolean;
let puts: string[];
let refuse: (put: string) => boolean;
let dropped: number;
let warn: ReturnType<typeof spyOn>;
const settle = () => Bun.sleep(8);
const drop = () => { dropped++; };
const kept = () => JSON.parse(store.get(READS_KEY) ?? "null") as { chat: string; turned: boolean; muted: boolean; left: string[] } | null;
/** The requests so far; forgotten after this. */
const asked = () => puts.splice(0);

beforeEach(() => {
  store = new Map(); on = new Set(); ready = true; known = true; puts = []; refuse = () => false; dropped = 0;
  resetSession();
  g.localStorage = { getItem: (k: string) => store.get(k) ?? null, setItem: (k: string, v: string) => void store.set(k, v), removeItem: (k: string) => void store.delete(k) };
  globalThis.fetch = (async (url: string, init?: RequestInit) => {
    if (url === "/api/session") return Response.json({ token: "t" }); // test-only token
    if (init?.method === "PUT") {
      const b = JSON.parse(String(init.body)) as { managerId: string; on: boolean; soft?: boolean };
      const put = `${b.managerId} ${b.on ? "on" : "off"}${b.soft ? " soft" : ""}`;
      puts.push(put);
      if (refuse(put)) return Response.json({ error: "busy" }, { status: 500 });
      if (b.on) on.add(b.managerId); else on.delete(b.managerId);
    }
    return Response.json({ state: known ? { web: Object.fromEntries([...on].map((id) => [id, { on: true, at: 1, by: "owner" }])), ready, why: null } : null });
  }) as never;
  warn = spyOn(console, "warn").mockImplementation(() => undefined);
  resetVoiceBrowser();
});
afterEach(async () => {
  await settle();
  resetVoiceBrowser();
  g.localStorage = saved.localStorage; globalThis.fetch = saved.fetch;
  warn.mockRestore();
});

test("case 1: the speaker was off: one request switches it on, and the ear switches it off again", async () => {
  start("A");
  await settle();
  expect([asked(), kept()]).toEqual([["A on"], { chat: "A", turned: true, muted: false, left: [] }]);
  expect([earReads("A"), wasCalled("A"), anyCalled()]).toEqual([true, true, true]);
  end(drop);
  await settle();
  expect([asked(), kept(), dropped, wasCalled("A"), anyCalled()]).toEqual([["A off"], null, 1, false, false]);
});

test("case 2: on already by him: the ear switches nothing, neither on nor off; its answers still sound here", async () => {
  on.add("A");
  start("A");
  await settle();
  expect([kept()!.turned, earReads("A")]).toEqual([false, true]);
  end(drop);
  await settle();
  expect([asked(), dropped, [...on]]).toEqual([[], 0, ["A"]]);
});

test("case 3: he opens another chat: the old one goes off softly, then the new one on", async () => {
  start("A");
  await settle();
  asked();
  follow("B");
  await settle();
  expect([asked(), kept()]).toEqual([["A off soft", "B on"], { chat: "B", turned: true, muted: false, left: ["A"] }]);
  expect([earReads("A"), earReads("B"), earReads("C")]).toEqual([true, true, false]);
});

test("case 3: there and back at once ends with the first chat on, and only that one", async () => {
  start("A");
  await settle();
  follow("B");
  follow("A");
  await settle();
  expect([[...on], kept()]).toEqual([["A"], { chat: "A", turned: true, muted: false, left: [] }]);
  end(drop);
  await settle();
  expect([...on]).toEqual([]);
  // Also when nothing had been switched yet.
  start("A"); follow("B"); follow("A");
  await settle();
  expect([...on]).toEqual(["A"]);
});

test("case 4: a chat that was on by his own press stays on when he moves on", async () => {
  on.add("A");
  start("A");
  await settle();
  follow("B");
  await settle();
  expect([asked(), [...on].sort(), kept()!.left]).toEqual([["B on"], ["A", "B"], []]);
});

test("case 5: the ear goes off while the chat he left may still be read: both end at once", async () => {
  start("A");
  await settle();
  follow("B");
  await settle();
  asked();
  end(drop);
  await settle();
  expect([asked().sort(), dropped]).toEqual([["A off", "B off"], 1]);
});

test("case 6: he switches the speaker off: nothing goes on again, not in another chat and not after a reload", async () => {
  start("A");
  await settle();
  follow("B");
  await settle();
  asked();
  await switchReplies("B", false);
  await settle();
  expect(asked().sort()).toEqual(["A off", "B off"]);
  expect([earMuted(), earReads("A"), earReads("B"), anyCalled()]).toEqual([true, false, false, false]);
  resetReads(); // the page loads again
  follow("C");
  await settle();
  expect([asked(), earMuted()]).toEqual([[], true]);
  end(drop);
  await settle();
  expect(asked()).toEqual([]);
});

test("his press while the ear is still switching on wins", async () => {
  start("A");
  await switchReplies("A", false);
  await settle();
  expect([[...on], earMuted()]).toEqual([[], true]);
  start("A");
  await Bun.sleep(1); // whether the request is out by now or not
  await switchReplies("A", false);
  await settle();
  expect([[...on], earMuted()]).toEqual([[], true]);
});

test("case 7: switched on again, also by Undo after he moved on, it reads and moves along again", async () => {
  start("A");
  await settle();
  await switchReplies("A", false);
  follow("B");
  await switchReplies("A", true);
  expect([earMuted(), earReads("A")]).toEqual([false, true]);
  asked();
  follow("B");
  await settle();
  expect([asked(), [...on]]).toEqual([["A off soft", "B on"], ["B"]]);
});

test("case 8: the ear off and on again reads again after he had switched the speaker off", async () => {
  start("A");
  await settle();
  await switchReplies("A", false);
  end(drop);
  asked();
  start("A");
  await settle();
  expect([asked(), earMuted()]).toEqual([["A on"], false]);
});

test("case 9: on a page without a chat nothing changes", async () => {
  follow(null);
  start("A");
  await settle();
  asked();
  follow(null);
  await settle();
  expect([asked(), kept()!.chat]).toEqual([[], "A"]);
});

test("a speaker he switched himself in a chat the ear left is his: the ear does not switch it off; any other chat's press changes nothing", async () => {
  start("A");
  await settle();
  follow("B");
  await settle();
  await switchReplies("A", true);
  await switchReplies("S", false);
  expect([earMuted(), kept()!.left]).toEqual([false, []]);
  end(drop);
  await settle();
  expect([...on]).toEqual(["A"]);
});

test("case 12: off after a long silence, his next message brings it back", async () => {
  start("A");
  await settle();
  on.clear();
  asked();
  follow("A", maySwitch("Lanjutkan pekerjaannya."));
  await settle();
  expect([asked(), kept()!.turned]).toEqual([["A on"], true]);
});

test("his words that switch the speaker are as good as a press", async () => {
  for (const words of ["Mulai sekarang pakai teks saja", "text only please", "stop", "matikan suara", "jangan dibacakan, jangan bacakan", "voice off"]) expect(maySwitch(words)).toBe(true);
  for (const words of ["baca file ini", "Read the text in this file", "stop the server and start it again", `bacakan ${"x".repeat(400)}`]) expect(maySwitch(words)).toBe(false);
  start("A");
  await settle();
  asked();
  on.clear(); // the host did what he said
  follow("A", true);
  await settle();
  expect([asked(), earMuted()]).toEqual([[], true]);
  on.add("A");
  follow("A", true);
  await settle();
  expect([asked(), earMuted(), earReads("A")]).toEqual([[], false, true]);
});

test("case 13: a host without voice replies, or without a voice, is left alone", async () => {
  known = false;
  start("A");
  await settle();
  known = true;
  ready = false;
  follow("B");
  await settle();
  end(drop);
  await settle();
  expect([asked(), dropped]).toEqual([[], 0]);
});

test("case 15: two tabs: whoever takes the record switches off, the other finds none", async () => {
  start("A");
  await settle();
  asked();
  end(drop);
  end(drop);
  await settle();
  expect(asked()).toEqual(["A off"]);
});

test("a switch-on that fails is told to nobody; the record says so, and the next message tries again", async () => {
  refuse = () => true;
  start("A");
  await settle();
  expect([asked(), kept()!.turned]).toEqual([["A on"], false]);
  expect(warn).toHaveBeenCalled();
  refuse = () => false;
  follow("A");
  await settle();
  expect([asked(), kept()!.turned]).toEqual([["A on"], true]);
});

test("a chat that could not be switched off when he left is tried again at his next move", async () => {
  start("A");
  await settle();
  refuse = (put) => put === "A off soft";
  follow("B");
  await settle();
  refuse = () => false;
  asked();
  follow("C");
  await settle();
  expect([asked(), [...on]]).toEqual([["B off soft", "A off soft", "C on"], ["C"]]);
});

test("the chats he left are kept for eight", async () => {
  for (let i = 0; i < 11; i++) { follow(`m${i}`); await settle(); }
  expect(kept()!.left).toEqual(["m2", "m3", "m4", "m5", "m6", "m7", "m8", "m9"]);
});

test("this browser's voice switched off: the ear goes quiet like the speaker, and a speaker of his own stays as it is", async () => {
  start("A");
  await settle();
  asked();
  setBrowserVoice(false);
  setBrowserVoice(false); // the other tab hears of it as well
  await settle();
  expect([asked(), earMuted(), soundOn()]).toEqual([["A off"], true, false]);
  end(drop);
  on.add("B");
  start("B");
  await settle();
  expect(soundOn()).toBe(true); // the ear wants the answers here, whatever the switch says
  setBrowserVoice(false);
  await settle();
  expect([asked(), earMuted(), soundOn()]).toEqual([[], true, false]);
});

test("a typed message does not end the reading of the ear", async () => {
  start("A");
  await settle();
  noteWritten("A", false);
  expect(wasCalled("A")).toBe(true);
});

test("storage that is blocked or broken: this tab remembers, and nothing breaks", async () => {
  store.set(READS_KEY, "{broken");
  expect([earReads("A"), earMuted()]).toEqual([false, false]);
  const no = () => { throw new Error("blocked"); };
  g.localStorage = { getItem: no, setItem: no, removeItem: no };
  start("A");
  await settle();
  expect([asked(), earReads("A")]).toEqual([["A on"], true]);
  end(drop);
  await settle();
  expect([asked(), earReads("A")]).toEqual([["A off"], false]);
});

test("requests go one after the other, and one without an answer does not hold the next for ever", async () => {
  const real = globalThis.fetch;
  let answer = () => undefined as void;
  globalThis.fetch = (async (url: string, init?: RequestInit) => {
    if (init?.method === "PUT" && String(init.body).includes("slow")) await new Promise<void>((r) => { answer = r; });
    return real(url, init);
  }) as never;
  const slow = putReplies("slow", true), next = putReplies("next", true);
  await settle();
  expect(asked()).toEqual([]);
  answer();
  await Promise.all([slow, next]);
  expect(asked()).toEqual(["slow on", "next on"]);
  const hangs = putReplies("slow", false);
  await putReplies("next", false); // within the limit of a few seconds
  expect(asked()).toEqual(["next off"]);
  answer();
  await hangs;
});
