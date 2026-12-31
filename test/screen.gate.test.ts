import { expect, jest, spyOn, test } from "bun:test";
import { setReply } from "../src/web/lib/chat.reply.ts";
import { boxSends, forScreen, type BoxSend } from "../src/web/lib/screen.gate.ts";
import { setScreenMode } from "../src/web/lib/screen.mode.ts";

// T-2674 D2: which typed words go to the quick agent of the mouse and keyboard first, and that each message is sent once or taken
// by an order.

const asks = (text: string, over: Partial<Parameters<typeof forScreen>[0]> = {}) =>
  forScreen({ text, mode: false, images: 0, question: false, dictated: false, reply: false, ...over });

test("1: a screen verb, also after polite words, mode off", () => {
  for (const text of ["buka Kalkulator", "tolong buka kalkulator ya", "Can you open Safari?", "Please, now close it"]) expect(asks(text)).toBe(true);
  for (const text of ["bukankah sudah?", "opening hours?"]) expect(asks(text)).toBe(false);
});

test("2: another short message only while the mode is on", () => {
  expect(asks("10 x 9 sama dengan berapa?")).toBe(false);
  expect(asks("10 x 9 sama dengan berapa?", { mode: true })).toBe(true);
});

test("3: work words, paths, task numbers and addresses stay with the manager; a sum does not", () => {
  for (const text of ["jalankan tes lalu commit", "buka src/web/app.tsx", "T-12 sudah?", "buka https://x.com", "buka #12", "buka ~ saya", "buka app.ts", "and/or", "pakai `ls`"]) {
    expect(asks(text, { mode: true })).toBe(false);
  }
  for (const text of ["10/2", "10 / 2 berapa"]) expect(asks(text, { mode: true })).toBe(true);
});

test("4: images, a reply, Ask, dictated words, lines, length, commands, mentions and nothing", () => {
  const on = { mode: true };
  expect(asks("buka Safari", { ...on, images: 1 })).toBe(false);
  expect(asks("buka Safari", { ...on, reply: true })).toBe(false);
  expect(asks("buka Safari", { ...on, question: true })).toBe(false);
  expect(asks("buka Safari", { ...on, dictated: true })).toBe(false);
  for (const text of ["buka\nSafari", "a".repeat(201), "/clear", "tanya @coder", "", "   "]) expect(asks(text, on)).toBe(false);
  expect(asks("a".repeat(200), on)).toBe(true);
});

type Run = Parameters<Awaited<ReturnType<NonNullable<BoxSend["load"]>>>["runTyped"]>[0];

/** A box over fakes; `log` holds what left it, in order. */
function box(chat: string, over: Partial<BoxSend> = {}) {
  const log: string[] = [];
  const judged: (Run & { done(took: boolean): Promise<void> })[] = [];
  let loads = 0;
  const sends = boxSends({
    chat, fresh: true, uuid: () => undefined, named: () => false, box: () => null, leaving: () => {}, read: async () => {},
    out: {
      send: (text, _images, now) => { log.push(`${now ? "now" : "send"}:${text}`); return Promise.resolve(true); },
      hold: (text) => { log.push(`hold:${text}`); return () => log.push(`off:${text}`); },
    },
    load: async () => {
      loads++;
      return {
        warm: () => { log.push("warm"); },
        runTyped: (order) => new Promise<boolean>((resolve) => {
          judged.push({ ...order, done: async (took) => {
            if (!took) order.off();
            resolve(took ? true : await order.send());
            await Bun.sleep(0);
          } });
        }),
      };
    },
    ...over,
  });
  return { sends, log, judged, loads: () => loads };
}

test("a message that is no candidate is sent in the same step", () => {
  const b = box("g1");
  void b.sends.onSend("apa kabar", []);
  expect(b.log).toEqual(["send:apa kabar"]);
  expect(b.loads()).toBe(0);
});

test("10: the next message waits for the one being judged, and the order stays", async () => {
  const b = box("g2");
  const first = b.sends.onSend("buka Safari", []);
  const second = b.sends.onSend("laporan sudah?", []);
  const third = b.sends.onSend("terima kasih", []);
  await Bun.sleep(0);
  expect(b.log).toEqual(["hold:buka Safari", "hold:laporan sudah?", "hold:terima kasih"]);
  await b.judged[0]!.done(false);
  expect(await first).toBe(true);
  await Promise.all([second, third]);
  expect(b.log.filter((l) => l.startsWith("send:"))).toEqual(["send:buka Safari", "send:laporan sudah?", "send:terima kasih"]);
});

