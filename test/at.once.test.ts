import { expect, test } from "bun:test";
import type { UiEvent } from "../src/host/chat.events.ts";
import type { Lang } from "../src/lang/lang.ts";
import { createAtOnce, type AtOnceDeps, type SentMessage } from "../src/server/at.once.ts";
import type { AtOnceItem, Board } from "../src/voice/at.once.types.ts";

// The controller of "answer at once" on a fake clock. The numbers are the cases of the build plan, W2a.

const T0 = new Date(2027, 0, 2, 13, 5, 0).getTime();
const NEUTRAL = "Sebentar, saya baca dulu pesan Anda.";
const TEXT = "kenapa halaman login lambat";

const started = (uuid: string): UiEvent => ({ type: "lifecycle", commandUuid: uuid, state: "started" });
const user = (uuid: string): UiEvent => ({ type: "user", uuid, text: "…" });
const delta = (text: string, kind: "text" | "thinking" = "text"): UiEvent => ({ type: "delta", msgId: "a1", kind, text });
const message = (text: string): UiEvent => ({ type: "message", msgId: "a1", text, toolUses: [] });
const step = (description: string): UiEvent => ({ type: "message", msgId: "a1", text: "", toolUses: [{ id: description, name: "Bash", input: { description } }] });
const turnEnd = (userMessageUuid: string | null = null): UiEvent =>
  ({ type: "turn_end", subtype: "success", isError: false, costUsd: 0, durationMs: 1, terminalReason: null, userMessageUuid });
const helper: UiEvent = { type: "worker", parentToolUseId: "tool1", agentId: "h1", kind: "assistant", toolUses: [{ id: "x", name: "Bash", input: { description: "Helper step" } }] };

const BOARD: Board = {
  lines: [{ id: 7, label: "rilis berikutnya", state: { is: "todo" } }, { id: 9, label: "kompres gambar", state: { is: "done", at: T0 - 27 * 60_000 } }],
  open: 2, his: 0, own: [{ id: 11, label: "Tabel harga", state: { is: "begun" } }, { id: 12, label: "Ongkir luar kota", state: { is: "todo" } }],
};
const OPEN_SAID = "Belum semua, masih ada 2: Tabel harga sudah dimulai, Ongkir luar kota belum dimulai.";

type Later<T> = { in: number; give: T } | { in: number; fail: string };

function rig(over: Partial<AtOnceDeps> = {}) {
  let now = T0;
  const timers = new Set<{ at: number; fn: () => void }>();
  const after: AtOnceDeps["after"] = (ms, fn) => {
    const timer = { at: now + ms, fn };
    timers.add(timer);
    return () => void timers.delete(timer);
  };
  // The dependencies' own delays run on the same clock, but are not the controller's timers.
  const waits = new Set<{ at: number; fn: () => void }>();
  const later = <T>(a: Later<T>) => new Promise<T>((resolve, reject) =>
    void waits.add({ at: now + a.in, fn: () => ("fail" in a ? reject(new Error(a.fail)) : resolve(a.give)) }));
  const settle = async () => {
    for (let i = 0; i < 20; i++) await Promise.resolve();
  };
  const r = {
    after, timers, settle,
    now: () => now,
    done: [] as string[], items: [] as (AtOnceItem & { chat: string })[], spoken: [] as string[], alerts: [] as string[], drops: [] as string[], logs: [] as string[],
    prompts: [] as string[], calls: 0,
    subs: new Map<string, { on: (e: UiEvent) => void; gone: () => void }>(), subscribed: 0,
    replay: [] as UiEvent[],
    /** Answers of `name`, in turn; the last one stays. Null: it never answers. */
    names: [{ in: 1_000, give: "LOOK halaman login" }] as (Later<string | null> | null)[],
    state: { busy: false, asks: false, helpers: 0 } as Awaited<ReturnType<AtOnceDeps["state"]>>,
    board: BOARD as Board | null, settled: { in: 0, give: false } as Later<boolean>,
    enabled: true, lang: "id" as Lang | null,
    /** Runs the clock `ms` on, each timer at its time. */
    async run(ms: number) {
      const until = now + ms;
      await settle();
      for (;;) {
        const all = [timers, waits].flatMap((set) => [...set].map((t) => ({ t, set })));
        const next = all.filter(({ t }) => t.at <= until).sort((a, b) => a.t.at - b.t.at)[0];
        if (!next) break;
        now = Math.max(now, next.t.at);
        next.set.delete(next.t);
        next.t.fn();
        await settle();
      }
      now = until;
    },
    /** To `at` ms after the start. */
    to: (at: number) => r.run(T0 + at - now),
    send: (uuid: string, text = TEXT, managerId = "m1"): SentMessage => {
      const m = { managerId, uuid, text, at: now };
      ctl.sent(m);
      return m;
    },
    ev: (...events: UiEvent[]) => events.forEach((e) => r.subs.get("m1")?.on(e)),
    texts: () => r.items.map((x) => x.text),
    kinds: () => r.items.map((x) => x.kind),
  };
  const deps: AtOnceDeps = {
    now: () => now, after,
    enabled: () => r.enabled,
    lang: () => r.lang,
    subscribe(id, on, gone) {
      r.subscribed++;
      const sub = { on, gone };
      r.subs.set(id, sub);
      for (const e of r.replay) on(e);
      return () => void (r.subs.get(id) === sub && r.subs.delete(id));
    },
    state: async () => (r.calls++, r.state),
    board: () => r.board,
    settled: () => (r.calls++, later(r.settled)),
    name(_id, prompt) {
      r.prompts.push(prompt);
      const a = r.names.length > 1 ? r.names.shift()! : r.names[0]!;
      return a ? later(a) : new Promise(() => {});
    },
    store: {
      add: (chat, item) => void (r.done.push("store"), r.items.push({ ...item, chat })),
      drop: (_id, uuid) => void r.drops.push(uuid),
    },
    say: async (_id, text) => (r.done.push("say"), r.spoken.push(text), true),
    alert: (_id, text) => void (r.done.push("alert"), r.alerts.push(text)),
    log: (line) => void r.logs.push(line),
    ...over,
  };
  const ctl = createAtOnce(deps);
  return Object.assign(r, { ctl });
}

