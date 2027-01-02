import { afterEach, beforeEach, expect, spyOn, test } from "bun:test";
import { resetSession } from "../src/web/lib/api.write.ts";
import { resetVoiceBrowser, setBrowserVoice, soundOn } from "../src/web/lib/voice.browser.ts";
import { anyCalled, noteWritten, wasCalled } from "../src/web/lib/voice.called.ts";
import { putReplies, switchReplies } from "../src/web/lib/voice.replies.ts";
import { setConversationOn } from "../src/web/lib/conversation.lock.ts";
import { OWED_KEY } from "../src/web/lib/wake.owed.ts";
import { earMuted, earReads, end, follow, heed, maySwitch, payOwed, READS_KEY, resetReads, start } from "../src/web/lib/wake.reads.ts";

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
  follow("A");
  await settle();
  expect([asked(), kept()!.turned]).toEqual([["A on"], true]);
});

test("his words that switch the speaker are as good as a press", async () => {
  for (const words of ["Mulai sekarang pakai teks saja", "text only please", "stop", "matikan suara", "jangan dibacakan, jangan bacakan", "voice off"]) expect(maySwitch(words)).toBe(true);
  for (const words of ["Lanjutkan pekerjaannya.", "baca file ini", "Read the text in this file", "stop the server and start it again", `bacakan ${"x".repeat(400)}`]) expect(maySwitch(words)).toBe(false);
  start("A");
  await settle();
  asked();
  on.clear(); // the host did what he said
  void heed("A");
  follow("A");
  await settle();
  expect([asked(), earMuted()]).toEqual([["A off"], true]);
  on.add("A");
  void heed("A");
  follow("A");
  await settle();
  expect([asked(), earMuted(), earReads("A")]).toEqual([[], false, true]);
});

test("T-2789 case 3: he opens another chat before the state was read: both are off, and the ear stays quiet", async () => {
  start("A");
  await settle();
  asked();
  on.clear();
  void heed("A");
  follow("B");
  await settle();
  expect([[...on], earMuted(), kept()!.chat]).toEqual([[], true, "B"]);
  follow("C");
  await settle();
  expect([...on]).toEqual([]);
});

test("T-2789 case 5: words the host did not take change nothing, and a soft switch-off of the ear is not his doing", async () => {
  start("A");
  await settle();
  asked();
  await heed("A");
  expect([asked(), earMuted()]).toEqual([[], false]);
  void heed("A"); follow("B"); // the switch-off of A comes after the look
  await settle();
  expect([earMuted(), [...on]]).toEqual([false, ["B"]]);
  void heed("A"); // A is off because the ear left it
  await settle();
  follow("A"); void heed("A"); // and not on again yet
  await settle();
  void heed("S"); // no chat of the ear
  await settle();
  expect([earMuted(), [...on]]).toEqual([false, ["A"]]);
});

test("another tab opens another chat before his words are looked up: that the speaker went off softly does not mute the ear", async () => {
  start("A");
  await settle();
  const words = heed("A");
  store.set(READS_KEY, JSON.stringify({ chat: "B", turned: true, muted: false, left: ["A"] }));
  on.clear();
  await words;
  expect([earMuted(), kept()!.chat]).toEqual([false, "B"]);
});

test("his press, or the ear switched off and on, after his words is the newer word", async () => {
  start("A");
  await settle();
  on.clear();
  const words = heed("A");
  await Promise.all([switchReplies("A", true), words]);
  expect([earMuted(), [...on]]).toEqual([false, ["A"]]);
  on.clear();
  const more = heed("A");
  end(drop);
  start("A");
  await more;
  await settle();
  expect([earMuted(), [...on]]).toEqual([false, ["A"]]);
});

// Switch-offs that fail (T-2789). The waits are run by hand.
const owes = () => JSON.parse(store.get(OWED_KEY) ?? "[]") as { id: string; soft: boolean }[];
function waits(): { ms: number[]; next: () => Promise<void> } {
  let fn: (() => void) | null = null;
  const ms: number[] = [];
  resetReads((f, after) => { fn = f; ms.push(after); return () => { if (fn === f) fn = null; }; });
  return { ms, next: async () => { const go = fn; fn = null; go?.(); await settle(); } };
}
/** The ear lit A and is switched off while the host refuses it. */
async function owing() {
  const w = waits();
  start("A");
  await settle();
  refuse = (put) => put.includes("off");
  end(drop);
  await settle();
  expect([asked(), owes(), [...on]]).toEqual([["A on", "A off"], [{ id: "A", soft: false }], ["A"]]);
  return w;
}

