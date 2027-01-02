import { describe, expect, test } from "bun:test";
import type { Lang } from "../src/lang/lang.ts";
import type { Board, BoardState, Records, Waiting } from "../src/voice/at.once.types.ts";
import { bareWord, dayOf, followPrompt, namePrompt, picked, sentence, spanOf, ways, type Said } from "../src/voice/at.once.words.ts";

// "Answer at once": the reading of the model's answer, the sentences and the prompts. The numbers are the cases of the build plan.

const NOW = new Date(2027, 0, 2, 14, 0, 0).getTime();
const at = (month: number, day: number, h = 12, m = 38, year = 2027) => new Date(year, month - 1, day, h, m).getTime();
const LANGS: Lang[] = ["id", "en"];
const waiting = (o: Partial<Waiting> = {}): Waiting => ({ uuid: "u1", part: "jeda sebelum menjawab", think: true, words: "kenapa ada jeda", since: NOW - 40_000, ...o });
const task = (state: BoardState, label = "kompres gambar"): Said => ({ say: "task", line: { id: 3, label, state } });
const board = (open: number, his = 0, own: Board["own"] = []): Board => ({ lines: [], open, his, own });
const own = (label: string, is: "doing" | "checked" | "begun" | "stuck" | "todo" = "todo"): Board["own"][number] => ({ id: 1, label, state: { is } });
const openSaid = (b: Board, working: string | null = null): Said => ({ say: "open", board: b, working });
const say = (what: Said, lang: Lang = "id", last: string | null = null) => sentence(what, lang, NOW, last);

describe("picked", () => {
  test("1: a part is named", () => {
    expect(picked("LOOK halaman login", "kok lama buka halaman login")).toEqual({ do: "look", part: "halaman login" });
    expect(picked("THINK pilihan warnanya.", "x")).toEqual({ do: "think", part: "pilihan warnanya" });
    expect(picked("NOW waktu muat", "x")).toEqual({ do: "now", part: "waktu muat" });
  });

  test("2: a claim, a lower case verb, nothing; only the first line counts", () => {
    for (const answer of ["LOOK ikon yang sudah rusak", "look x", "", "PASS", "LOOK", "SAY halo"]) expect(picked(answer, "ikon")).toEqual({ do: "pass" });
    expect(picked("\nLOOK tabel harga\nTHINK lain", "x")).toEqual({ do: "look", part: "tabel harga" });
    expect(picked("halo\nLOOK tabel harga", "x")).toEqual({ do: "pass" });
  });

  test("3: a mark, the board as a whole", () => {
    expect(picked("ABOUT T3", "x")).toEqual({ do: "about", mark: "T3" });
    expect(picked("ABOUT W1", "x")).toEqual({ do: "about", mark: "W1" });
    for (const answer of ["ABOUT", "ABOUT tabel", "ABOUT T0", "OPEN semua"]) expect(picked(answer, "x")).toEqual({ do: "pass" });
    expect(picked("OPEN", "x")).toEqual({ do: "open" });
  });

  test("4: a path never, a file name only as he wrote it", () => {
    expect(picked("LOOK src/auth.ts", "halaman login")).toEqual({ do: "pass" });
    expect(picked("LOOK README.md", "sudah update README.md?")).toEqual({ do: "look", part: "README.md" });
    expect(picked("LOOK README.md", "sudah update?")).toEqual({ do: "pass" });
  });

  test("a part that is too long, an address, a secret or a person", () => {
    const bad = ["satu dua tiga empat lima enam tujuh delapan sembilan", "x".repeat(61), "www.contoh.com", "budi@contoh.id",
      "token ghp_abcdefghijklmnopqrstuvwxyz0123456789", "folder\\tmp", "pesan Anda", "what I did", "Fixed login"];
    for (const part of bad) expect(picked(`LOOK ${part}`, part)).toEqual({ do: "pass" });
  });
});