const nothingOpen = (r: ReturnType<typeof rig>) => expect({ timers: r.timers.size, subs: r.subs.size }).toEqual({ timers: 0, subs: 0 });

test("1: idle and a part named → one sentence: stored, spoken, told to the manager; nothing more at 4 s", async () => {
  const r = rig();
  r.send("u1");
  r.ev(started("u1"), user("u1"));
  await r.to(999);
  expect(r.items).toEqual([]);
  await r.to(1_000);
  expect(r.items).toEqual([{ id: expect.any(String), chat: "m1", after: "u1", kind: "named", text: "Sebentar, saya cek dulu halaman login.", at: new Date(T0 + 1_000).toISOString() }]);
  expect(r.done).toEqual(["store", "say", "alert"]);
  expect(r.spoken).toEqual(r.texts());
  expect(r.alerts).toEqual(['App already told the owner for you at 13:05: "Sebentar, saya cek dulu halaman login.". Not an answer: go on from there, don\'t repeat it.']);
  await r.to(14_000);
  expect(r.items).toHaveLength(1);
});

test("1: the line to the manager stays within 240 characters, and only the sentence is cut", async () => {
  const r = rig();
  r.names = [{ in: 0, give: "ABOUT T1" }];
  r.board = { ...BOARD, lines: [{ id: 1, label: "x".repeat(400), state: { is: "todo" } }] };
  r.send("u1");
  await r.run(0);
  expect(r.alerts[0]).toHaveLength(240);
  expect(r.alerts[0]).toEndWith('…". Not an answer: go on from there, don\'t repeat it.');
});

for (const [how, words] of [["streamed", delta("Halaman")], ["whole", message("Halaman login …")]] as const) {
  test(`2: words of the manager (${how}) before the name came → nothing, and nothing left open`, async () => {
    const r = rig();
    r.names = [{ in: 1_200, give: "LOOK halaman login" }];
    r.send("u1");
    r.ev(started("u1"), user("u1"));
    await r.to(800);
    r.ev(words);
    nothingOpen(r);
    await r.to(200_000);
    expect(r.done).toEqual([]);
  });
}

