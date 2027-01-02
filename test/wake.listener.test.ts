import { beforeEach, expect, spyOn, test } from "bun:test";
import type { Hear } from "../src/web/lib/conversation.vad.ts";
import { createScorer, FRAME_MS } from "../src/web/lib/wake.ears.ts";
import { createListener, WAKE, type Listener, type ListenerDeps, type Written } from "../src/web/lib/wake.listener.ts";

// Sound here is numbers: every frame of a word carries that word's number, so the fake recogniser writes down exactly what it was given.

const WORD_MS = 320;
const FRAME = 512;
const SCALE = 1 / 4096;

const HELLO = "Iya, saya mendengarkan.";

let words: string[] = [];
let whom: (string | undefined)[] = [], states: string[] = [], tones: string[] = [], sent: [string, string][] = [], troubles: (string | null)[] = [], lost: (string | null)[] = [];
let writes: { check: boolean; ms: number; text: string }[] = [];
let open = 0, mostOpen = 0, stops = 0, readied = 0, played = 0, greetAsked = 0;
let answer: (text: string, check: boolean) => Promise<Written>;
let greeting: () => ReturnType<ListenerDeps["greeting"]>;
let target: string | null = "m-open";
let reads = false;
let arrives = true;
let l: Listener;

const spoken = (pcm: Float32Array): string => {
  const count = new Map<number, number>();
  for (let i = 0; i < pcm.length; i += FRAME) { const w = Math.round(pcm[i]! / SCALE); if (w) count.set(w, (count.get(w) ?? 0) + 1); }
  return [...count].filter(([, n]) => n * FRAME_MS >= WORD_MS / 2).map(([w]) => words[w - 1]).join(" ");
};
const settle = async () => { for (let i = 0; i < 12; i++) await Promise.resolve(); };
async function feed(ms: number, h: Hear, word = 0): Promise<void> {
  for (let t = 0; t < ms; t += FRAME_MS) { l.frame(new Float32Array(FRAME).fill(word * SCALE), h); await settle(); }
}
const quiet = (ms: number) => feed(ms, { rms: 0.001, prob: 0 });
async function say(text: string): Promise<void> {
  for (const w of text.split(" ")) { words.push(w); await feed(WORD_MS, { rms: 0.1, prob: 0.99 }, words.length); }
}
const checks = () => writes.filter((w) => w.check);

beforeEach(() => {
  words = []; states = []; whom = []; tones = []; sent = []; troubles = []; lost = []; writes = [];
  open = mostOpen = stops = readied = played = greetAsked = 0;
  answer = async (text) => ({ text });
  greeting = async () => ({ text: HELLO, play: async () => { played++; } });
  target = "m-open";
  reads = false;
  arrives = true;
  l = createListener({
    names: () => [{ id: "m-open", name: "Maya" }, { id: "m-amel", name: "Amel" }],
    target: () => target,
    write: async (pcm, check) => {
      const text = spoken(pcm);
      writes.push({ check, ms: (pcm.length / FRAME) * FRAME_MS, text });
      mostOpen = Math.max(mostOpen, ++open);
      try { return await answer(text, check); } finally { open--; }
    },
    ready: () => { readied++; },
    tone: (name) => void tones.push(name),
    stopSpeech: () => { stops++; },
    readsCall: () => reads,
    greeting: () => { greetAsked++; return greeting(); },
    send: async (id, text) => { sent.push([id, text]); return arrives; },
    onState: (s, to) => { states.push(s); whom.push(to); },
    onTrouble: (why) => void troubles.push(why),
    onLost: (why) => void lost.push(why),
  });
});

test("case 1: the call and a sentence in one breath is one message, and it waits again", async () => {
  await quiet(1000);
  await say("Hai manager, cek pekerjaan hari ini.");
  expect(states).toEqual(["waiting", "called"]); // known while he still speaks
  await quiet(4000);
  expect(sent).toEqual([["m-open", "Cek pekerjaan hari ini."]]);
  expect(states).toEqual(["waiting", "called", "writing", "sending", "waiting"]);
  expect(whom).toEqual([undefined, "m-open", "m-open", "m-open", undefined]); // who hears him, while his call is open
  expect(tones).toEqual(["turn", "sent"]);
  expect([readied, greetAsked]).toEqual([1, 0]);
  await say("Jadi begitu.");
  await quiet(4000);
  expect(sent).toHaveLength(1); // the next talk is not his message
});