describe("sentences", () => {
  test("5: the neutral line, then its other way", () => {
    const first = say({ say: "neutral" });
    expect(first).toBe("Sebentar, saya baca dulu pesan Anda.");
    expect(say({ say: "neutral" }, "id", first)).not.toBe(first);
    expect(say({ say: "neutral" }, "en")).toBe("One moment, I'm reading your message.");
  });

  test("6: a message still being thought about", () => {
    const what: Said = { say: "waiting", item: waiting() };
    const first = say(what);
    expect(first).toBe("Belum selesai, jeda sebelum menjawab masih saya pikirkan. Sudah 40 detik.");
    expect(say(what, "id", first)).toBe("Jeda sebelum menjawab masih saya pikirkan, sudah 40 detik.");
    expect(say({ say: "waiting", item: waiting({ since: NOW - 5_000 }) })).toBe("Belum selesai, jeda sebelum menjawab masih saya pikirkan.");
    expect(say({ say: "waiting", item: waiting({ think: false }) }, "en")).toBe("Not done yet, I'm still working on jeda sebelum menjawab. It's been 40 seconds.");
  });

  test("7: without a part it is \"your message\", never his words", () => {
    const item = waiting({ part: null, think: false, words: "kenapa halaman login lambat sekali" });
    const first = say({ say: "waiting", item });
    expect(first).toBe("Belum selesai, pesan Anda masih saya kerjakan. Sudah 40 detik.");
    expect(say({ say: "waiting", item }, "id", first)).toBe("Pesan Anda masih saya kerjakan, sudah 40 detik.");
    expect(say({ say: "waiting", item }, "en")).toBe("Not done yet, I'm still working on your message. It's been 40 seconds.");
    expect(say({ say: "waiting", item: waiting({ part: null, words: "  " }) })).toStartWith("Belum selesai, pesan Anda masih");
  });

  test("8: a finished task, with its true day", () => {
    expect(say(task({ is: "done", at: at(1, 2) }))).toBe("Kompres gambar sudah selesai hari ini pukul 12.38.");
    expect(say(task({ is: "done", at: at(1, 1) }))).toBe("Kompres gambar sudah selesai kemarin.");
    expect(say(task({ is: "done", at: at(12, 30, 9, 0, 2026) }))).toBe("Kompres gambar sudah selesai 30 Desember.");
    expect(say(task({ is: "done", at: at(12, 30, 9, 0, 2026) }), "en")).toBe("Kompres gambar was done on 30 December.");
  });

  test("the other states of a task", () => {
    expect(say(task({ is: "todo" }))).toBe("Kompres gambar belum saya mulai, masih menunggu giliran.");
    expect(say(task({ is: "doing" }))).toBe("Kompres gambar sedang saya kerjakan, belum selesai.");
    expect(say(task({ is: "begun" }, "tabel harga"))).toBe("Tabel harga sudah saya mulai, belum selesai.");
    expect(say(task({ is: "begun" }, "the price table"), "en")).toBe("I've started on the price table, it isn't done yet.");
    expect(say(task({ is: "stuck" }))).toBe("Kompres gambar sedang terhenti.");
    expect(say(task({ is: "checked" }))).toBe("Kompres gambar sudah dikerjakan, sekarang saya periksa.");
    expect(say(task({ is: "his" }))).toBe("Kompres gambar menunggu jawaban Anda.");
    expect(say(task({ is: "later", until: at(1, 4) }))).toBe("Kompres gambar ditunda sampai Senin.");
    expect(say(task({ is: "later", until: at(1, 20) }), "en")).toBe("Kompres gambar is put off until 20 January.");
  });

  test("9: how far all is", () => {
    const two = board(2, 0, [own("Tabel harga", "begun"), own("Ongkir luar kota")]);
    const named = "Tabel harga sudah dimulai, Ongkir luar kota belum dimulai.";
    expect(say(openSaid(two))).toBe(`Belum semua, masih ada 2: ${named}`);
    expect(say(openSaid(two, "tombol masuk"))).toBe(`Tombol masuk masih saya kerjakan. Yang tercatat masih ada 2: ${named}`);
    expect(say(openSaid(board(7, 0, [own("A", "doing"), own("B"), own("C")])))).toBe("Belum semua, masih ada 7, di antaranya: A sedang saya kerjakan, B dan C belum dimulai.");
    expect(say(openSaid(board(3, 0, [own("A"), own("B"), own("C")])))).toBe("Belum semua, masih ada 3: A, B, dan C belum dimulai.");
    expect(say(openSaid(board(2, 0, [own("A", "checked"), own("B", "stuck")])))).toBe("Belum semua, masih ada 2: A sedang saya periksa, B terhenti.");
    expect(say(openSaid(board(3, 2, [own("A", "begun")])))).toBe("Belum semua, masih ada 1: A sudah dimulai. 2 lagi menunggu Anda atau ditunda.");
    expect(say(openSaid(board(2, 2)))).toBe("Bagian saya sudah selesai semua. 2 menunggu Anda atau ditunda.");
    expect(say(openSaid(board(2, 2), "tombol masuk"))).toBe("Tombol masuk masih saya kerjakan. 2 menunggu Anda atau ditunda.");
    expect(say(openSaid(board(0)))).toBe("Yang tercatat sudah selesai semua.");
    expect(say(openSaid(board(0), "tombol masuk"))).toBe("Tombol masuk masih saya kerjakan. Selain itu, yang tercatat sudah selesai semua.");

    const en = "Tabel harga started, Ongkir luar kota not started yet.";
    expect(say(openSaid(two), "en")).toBe(`Not all yet, 2 are still open: ${en}`);
    expect(say(openSaid(two, "tombol masuk"), "en")).toBe(`I'm still working on tombol masuk. 2 are still open on record: ${en}`);
    expect(say(openSaid(board(1, 0, [own("A", "doing")])), "en")).toBe("Not all yet, 1 is still open: A in progress.");
  });

  test("what happens now: a step, helpers, nothing", () => {
    const now = (part: string | null, since: number | null, helpers: number): Said => ({ say: "now", part, since, helpers });
    expect(say(now("waktu muat halaman login", NOW - 190_000, 2))).toBe("Saya sedang di bagian waktu muat halaman login, sudah 3 menit. 2 helper ikut bekerja.");
    expect(say(now("waktu muat", null, 0))).toBe("Saya sedang di bagian waktu muat.");
    expect(say(now(null, null, 1))).toBe("Saya menunggu 1 helper yang sedang bekerja.");
    expect(say(now(null, null, 0))).toBe("Saya di sini.");
  });

  const EVERY: Said[] = [
    ...(["look", "think", "busy", "follow"] as const).map((kind) => ({ say: kind, part: "halaman login" })),
    { say: "neutral" },
    { say: "waiting", item: waiting() },
    { say: "waiting", item: waiting({ think: false, since: NOW }) },
    ...(["todo", "doing", "begun", "stuck", "checked", "his"] as const).map((is) => task({ is })),
    task({ is: "later", until: at(1, 4) }),
    task({ is: "done", at: at(1, 2) }),
    { say: "now", part: "halaman login", since: NOW - 60_000, helpers: 1 },
    { say: "now", part: null, since: null, helpers: 2 },
    { say: "now", part: null, since: null, helpers: 0 },
    ...[board(0), board(1, 1), board(3, 0, [own("A")])].flatMap((b) => [openSaid(b), openSaid(b, "tombol masuk")]),
  ];

  test("13: no way begins with consent; the kinds with more ways have two, and none is said twice in a row", () => {
    for (const lang of LANGS) {
      for (const what of EVERY) for (const way of ways(what, lang, NOW)) expect(way).not.toMatch(/^(baik|oke|ok|ya|sure|yes|okay)\b/i);
      for (const what of EVERY.slice(0, 7)) {
        const all = ways(what, lang, NOW);
        expect(new Set(all).size).toBeGreaterThanOrEqual(2);
        for (const last of all) expect(sentence(what, lang, NOW, last)).not.toBe(last);
      }
    }
  });
});