const noName: [string, Later<string | null> | null][] = [
  ["PASS", { in: 500, give: "PASS" }], ["null", { in: 500, give: null }], ["an error", { in: 500, fail: "no child" }], ["no answer at all", null],
];
for (const [what, answer] of noName) {
  test(`3: ${what} → the neutral line at 4 s, or nothing when the manager spoke by then`, async () => {
    const r = rig();
    r.names = [answer];
    r.send("u1");
    await r.to(3_999);
    expect(r.items).toEqual([]);
    await r.to(4_000);
    expect(r.items.map(({ text, kind }) => [text, kind])).toEqual([[NEUTRAL, "neutral"]]);

    const quiet = rig();
    quiet.names = [answer];
    quiet.send("u1");
    quiet.ev(user("u1"));
    await quiet.to(3_000);
    quiet.ev(delta("Ya"));
    await quiet.to(200_000);
    expect(quiet.items).toEqual([]);
  });
}

test("3: a name that comes after the neutral line is not shown as well", async () => {
  const r = rig();
  r.names = [{ in: 4_500, give: "LOOK halaman login" }];
  r.send("u1");
  await r.to(10_000);
  expect(r.texts()).toEqual([NEUTRAL]);
});

for (const text of ["ya", "stop", "release", ""]) {
  test(`4: "${text}" → the model is not asked; only the neutral line, also later`, async () => {
    const r = rig();
    r.send("u1", text);
    r.ev(started("u1"), user("u1"), step("Measure the load time"));
    await r.to(200_000);
    expect(r.prompts).toEqual([]);
    expect(r.texts()).toEqual([NEUTRAL]);
  });
}

test("4: an open approval or question, or no record of the chat → the same", async () => {
  for (const state of [{ busy: true, asks: true, helpers: 0 }, null]) {
    const r = rig();
    r.state = state;
    r.send("u1");
    r.ev(started("u1"), user("u1"), step("Measure the load time"));
    await r.to(200_000);
    expect(r.prompts).toEqual([]);
    expect(r.texts()).toEqual([NEUTRAL]);
  }
});

test("5: A, then B → only B is named, and A stands in B's list with its own words", async () => {
  const r = rig();
  r.names = [{ in: 1_500, give: "LOOK halaman login" }, { in: 1_000, give: "LOOK tabel harga" }];
  r.send("a");
  await r.to(1_000);
  r.send("b", "tabel harga kepotong");
  await r.to(10_000);
  expect(r.items.map((x) => [x.after, x.text])).toEqual([["b", "Sebentar, saya cek dulu tabel harga."]]);
  expect(r.prompts[1]).toContain(`Being thought about: \nW1 ${TEXT} (for 1 s)\nSteps now: none`);
  expect(r.prompts[1]).not.toContain("W2");
  expect(r.subscribed).toBe(1);
});

test("5: at most the 5 newest stand in the list, oldest first", async () => {
  const r = rig();
  for (let i = 1; i <= 7; i++) {
    r.send(`u${i}`, `pertanyaan nomor ${i} tentang harga`);
    await r.run(10);
  }
  expect(r.prompts.at(-1)!.match(/nomor \d/g)).toEqual(["nomor 2", "nomor 3", "nomor 4", "nomor 5", "nomor 6", "nomor 7"]);
});

test("6: asked again → the sentence about the first, with its part and true time; the second is not in the list", async () => {
  const r = rig();
  r.names = [{ in: 1_000, give: "THINK jeda sebelum menjawab" }, { in: 1_000, give: "ABOUT W1" }, { in: 1_000, give: "PASS" }];
  r.send("a");
  await r.to(40_000);
  r.send("b", "gimana, sudah ketemu belum");
  await r.to(41_000);
  expect(r.items.at(-1)).toMatchObject({ after: "b", kind: "state", text: "Belum selesai, jeda sebelum menjawab masih saya pikirkan. Sudah 40 detik." });
  r.send("c", "lalu tabel harganya bagaimana");
  await r.to(42_000);
  expect(r.prompts[2]).toContain("W1 jeda sebelum menjawab (for 41 s)\nSteps now");
});

test("6: the manager spoke about the first while the model pointed at it → not said", async () => {
  const r = rig();
  r.names = [{ in: 1_000, give: "LOOK halaman login" }, { in: 1_000, give: "ABOUT W1" }];
  r.send("a");
  r.ev(started("a"), user("a"));
  await r.to(5_000);
  r.send("b", "gimana, sudah ketemu belum");
  await r.to(5_500);
  r.ev(delta("Penyebabnya"));
  await r.to(9_000);
  expect(r.items.map((x) => [x.after, x.text])).toEqual([["a", "Sebentar, saya cek dulu halaman login."], ["b", NEUTRAL]]);
});