test("case 1: a pause inside the sentence does not end it, a finished sentence ends sooner", async () => {
  await say("Hai manager, tolong cek");
  await quiet(2000);
  await say("laporan itu dong");
  await quiet(1800);
  expect(sent).toEqual([["m-open", "Tolong cek laporan itu dong"]]);
});

test("case 1: words that could end it are sent after 2 s, after an open word it waits the long pause", async () => {
  await say("Hai manager, cek laporan kemarin");
  await quiet(1900);
  expect(states.at(-1)).toBe("called");
  await quiet(300);
  expect(sent).toEqual([["m-open", "Cek laporan kemarin"]]);
  await say("Hai manager, cek laporan dan");
  await quiet(2800);
  expect(sent).toHaveLength(1);
  await quiet(400);
  expect(sent).toHaveLength(2);
});

test("case 2: only the call gets the greeting, then he has his turn without a call", async () => {
  await say("Oke manager");
  await quiet(1000);
  expect([states.at(-1), played]).toEqual(["called", 0]);
  await quiet(600);
  expect(played).toBe(1);
  await quiet(5000);
  await say("Cek laporan kemarin dulu");
  await quiet(4000);
  expect(sent).toEqual([["m-open", "Cek laporan kemarin dulu"]]);
});

test("case 2: he goes on before the greeting: it stays away and the sentence is whole", async () => {
  await say("Oke manager");
  await quiet(800);
  await say("cek laporan kemarin");
  await quiet(4000);
  expect(played).toBe(0);
  expect(sent).toEqual([["m-open", "Cek laporan kemarin"]]);
});

test("case 2: silence after the greeting closes with a tone, nothing is sent", async () => {
  await say("Oke manager");
  await quiet(7000);
  expect(states.at(-1)).toBe("called");
  await quiet(4000);
  expect([states.at(-1), tones, sent]).toEqual(["waiting", ["turn", "pause"], []]);
});

/** A greeting that sounds until `over` is called. */
let over = () => {};
const longGreeting = async () => ({ text: HELLO, play: () => new Promise<void>((r) => { played++; over = r; }) });

test("case 2: the greeting itself, heard by the microphone, is no word of his", async () => {
  greeting = longGreeting;
  for (const pause of [300, 1000, 4000]) {
    await say("Oke manager");
    await quiet(1300);
    await say(HELLO);
    over();
    await quiet(pause);
    await say("Buka laporan kemarin sore");
    await quiet(4000);
    expect(sent.splice(0)).toEqual([["m-open", "Buka laporan kemarin sore"]]);
  }
  await say("Oke manager");
  await quiet(1300);
  await say(HELLO);
  over();
  await quiet(7000);
  expect(states.at(-1)).toBe("called");
  await quiet(2500);
  expect([states.at(-1), sent]).toEqual(["waiting", []]);
});

test("case 2: words said while the greeting still sounds, or right after it, are whole", async () => {
  greeting = longGreeting;
  await say("Oke manager");
  await quiet(1300);
  await say("Buka laporan");
  over();
  await say("kemarin sore");
  await quiet(4000);
  await say("Oke manager");
  await quiet(1300);
  over();
  await say("Cek tugas kemarin");
  await quiet(4000);
  await say("Oke manager");
  await quiet(1300);
  await say("Buka tugas kemarin");
  await quiet(1000);
  over();
  await quiet(4000);
  expect(sent.map(([, text]) => text)).toEqual(["Buka laporan kemarin sore", "Cek tugas kemarin", "Buka tugas kemarin"]);
});

test("case 12: no greeting, or one that comes too late: the tone alone, and he still has his turn", async () => {
  for (const none of [async () => null, () => new Promise<null>(() => {})]) {
    greeting = none;
    await say("Oke manager");
    await quiet(4000);
    expect(tones.at(-1)).toBe("turn");
    await say("Cek laporan kemarin dulu");
    await quiet(4000);
    expect(sent.splice(0)).toEqual([["m-open", "Cek laporan kemarin dulu"]]);
  }
  expect(played).toBe(0);
});