test("a waiting message is judged with the mode the first one turned on", async () => {
  const b = box("g3");
  const first = b.sends.onSend("buka Kalkulator", []);
  const second = b.sends.onSend("10 x 9", []);
  await Bun.sleep(0);
  setScreenMode("g3", { managerId: "g3", app: "Calculator", mac: "Studio" });
  await b.judged[0]!.done(true);
  await first;
  await Bun.sleep(0);
  expect(b.judged.map((j) => j.text)).toEqual(["buka Kalkulator", "10 x 9"]);
  await b.judged[1]!.done(true);
  expect(await second).toBe(true);
  expect(b.log.filter((l) => l.startsWith("send:"))).toEqual([]);
  setScreenMode("g3", null);
});

test("a reply picked while the words are judged stays for the next message", async () => {
  const b = box("g4");
  const first = b.sends.onSend("buka Safari", []);
  await Bun.sleep(0);
  setReply("g4", { id: "a1", mine: false, at: null, text: "halo" });
  await b.judged[0]!.done(false);
  await first;
  expect(b.log).toContain("send:buka Safari");
  setReply("g4", null);
});

test("11: Send now never asks the gate", async () => {
  const b = box("g5");
  await b.sends.onSendNow("buka Safari", []);
  expect(b.log).toEqual(["now:buka Safari"]);
  expect(b.loads()).toBe(0);
});

test("12: the lazy file can't be loaded: the ordinary send, once", async () => {
  const warn = spyOn(console, "warn").mockImplementation(() => {});
  const b = box("g6", { load: () => Promise.reject(new Error("offline")) });
  expect(await b.sends.onSend("buka Safari", [])).toBe(true);
  expect(b.log).toEqual(["hold:buka Safari", "off:buka Safari", "send:buka Safari"]);
  // Nothing stays held for the next one.
  void b.sends.onSend("halo", []);
  expect(b.log.at(-1)).toBe("send:halo");
  warn.mockRestore();
});

test("a load that hangs: after 3 s one ordinary send, and the next message goes after it", async () => {
  const warn = spyOn(console, "warn").mockImplementation(() => {});
  jest.useFakeTimers();
  try {
    const b = box("g8", { load: () => new Promise(() => {}) });
    const first = b.sends.onSend("buka Safari", []);
    const second = b.sends.onSend("laporan sudah?", []);
    jest.advanceTimersByTime(2_999);
    expect(b.log).toEqual(["hold:buka Safari", "hold:laporan sudah?"]);
    jest.advanceTimersByTime(1);
    await Promise.all([first, second]);
    expect(b.log.slice(2)).toEqual(["off:buka Safari", "send:buka Safari", "off:laporan sudah?", "send:laporan sudah?"]);
  } finally {
    jest.useRealTimers();
    warn.mockRestore();
  }
});

test("a load that arrives after the limit does nothing for that message", async () => {
  const warn = spyOn(console, "warn").mockImplementation(() => {});
  jest.useFakeTimers();
  try {
    let arrive = () => {};
    let ran = 0;
    const b = box("g9", { load: () => new Promise((r) => { arrive = () => r({ warm: () => {}, runTyped: async () => { ran++; return true; } }); }) });
    const first = b.sends.onSend("buka Safari", []);
    jest.advanceTimersByTime(3_000);
    expect(await first).toBe(true);
    jest.advanceTimersByTime(2_000);
    arrive();
    await Promise.resolve();
    expect(ran).toBe(0);
    expect(b.log).toEqual(["hold:buka Safari", "off:buka Safari", "send:buka Safari"]);
  } finally {
    jest.useRealTimers();
    warn.mockRestore();
  }
});

test("the draft warms the quick agent only for a candidate of 4 characters or more", async () => {
  const b = box("g7");
  for (const text of ["", "buk", "apa kabar"]) b.sends.onDraft(text, 0);
  b.sends.onDraft("buka Safari", 1);
  await Bun.sleep(0);
  expect(b.log).toEqual([]);
  b.sends.onDraft("buka", 0);
  await Bun.sleep(0);
  expect(b.log).toEqual(["warm"]);
});