test("7: a line of the board; a line that isn't there → neutral", async () => {
  const r = rig();
  r.names = [{ in: 1_000, give: "ABOUT T2" }];
  r.send("u1");
  await r.to(4_000);
  expect(r.items.map(({ text, kind }) => [text, kind])).toEqual([["Kompres gambar sudah selesai hari ini pukul 12.38.", "state"]]);
  for (const mark of ["T9", "W3"]) {
    const none = rig();
    none.names = [{ in: 1_000, give: "PASS" }, { in: 1_000, give: `ABOUT ${mark}` }];
    none.send("a");
    await none.to(100);
    none.send("b", "sudah belum itu semuanya");
    await none.to(4_100);
    expect(none.items.map((x) => [x.after, x.text])).toEqual([["b", NEUTRAL]]);
  }
});

test("8: how far all is → the counts of the board; without a board → neutral", async () => {
  const r = rig();
  r.names = [{ in: 1_000, give: "OPEN" }];
  r.send("u1");
  await r.to(4_000);
  expect(r.texts()).toEqual([OPEN_SAID]);
  const none = rig();
  none.names = [{ in: 1_000, give: "OPEN" }];
  none.board = null;
  none.send("u1");
  await none.to(4_000);
  expect(none.texts()).toEqual([NEUTRAL]);
});

test("8: how far all is names the message still being worked on, unless a line of the board is called that", async () => {
  for (const [part, lead] of [["tombol masuk", "Tombol masuk masih saya kerjakan. Yang tercatat masih ada 2: "], ["Rilis Berikutnya", "Belum semua, masih ada 2: "]] as const) {
    const r = rig();
    r.names = [{ in: 1_000, give: `LOOK ${part}` }, { in: 1_000, give: "OPEN" }];
    r.send("a");
    await r.to(10_000);
    r.send("b", "apa saja yang belum beres");
    await r.to(14_000);
    expect(r.items.at(-1)).toMatchObject({ after: "b", text: OPEN_SAID.replace("Belum semua, masih ada 2: ", lead) });
  }
});

test("9: a busy manager → the busy sentence; what it said before his message was read doesn't count", async () => {
  const r = rig();
  r.state = { busy: true, asks: false, helpers: 0 };
  r.replay = [started("old"), user("old"), delta("Teks lama"), message("Teks lama")];
  r.send("u1");
  r.ev(delta("masih untuk yang lama"), turnEnd("old"));
  await r.to(1_000);
  expect(r.items.map(({ text, kind }) => [text, kind])).toEqual([["Saya selesaikan dulu langkah ini, lalu saya cek halaman login.", "busy"]]);
});

test("NOW: the running step since the start of its turn, with the helpers; no step → no part", async () => {
  const r = rig();
  r.state = { busy: true, asks: false, helpers: 2 };
  r.names = [{ in: 0, give: "NOW waktu muat" }];
  // The host stamps every event with its time.
  r.replay = [Object.assign(started("old"), { at: T0 - 180_000 }), step("Measure the load time")];
  r.send("u1", "kamu lagi apa sekarang");
  await r.run(0);
  expect(r.prompts[0]).toContain("Steps now: Measure the load time");
  expect(r.items.map(({ text, kind }) => [text, kind])).toEqual([["Saya sedang di bagian waktu muat, sudah 3 menit. 2 helper ikut bekerja.", "state"]]);

  const ended = rig();
  ended.names = [{ in: 0, give: "NOW waktu muat" }];
  ended.replay = [...r.replay, turnEnd()];
  ended.send("u1", "kamu lagi apa sekarang");
  await ended.run(0);
  expect(ended.prompts[0]).toContain("Steps now: none");
  expect(ended.texts()).toEqual(["Saya di sini."]);
});

test("10: read and answered in the replay already → nothing", async () => {
  const r = rig();
  r.replay = [started("u1"), user("u1"), delta("Halaman login")];
  r.send("u1");
  nothingOpen(r);
  await r.to(200_000);
  expect(r.done).toEqual([]);
});