test("case 3: a minute of talk without a pause sends nothing, asks about every 1.5 s, and the memory stays small", async () => {
  let most = 0;
  for (let i = 0; i < 60_000 / WORD_MS; i++) { await say("kata"); most = Math.max(most, l.held()); }
  expect([sent, tones]).toEqual([[], []]);
  expect(checks().length).toBeGreaterThan(30);
  expect(checks().length).toBeLessThanOrEqual(41);
  expect(Math.max(...writes.map((w) => w.ms))).toBeLessThanOrEqual(WAKE.PIECE_MS);
  expect(mostOpen).toBe(1);
  await quiet(5000);
  expect(Math.max(most, l.held()) * FRAME_MS).toBeLessThanOrEqual(WAKE.PIECE_MS + 2 * FRAME_MS);
});

test("case 3: silence asks nothing; a slow check lets only the newest piece wait", async () => {
  await quiet(60_000);
  expect(writes).toEqual([]);
  const waiting: (() => void)[] = [];
  answer = (text) => new Promise((r) => waiting.push(() => r({ text })));
  for (let i = 0; i < 25; i++) await say("kata");
  expect([writes.length, mostOpen]).toEqual([1, 1]);
  await say("Hai manager, catat ini dulu.");
  answer = async (text) => ({ text });
  waiting[0]!();
  await quiet(4000);
  expect(sent).toEqual([["m-open", "Catat ini dulu."]]);
});

test("manager alone calls; the sentence that runs on from it is sent without the word", async () => {
  await say("Manager tolong cek laporan kemarin");
  await quiet(4000);
  expect(sent).toEqual([["m-open", "Tolong cek laporan kemarin"]]);
});

test("after the call and the greeting, a sentence about a manager is sent whole", async () => {
  await say("Hai manager");
  await quiet(1600);
  expect(played).toBe(1);
  await quiet(3000);
  await say("Manajer proyek saya siapa?");
  await quiet(4000);
  expect(sent).toEqual([["m-open", "Manajer proyek saya siapa?"]]);
});

test("a first piece that still waits when the next is cut keeps that it opens his speech", async () => {
  const waiting: (() => void)[] = [];
  answer = (text) => new Promise((r) => waiting.push(() => r({ text })));
  await say("kata");
  await quiet(1200);
  await say("Oke manager");
  await quiet(500);
  await say("cek");
  await quiet(500);
  expect(checks()).toHaveLength(1);
  answer = async (text) => ({ text });
  waiting[0]!();
  await quiet(5000);
  expect(checks()[1]!.text).toBe("Oke manager cek"); // the two pieces became one
  expect(sent).toEqual([["m-open", "Cek"]]);
});

test("a piece that begins in the middle of a speech does not open it", async () => {
  answer = async (text, check) => ({ text: check && checks().length > 1 ? "Oke manager cek" : text });
  for (let i = 0; i < 15; i++) await say("kata");
  await quiet(3000);
  expect(checks().length).toBeGreaterThan(1);
  expect([states, sent]).toEqual([["waiting"], []]);
});

test("case 4: no greeting or an unknown name is no call", async () => {
  for (const said of ["Manajer itu galak.", "Hai Budi.", "Amel sudah makan."]) { await say(said); await quiet(2000); }
  expect([sent, tones, states]).toEqual([[], [], ["waiting"]]);
  expect(checks()).toHaveLength(3);
});

test("case 5: a call name goes to that manager, not to the chat on screen; nobody to send to is told", async () => {
  await say("Hai Amel, buka laporan.");
  await quiet(4000);
  expect(sent).toEqual([["m-amel", "Buka laporan."]]);
  target = null;
  await say("Hai manager, buka laporan.");
  await quiet(4000);
  expect([sent.length, lost, states.at(-1)]).toEqual([1, [null], "waiting"]);
});

test("case 6: a stop word over a reading stops it and sends nothing", async () => {
  await say("Hai manager, berhenti.");
  await quiet(4000);
  expect([stops, sent, tones.at(-1), states.at(-1)]).toEqual([1, [], "pause", "waiting"]);
});

test("a reading whose own words hold a call does not call; after it a call counts again", async () => {
  reads = true;
  await say("Hai manager, cek ini.");
  await quiet(1000);
  reads = false;
  await quiet(1000);
  expect([writes, stops]).toEqual([[], 0]);
  await say("Hai manager, cek itu.");
  await quiet(4000);
  expect(sent).toEqual([["m-open", "Cek itu."]]);
});

test("case 9: one failed check is silent, three in a row are told, and the next that works takes it back", async () => {
  answer = async () => ({ error: "too slow" });
  for (let i = 1; i <= 3; i++) { await say("kata lain"); await quiet(2000); expect(troubles).toEqual(i < 3 ? [] : ["too slow"]); }
  answer = async (text) => ({ text });
  await say("Hai manager, cek ini.");
  await quiet(4000);
  expect([troubles, sent.length]).toEqual([["too slow", null], 1]);
});