test("T-2789 case 6: the switch-off fails twice, then works: off after the third try, and nothing is owed", async () => {
  const w = await owing();
  await w.next();
  expect([asked(), owes().length]).toEqual([["A off"], 1]);
  refuse = () => false;
  await w.next();
  expect([asked(), owes(), [...on], w.ms]).toEqual([["A off"], [], [], [2000, 4000]]);
  await w.next();
  expect(asked()).toEqual([]);
});

test("it gives up after 32 s; the next move of the ear tries once more", async () => {
  const w = await owing();
  for (let i = 0; i < 7; i++) await w.next();
  expect([w.ms, asked().length, owes().length]).toEqual([[2000, 4000, 8000, 16_000, 32_000], 5, 1]);
  refuse = () => false;
  start("B");
  await settle();
  expect([[...on], owes()]).toEqual([["B"], []]);
});

test("T-2789 case 7: the page loads again: it is tried at the start", async () => {
  await owing();
  refuse = () => false;
  resetReads();
  payOwed();
  await settle();
  expect([asked(), owes(), [...on]]).toEqual([["A off"], [], []]);
});

test("T-2789 case 8: he pressed that speaker himself, here or in another tab: no later switch-off", async () => {
  const w = await owing();
  await switchReplies("A", true);
  expect(owes()).toEqual([]);
  refuse = () => false;
  asked();
  await w.next();
  expect([asked(), [...on]]).toEqual([[], ["A"]]);
  on.clear();
  const again = await owing();
  store.delete(OWED_KEY); // what the other tab does at his press
  refuse = () => false;
  await again.next();
  expect([asked(), [...on]]).toEqual([[], ["A"]]);
});

test("his press while the failing switch-off is still on its way: nothing is owed", async () => {
  start("A");
  await settle();
  refuse = (put) => put.includes("off");
  end(drop);
  await switchReplies("A", true);
  await settle();
  expect([owes(), [...on]]).toEqual([[], ["A"]]);
});

test("T-2789 case 9: the ear on again in the same chat: no later switch-off, and the speaker is still the ear's", async () => {
  for (const early of [false, true]) {
    const w = waits();
    start("A");
    await settle();
    refuse = (put) => put.includes("off");
    end(drop);
    if (!early) await settle(); // early: the switch-off has not failed yet
    start("A");
    await settle();
    expect([owes(), kept()!.turned]).toEqual([[], true]);
    refuse = () => false;
    asked();
    await w.next();
    expect([asked(), [...on]]).toEqual([[], ["A"]]);
    end(drop);
    await settle();
    expect([asked(), [...on]]).toEqual([["A off"], []]);
  }
});

test("a hard switch-off takes the place of a soft one; eight are kept; a Conversation is not disturbed", async () => {
  const w = waits();
  start("A");
  await settle();
  refuse = (put) => put.includes("off");
  follow("B");
  await settle();
  expect(owes()).toEqual([{ id: "A", soft: true }]);
  end(drop);
  await settle();
  expect(owes().sort((a, b) => a.id.localeCompare(b.id))).toEqual([{ id: "A", soft: false }, { id: "B", soft: false }]);
  asked();
  setConversationOn(true);
  await w.next();
  setConversationOn(false);
  expect(asked()).toEqual([]);
  for (let i = 0; i < 10; i++) { start(`m${i}`); await settle(); end(drop); await settle(); }
  expect(owes()).toHaveLength(8);
  expect(owes().some((e) => e.id === "m9")).toBe(true);
});

test("owed with storage blocked: this tab remembers", async () => {
  const no = () => { throw new Error("blocked"); };
  g.localStorage = { getItem: no, setItem: no, removeItem: no };
  const w = waits();
  start("A");
  await settle();
  refuse = (put) => put === "A off";
  end(drop);
  await settle();
  refuse = () => false;
  await w.next();
  expect([...on]).toEqual([]);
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