test("10: read and answered live before the server told of it, while an older one waits → nothing for it", async () => {
  const r = rig();
  r.send("a");
  await r.to(500);
  r.ev(user("b"), delta("Jawaban"));
  r.send("b");
  await r.to(3_000);
  expect(r.items.map((x) => x.after)).toEqual(["a"]);
  // Only read so far: the next words end its wait.
  r.ev(user("c"));
  r.send("c");
  r.ev(message("Jawaban"));
  await r.to(3_900);
  expect(r.items.map((x) => x.after)).toEqual(["a"]);
});

test("10: read under another uuid (sent again), or by a child that echoes nothing → its words count all the same", async () => {
  for (const read of [{ ...user("new"), again: ["u1"] } as UiEvent, started("u1")]) {
    const r = rig();
    r.send("u1");
    r.ev(read, delta("Jawaban"));
    nothingOpen(r);
  }
  const r = rig();
  r.send("u1");
  r.ev(turnEnd("u1"));
  nothingOpen(r);
});

test("11: silence → a follow-up at 15, 45 and 105 s, never a part twice, none after", async () => {
  const r = rig();
  r.names = ["halaman login", "waktu muat", "gambar besar", "basis data"].map((p) => ({ in: 0, give: `LOOK ${p}` }));
  r.send("u1");
  r.ev(started("u1"), user("u1"));
  await r.to(5_000);
  r.ev(step("Measure the load time"));
  await r.to(200_000);
  expect(r.items.map((x) => [Date.parse(x.at) - T0, x.kind, x.after])).toEqual([[0, "named", "u1"], [15_000, "follow", "u1"], [45_000, "follow", "u1"], [105_000, "follow", "u1"]]);
  expect(r.items[1]!.text).toBe("Masih saya kerjakan, sekarang saya lihat waktu muat.");
  expect(r.prompts[3]).toContain("Named before: halaman login; waktu muat; gambar besar\nSteps now: Measure the load time");
});

test("the first sentence is spoken with his send time, a follow-up without one", async () => {
  const sendTimes: (number | undefined)[] = [];
  const r = rig({ say: async (_id, _text, ownerAt) => (sendTimes.push(ownerAt), true) });
  r.names = [{ in: 0, give: "LOOK halaman login" }];
  r.send("u1");
  r.ev(started("u1"), user("u1"));
  await r.to(20_000);
  expect(r.kinds()).toEqual(["named", "follow"]);
  expect(sendTimes).toEqual([T0, undefined]);
});

test("1 and 6: a waiting message without a part is \"your message\": none of its words are shown or told to the manager", async () => {
  const r = rig();
  r.names = [{ in: 0, give: "PASS" }, { in: 0, give: "ABOUT W1" }];
  r.send("a", "tolong bereskan gudang");
  await r.to(5_000);
  r.send("b", "gimana, sudah belum");
  await r.to(6_000);
  expect(r.items.at(-1)).toMatchObject({ after: "b", kind: "state" });
  expect(r.items.at(-1)!.text).toContain("pesan Anda masih saya kerjakan.");
  expect([...r.texts(), ...r.alerts].join("\n")).not.toContain("gudang");
});

test("11: the same part again → the W sentence once, then nothing", async () => {
  const r = rig();
  r.names = [{ in: 0, give: "LOOK halaman login" }, { in: 0, give: "LOOK Halaman Login" }];
  r.send("u1");
  r.ev(started("u1"), user("u1"), step("Measure the load time"));
  await r.to(200_000);
  expect(r.texts()).toEqual(["Sebentar, saya cek dulu halaman login.", "Belum selesai, halaman login masih saya kerjakan."]);
});

test("11: words of the manager at 20 s, or while the follow-up is being named → nothing after that", async () => {
  for (const at of [20_000, 15_500]) {
    const r = rig();
    r.names = [{ in: 0, give: "LOOK halaman login" }, { in: 1_000, give: "LOOK waktu muat" }];
    r.send("u1");
    r.ev(started("u1"), user("u1"), step("Measure the load time"));
    await r.to(at);
    const before = r.items.length;
    r.ev(message("Sudah ketemu"));
    nothingOpen(r);
    await r.to(200_000);
    expect(before).toBe(at === 20_000 ? 2 : 1);
    expect(r.items).toHaveLength(before);
  }
});