test("a sentence that cannot be written down is told, and it waits again", async () => {
  answer = async (text, check) => (check ? { text } : { error: "no engine" });
  await say("Hai manager, cek ini.");
  await quiet(4000);
  expect([lost, sent, states.at(-1)]).toEqual([["no engine"], [], "waiting"]);
});

test("case 11: stopped in the middle of a sentence or while it is written down: nothing is sent or kept", async () => {
  let done = () => {};
  answer = (text, check) => (check ? Promise.resolve({ text }) : new Promise((r) => { done = () => r({ text }); }));
  await say("Hai manager, cek pekerjaan hari ini.");
  await quiet(4000);
  expect(states.at(-1)).toBe("writing");
  l.stop();
  done();
  await settle();
  await say("dan kirim");
  await quiet(4000);
  expect([sent, l.held(), states.at(-1)]).toEqual([[], 0, "writing"]);
});

test("words that do not arrive get the tone of an end, not the one of a message that went", async () => {
  arrives = false;
  await say("Hai manager, cek ini.");
  await quiet(4000);
  expect([sent.length, tones, states.at(-1)]).toEqual([1, ["turn", "pause"], "waiting"]);
});

test("the microphone is taken while the whole sentence is written down: it still goes, and nothing after it is heard", async () => {
  let done = () => {};
  answer = (text, check) => (check ? Promise.resolve({ text }) : new Promise((r) => { done = () => r({ text }); }));
  await say("Hai manager, cek pekerjaan hari ini.");
  await quiet(4000);
  expect(states.at(-1)).toBe("writing");
  l.stop(true);
  await say("Hai manager, hapus semuanya.");
  done();
  await settle();
  await quiet(4000);
  expect([sent, l.held()]).toEqual([[["m-open", "Cek pekerjaan hari ini."]], 0]);
});

test("the microphone is taken in the middle of his sentence: half of it is not sent", async () => {
  await say("Hai manager, cek pekerjaan");
  l.stop(true);
  await quiet(4000);
  expect([sent, l.held()]).toEqual([[], 0]);
});

test("what is left of a call that was written down wrong the second time is not part of his words", async () => {
  answer = async (text, check) => ({ text: check ? text : text.replace("Hai manager", "Oh manager") });
  await say("Hai manager, buka laporan kemarin sore.");
  await quiet(4000);
  expect(sent).toEqual([["m-open", "Buka laporan kemarin sore."]]);
});

test("a long reading with a call in its own words does not fill the memory", async () => {
  reads = true;
  for (let i = 0; i < 60; i++) { await say("kata"); expect(l.held()).toBeLessThanOrEqual(1); }
});

test("a sentence that never ends is sent after a minute", async () => {
  await say("Hai manager, catat");
  for (let i = 0; i < 61_000 / WORD_MS && !sent.length; i++) await say("kata");
  expect(sent).toHaveLength(1);
});

test("the scorer keeps the order, rests in an empty room and goes by the level when the model fails or is late", async () => {
  const warn = spyOn(console, "warn").mockImplementation(() => undefined);
  try {
    const out: [number, number | null][] = [];
    const s = createScorer((samples, h) => out.push([Math.round(samples[0]! * 1000), h.prob]));
    const loud = (v: number) => new Float32Array(FRAME).fill(v / 1000);
    s.push(loud(100));
    let asked = 0;
    const late: (() => void)[] = [];
    s.use({ prob: () => { asked++; return new Promise<number>((r) => late.push(() => r(0.9))); } } as never);
    s.push(loud(101));
    s.push(loud(102));
    late[1]!(); // the second answer first
    await settle();
    late[0]!();
    await settle();
    expect(out).toEqual([[100, null], [101, 0.9], [102, 0.9]]);
    s.use({ prob: async () => { asked++; return 0.1; } } as never);
    asked = 0;
    for (let i = 0; i < 100; i++) { s.push(loud(0)); await settle(); }
    expect(asked).toBe(31);
    expect(out.at(-1)![1]).toBe(0);
    s.use({ prob: async () => { throw new Error("model gone"); } } as never);
    s.push(loud(103)); await settle();
    s.push(loud(104)); await settle();
    expect(out.slice(-2)).toEqual([[103, null], [104, null]]);
  } finally { warn.mockRestore(); }
});