test("10: bare words in both languages", () => {
  for (const text of ["ya", "ok lanjut", "stop", "ya tutup", "release", "rilis", "", "no", "go ahead", "jangan dulu"]) expect([text, bareWord(text)]).toEqual([text, true]);
  for (const text of ["kenapa berhenti", "release nya kapan", "makasih", "ya tolong cek halaman login"]) expect([text, bareWord(text)]).toEqual([text, false]);
});

test("durations and days", () => {
  expect([0, 19_000, 47_000, 180_000, 4_200_000, 3_600_000].map((ms) => spanOf(ms, "id"))).toEqual(["baru saja", "baru saja", "40 detik", "3 menit", "1 jam 10 menit", "1 jam"]);
  expect([19_000, 60_000, 4_200_000].map((ms) => spanOf(ms, "en"))).toEqual(["just now", "1 minute", "1 h 10 min"]);
  expect(dayOf(at(1, 2), NOW, "en")).toBe("today at 12:38");
  expect(dayOf(at(1, 1), NOW, "en")).toBe("yesterday");
});

describe("prompts", () => {
  const records: Records = {
    waiting: [waiting(), waiting({ part: null, words: "suara yang tidak keluar", since: NOW - 190_000 })],
    steps: ["Read how the facts reach the waiting model", "Run the tests"],
    board: {
      ...board(3),
      lines: [
        { id: 1, label: "Rilis berikutnya", state: { is: "todo" } },
        { id: 2, label: "Jawab seketika", state: { is: "later", until: at(1, 4) } },
        { id: 3, label: "Kompres gambar", state: { is: "done", at: at(1, 1) } },
        { id: 4, label: "Tabel harga", state: { is: "begun" } },
      ],
    },
    helpers: 0,
  };

  test("the message with its records", () => {
    expect(namePrompt({ lang: "id", records, text: "gimana,\nsudah ketemu belum", now: NOW })).toBe([
      "[answer-at-once]",
      "Language: id",
      "Being thought about: ",
      "W1 jeda sebelum menjawab (for 40 s)",
      "W2 suara yang tidak keluar (for 3 min)",
      "Steps now: Read how the facts reach the waiting model; Run the tests",
      "Board:",
      "T1 Rilis berikutnya [not started]",
      "T2 Jawab seketika [put off until Monday]",
      "T3 Kompres gambar [done yesterday]",
      "T4 Tabel harga [started, not finished]",
      "Message: gimana, sudah ketemu belum",
    ].join("\n"));
  });

  test("nothing there; a board that could not be read is not called empty", () => {
    const none: Records = { waiting: [], steps: [], board: board(0), helpers: 0 };
    const text = namePrompt({ lang: "en", records: none, text: "hi", now: NOW });
    expect(text).toContain("Being thought about: nothing\nSteps now: none\nBoard: nothing\nMessage: hi");
    expect(namePrompt({ lang: "en", records: { ...none, board: null }, text: "hi", now: NOW })).toContain("\nBoard: unknown\n");
  });

  test("a very long message is cut", () => {
    const text = namePrompt({ lang: "id", records, text: "a".repeat(5_000), now: NOW });
    expect(text.split("\n").at(-1)).toHaveLength("Message: ".length + 1_000);
  });

  test("the follow-up", () => {
    expect(followPrompt({ lang: "id", text: "kenapa halaman login lambat", named: ["halaman login", "waktu muat"], steps: ["Read the login page", "Measure the load time"] })).toBe(
      "[answer-at-once]\nLanguage: id\nOwner asked: kenapa halaman login lambat\nNamed before: halaman login; waktu muat\nSteps now: Read the login page; Measure the load time",
    );
  });
});