test("11: follow-ups count from when it was read, and only for the newest message", async () => {
  const r = rig();
  r.send("a");
  await r.to(10_000);
  r.ev(started("a"), user("a"));
  await r.to(24_999);
  expect(r.items).toHaveLength(1);
  r.send("b", "ya");
  await r.to(200_000);
  expect(r.items.map((x) => [x.after, x.kind])).toEqual([["a", "named"], ["b", "neutral"]]);
});

test("follow-ups: an open approval or question, or no record → that one says nothing and the model isn't asked; the next is checked anew", async () => {
  const asks = { busy: true, asks: true, helpers: 0 }, free = { ...asks, asks: false };
  for (const [blocked, back, times] of [[asks, free, [0, 45_000, 105_000]], [null, free, [0, 45_000, 105_000]], [asks, asks, [0]]] as const) {
    const r = rig();
    r.names = ["halaman login", "waktu muat", "gambar besar"].map((p) => ({ in: 0, give: `LOOK ${p}` }));
    r.send("u1");
    r.ev(started("u1"), user("u1"));
    await r.to(5_000);
    r.ev(step("Measure the load time"));
    await r.to(10_000);
    r.state = blocked;
    await r.to(30_000);
    expect([r.items.length, r.prompts.length]).toEqual([1, 1]);
    r.state = back;
    await r.to(200_000);
    expect(r.items.map((x) => Date.parse(x.at) - T0)).toEqual([...times]);
    expect(r.prompts).toHaveLength(times.length);
  }
});

test("follow-ups: the state can't be read at 15 s → nothing said, one log line; 45 s works again", async () => {
  let asked = 0;
  const r = rig({
    state: async () => {
      if (++asked === 2) throw new Error("host down");
      return { busy: false, asks: false, helpers: 0 };
    },
  });
  r.names = [{ in: 0, give: "LOOK halaman login" }, { in: 0, give: "LOOK waktu muat" }];
  r.send("u1");
  r.ev(started("u1"), user("u1"), step("Measure the load time"));
  await r.to(44_999);
  expect(r.kinds()).toEqual(["named"]);
  expect(r.logs).toEqual(["at once: a follow-up (m1): host down"]);
  await r.to(45_000);
  expect(r.kinds()).toEqual(["named", "follow"]);
  expect(r.logs).toHaveLength(1);
});

test("follow-ups: the manager speaks while the state is being read → nothing", async () => {
  let asked = 0;
  let answer = () => {};
  const free = { busy: false, asks: false, helpers: 0 };
  const r = rig({ state: () => (++asked === 1 ? Promise.resolve(free) : new Promise((resolve) => (answer = () => resolve(free)))) });
  r.send("u1");
  r.ev(started("u1"), user("u1"), step("Measure the load time"));
  await r.to(15_000);
  expect(asked).toBe(2);
  r.ev(delta("Sudah ketemu"));
  answer();
  await r.to(200_000);
  expect([r.items.length, r.prompts.length]).toEqual([1, 1]);
  nothingOpen(r);
});

test("12: silence without steps → one W sentence when the part is known, else nothing", async () => {
  const r = rig();
  r.send("u1");
  r.ev(started("u1"), user("u1"), helper);
  await r.to(200_000);
  expect(r.items.map((x) => [Date.parse(x.at) - T0, x.kind, x.text])).toEqual([
    [1_000, "named", "Sebentar, saya cek dulu halaman login."], [15_000, "follow", "Belum selesai, halaman login masih saya kerjakan."],
  ]);
  const unknown = rig();
  unknown.names = [{ in: 0, give: "PASS" }];
  unknown.send("u1");
  unknown.ev(started("u1"), user("u1"));
  await unknown.to(200_000);
  expect(unknown.texts()).toEqual([NEUTRAL]);
});

test("13: taken back → its sentences are dropped and nothing comes later", async () => {
  for (const at of [500, 2_000]) {
    const r = rig();
    r.send("u1");
    r.ev(user("u1"));
    await r.to(at);
    const before = r.done.length;
    r.ctl.takenBack("m1", "u1");
    expect(r.drops).toEqual(["u1"]);
    nothingOpen(r);
    await r.to(200_000);
    expect(r.done).toHaveLength(before);
  }
});

test("13: stop() and a lost connection leave no timer and no subscription; after stop() nothing starts", async () => {
  for (const how of ["stop", "gone"] as const) {
    const r = rig();
    r.send("u1");
    r.ev(user("u1"));
    r.send("u2", TEXT, "m2");
    await r.to(500);
    if (how === "stop") r.ctl.stop();
    else for (const s of [...r.subs.values()]) s.gone();
    nothingOpen(r);
    if (how === "stop") r.send("u3");
    await r.to(200_000);
    expect(r.done).toEqual([]);
    nothingOpen(r);
  }
});