const MODE = (chat: string) => ({ managerId: chat, app: "Calculator", mac: "Studio" });
const SUM = "10 x 9 sama dengan berapa";

/** A box whose read of the mode is answered by hand. */
function reader(chat: string) {
  let reads = 0;
  let answer = (_on: boolean) => {};
  let fail = () => {};
  const b = box(chat, {
    read: () => {
      reads++;
      return new Promise<void>((resolve, reject) => {
        answer = (on) => { if (on) setScreenMode(chat, MODE(chat)); resolve(); };
        fail = () => reject(new Error("offline"));
      });
    },
  });
  return { ...b, reads: () => reads, answer: (on: boolean) => answer(on), fail: () => fail() };
}

test("the box going from empty to its first characters reads the mode, at most once every 2 s", () => {
  jest.useFakeTimers();
  try {
    const b = reader("r1");
    b.sends.onDraft("", 0);
    expect(b.reads()).toBe(0);
    for (const text of ["1", "10", "10 x"]) b.sends.onDraft(text, 0);
    expect(b.reads()).toBe(1);
    b.sends.onDraft("", 0);
    b.sends.onDraft("2", 0);
    expect(b.reads()).toBe(1);
    jest.advanceTimersByTime(2_000);
    b.sends.onDraft("20", 0);
    expect(b.reads()).toBe(1);
    b.sends.onDraft("", 0);
    b.sends.onDraft("3", 0);
    expect(b.reads()).toBe(2);
  } finally {
    jest.useRealTimers();
  }
});

test("Enter while the mode is being read waits for it, and the sum goes to the quick agent", async () => {
  const b = reader("r2");
  b.sends.onDraft("1", 0);
  const first = b.sends.onSend(SUM, []);
  const second = b.sends.onSend("halo", []);
  expect(b.log).toEqual([`hold:${SUM}`, "hold:halo"]);
  b.answer(true);
  await Bun.sleep(5);
  expect(b.judged.map((j) => j.text)).toEqual([SUM]);
  await b.judged[0]!.done(true);
  await Bun.sleep(5);
  expect(b.judged.map((j) => j.text)).toEqual([SUM, "halo"]);
  await b.judged[1]!.done(false);
  await Promise.all([first, second]);
  expect(b.log.filter((l) => l.startsWith("send:"))).toEqual(["send:halo"]);
});

test("a read that says off, or fails, sends the words the ordinary way, once and in order", async () => {
  const warn = spyOn(console, "warn").mockImplementation(() => {});
  for (const [chat, end] of [["r3", "off"], ["r4", "fail"]] as const) {
    const b = reader(chat);
    b.sends.onDraft("1", 0);
    const first = b.sends.onSend(SUM, []);
    const second = b.sends.onSend("halo", []);
    if (end === "off") b.answer(false);
    else b.fail();
    await Promise.all([first, second]);
    expect(b.log.filter((l) => l.startsWith("send:"))).toEqual([`send:${SUM}`, "send:halo"]);
    expect(b.judged).toHaveLength(0);
  }
  warn.mockRestore();
});

test("a read that hangs holds the message 300 ms at most", async () => {
  jest.useFakeTimers();
  try {
    const b = reader("r5");
    b.sends.onDraft("1", 0);
    const sent = b.sends.onSend(SUM, []);
    jest.advanceTimersByTime(299);
    expect(b.log).toEqual([`hold:${SUM}`]);
    jest.advanceTimersByTime(1);
    await sent;
    expect(b.log).toEqual([`hold:${SUM}`, `off:${SUM}`, `send:${SUM}`]);
  } finally {
    jest.useRealTimers();
  }
});

test("with no read on its way, and for words the mode can't change, nothing waits", () => {
  const b = reader("r6");
  void b.sends.onSend(SUM, []);
  expect(b.log).toEqual([`send:${SUM}`]);
  b.sends.onDraft("x", 0);
  void b.sends.onSend("tolong jalankan test", []);
  expect(b.log.at(-1)).toBe("send:tolong jalankan test");
});