test("13: withdrawn from the queue, or the turn ended without words → the wait ends", async () => {
  for (const events of [[{ type: "lifecycle", commandUuid: "u1", state: "cancelled" }], [user("u1"), turnEnd()]] as UiEvent[][]) {
    const r = rig();
    r.send("u1");
    r.ev(...events);
    nothingOpen(r);
  }
});

test("14: the quick path settled it after 3 s → nothing at all; it did not → the neutral line still at 4 s", async () => {
  const r = rig();
  r.settled = { in: 3_000, give: true };
  r.send("u1");
  await r.to(3_000);
  nothingOpen(r);
  await r.to(200_000);
  expect(r.done).toEqual([]);
  const not = rig();
  not.settled = { in: 3_000, give: false };
  not.names = [{ in: 2_000, give: "LOOK halaman login" }];
  not.send("u1");
  await not.to(4_000);
  expect(not.texts()).toEqual([NEUTRAL]);
  await not.to(10_000);
  expect(not.items).toHaveLength(1);
});

test("the quick path decides after 4 s: it took his words → nothing at all", async () => {
  const r = rig();
  r.settled = { in: 7_000, give: true };
  r.send("u1");
  await r.to(7_000);
  nothingOpen(r);
  await r.to(200_000);
  expect([r.done.length, r.prompts.length]).toEqual([0, 0]);
});

test("the quick path decides after 4 s: it did not, or it failed → the neutral line at that moment, no naming", async () => {
  for (const [settled, logs] of [[{ in: 6_000, give: false }, []], [{ in: 6_000, fail: "host down" }, ["at once: naming what he asked (m1): host down"]]] as [Later<boolean>, string[]][]) {
    const r = rig();
    r.settled = settled;
    r.send("u1");
    await r.to(5_999);
    expect(r.items).toEqual([]);
    await r.to(200_000);
    expect(r.items.map((x) => [Date.parse(x.at) - T0, x.text])).toEqual([[6_000, NEUTRAL]]);
    expect(r.prompts).toEqual([]);
    expect(r.logs).toEqual(logs);
  }
});

test("the quick path fails at 1 s → one log line, the neutral line at 4 s", async () => {
  const r = rig();
  r.settled = { in: 1_000, fail: "host down" };
  r.send("u1");
  await r.to(200_000);
  expect(r.items.map((x) => [Date.parse(x.at) - T0, x.text])).toEqual([[4_000, NEUTRAL]]);
  expect(r.logs).toEqual(["at once: naming what he asked (m1): host down"]);
});

test("the quick path decides after 4 s, but the manager spoke or a newer message came before → nothing for it", async () => {
  const spoke = rig(), newer = rig();
  for (const r of [spoke, newer]) {
    r.settled = { in: 6_000, give: false };
    r.send("u1");
    r.ev(user("u1"));
    await r.to(5_000);
  }
  spoke.ev(delta("Sudah ketemu"));
  await spoke.to(200_000);
  expect(spoke.done).toEqual([]);
  newer.settled = { in: 0, give: false };
  newer.send("u2", "ya");
  await newer.to(200_000);
  expect(newer.items.map((x) => [Date.parse(x.at) - T0, x.after])).toEqual([[9_000, "u2"]]);
});

test("15: setting off, another language, a slash command → no subscription, no call", async () => {
  const off = rig(), other = rig(), slash = rig();
  off.enabled = false;
  other.lang = null;
  off.send("u1");
  other.send("u1");
  slash.send("u1", "/compact");
  for (const r of [off, other, slash]) {
    await r.to(200_000);
    expect([r.subscribed, r.calls, r.prompts.length, r.done.length, r.timers.size]).toEqual([0, 0, 0, 0, 0]);
  }
});

test("16: two chats → each its own sentence; words in one don't end the other", async () => {
  const r = rig();
  r.names = [{ in: 1_500, give: "LOOK halaman login" }, { in: 1_000, give: "LOOK tabel harga" }];
  r.send("u1");
  await r.run(0);
  r.send("u2", "tabel harga kepotong", "m2");
  r.ev(user("u1"));
  r.subs.get("m2")!.on(user("u2"));
  await r.to(1_200);
  r.subs.get("m2")!.on(delta("Tabelnya"));
  await r.to(2_000);
  expect(r.items.map((x) => [x.chat, x.after, x.text])).toEqual([
    ["m2", "u2", "Sebentar, saya cek dulu tabel harga."], ["m1", "u1", "Sebentar, saya cek dulu halaman login."],
  ]);
  expect([...r.subs.keys()]).toEqual(["m1"]);
  expect(r.prompts[1]).toContain("Being thought about: nothing");
});

test("the chat can't be followed → nothing shown, nothing left open, no word of his in the log", async () => {
  const throws = rig({ subscribe: () => { throw new Error(`no socket for "${TEXT}"`); } });
  let released = 0;
  const gone = rig({ subscribe: (_id, _on, lost) => (lost(), () => void released++) });
  for (const r of [throws, gone]) {
    r.send("u1");
    await r.to(200_000);
    nothingOpen(r);
    expect([r.done.length, r.calls]).toEqual([0, 0]);
    expect(r.logs).toHaveLength(1);
    expect(r.logs[0]).not.toContain("login");
  }
  expect(released).toBe(1);
});

test("a helper's events, thinking and empty text don't end the wait", async () => {
  const r = rig();
  r.send("u1");
  r.ev(started("u1"), user("u1"), helper, delta("", "thinking"), delta("hmm", "thinking"), delta("\n"), message(""));
  await r.to(1_000);
  expect(r.kinds()).toEqual(["named"]);
});

test("the same message twice → handled once, also after it was answered", async () => {
  const r = rig();
  r.send("u1");
  r.send("u1");
  await r.to(1_000);
  r.ev(user("u1"), delta("Jawaban"));
  r.send("u1");
  await r.to(200_000);
  expect(r.items).toHaveLength(1);
  expect([r.subscribed, r.prompts.length]).toEqual([1, 1]);
});

test("a very long message → named as any other", async () => {
  const r = rig();
  r.send("u1", "halaman login lambat ".repeat(20_000));
  await r.to(1_000);
  expect(r.kinds()).toEqual(["named"]);
  expect(r.prompts[0]!.length).toBeLessThan(2_000);
});

test("every failing dependency → the neutral line, logged; an error's text is kept unless his words are in it", async () => {
  const boom = async () => { throw new Error("host down"); };
  const quoting = async () => { throw new Error("bad answer for kenapa halaman lo"); };
  const sets: [Partial<AtOnceDeps>, string][] = [
    [{ settled: boom }, "at once: naming what he asked (m1): host down"],
    [{ state: boom }, "at once: naming what he asked (m1): host down"],
    [{ board: () => { throw new Error("host down"); } }, "at once: naming what he asked (m1): host down"],
    [{ name: quoting }, "at once: naming what he asked (m1): Error"],
  ];
  for (const [over, line] of sets) {
    const r = rig(over);
    r.send("u1");
    await r.to(5_000);
    expect(r.texts()).toEqual([NEUTRAL]);
    expect(r.logs).toEqual([line]);
  }
});

test("a sentence that can't be kept, spoken or told → logged, and the other two still happen", async () => {
  const no = () => { throw new Error("halaman login: refused"); };
  const r = rig({ say: no, alert: no });
  r.send("u1");
  await r.to(1_000);
  expect(r.items).toHaveLength(1);
  expect(r.logs.sort()).toEqual(["at once: speaking the sentence (m1): Error", "at once: telling the manager (m1): Error"]);
  const unkept = rig({ store: { add: no, drop: no } });
  unkept.send("u1");
  await unkept.to(1_000);
  unkept.ctl.takenBack("m1", "u1");
  expect(unkept.done).toEqual(["say", "alert"]);
  expect(unkept.logs).toEqual(["at once: keeping the sentence (m1): Error", "at once: dropping the sentences of a message he took back (m1): Error"]);
});

test("never the same sentence twice in a row in a chat", async () => {
  const r = rig();
  r.names = [{ in: 0, give: "PASS" }];
  r.send("a");
  await r.to(4_000);
  r.send("b");
  await r.to(8_000);
  expect(r.texts()).toEqual([NEUTRAL, "Tunggu sebentar, pesan Anda sedang saya baca."]);
});
