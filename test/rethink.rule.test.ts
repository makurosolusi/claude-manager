import { describe, expect, test } from "bun:test";
import { complaintAfter, goalOf, isComplaint, isRepair, STUCK_WINDOW_MS, stuckOn, triedBefore } from "../src/rethink/rethink.rule.ts";
import { spentWays } from "../src/rethink/rethink.spent.ts";
import type { Facts, Launch, Round, WayState } from "../src/rethink/rethink.types.ts";

const H = 3600_000;
const T0 = Date.UTC(2026, 11, 28, 1);
const NOW = T0 + 100 * H;

let n = 0;
const round = (o: Partial<Round> = {}): Round => ({ taskId: ++n, onRequest: true, role: "coder", model: "opus", goal: "Show the page", brief: "", files: [], at: T0, endedAt: T0 + H, outcome: "verified", failedAt: null, ...o, ends: o.ends ?? (o.endedAt === null ? [] : [o.endedAt ?? T0 + H]) });
const facts = (o: Partial<Facts> = {}): Facts => ({ request: { id: 1, title: "Web page in the window" }, words: [], rounds: [], openedAt: 0, ...o });
const launch = (o: Partial<Launch> = {}): Launch => ({ taskId: 1, role: "coder", brief: "Goal: show the page\nOwn: src/page.ts", at: NOW, ...o });
const said = (h: number, text = "masih belum bisa") => ({ at: T0 + h * H, text });
const ended = (h: number, o: Partial<Round> = {}) => round({ at: T0 + (h - 1) * H, endedAt: T0 + h * H, ...o });

describe("still wrong, in his words", () => {
  test.each(["masih belum bisa", "kok error lagi", "tombolnya tidak bisa di klik", "kamu hanya menambal", "gambarnya nggak muncul", "it is still broken", "that doesn't work", "tidak ada bug katamu, tapi masih gagal",
    "apa kamu membuat fitur yang merepotkanku ?", "ini lebih seperti manual dan tidak cerdas"])("%p is a complaint", (t) => expect(isComplaint(t)).toBe(true));
  test.each(["masih error", "tombolnya belum bisa diklik", "kenapa tidak muncul?", "aku kira kamu hanya tambal menambal", "hasilnya tetap sama", "muncul error saat disimpan", "saya mendapati error itu", "masih ada bug di halaman itu", "ikonnya masih berputar", "beberapa kali error", "error berkali-kali"])("%p is a complaint too", (t) => expect(isComplaint(t)).toBe(true));
  test.each(["tambahkan tombol ekspor, sekarang belum ada", "buat halaman error 404", "mengapa pakai warna biru?", "sudah tidak error", "kok bagus, tetap pakai warna itu", "we still need a dark theme", "masih ingat rencana kemarin?", "apakah masih lama?", "masih ada ide lain: tambahkan tombol salin", "mengapa tidak dibuat dua kolom saja?"])("%p is a wish or a question, not a complaint", (t) => expect(isComplaint(t)).toBe(false));
  test.each(["tidak ada bug", "boleh release jika tidak ada bug","error nya sudah hilang, terima kasih", "gak masalah", "salah satu saja", "kalau masih error kabari aku", "no errors, release it", "bagus, lanjutkan", ""])("%p is not", (t) => expect(isComplaint(t)).toBe(false));
});

describe("ways used up", () => {
  const note = (...states: WayState[]) => ({ at: T0, ways: states.map((state, i) => ({ n: i + 1, name: "w", chance: 50, cost: "1 h", proof: "p", unusual: false, state })) });
  test.each([
    [["failed", "open", "open"], "next"], [["failed", "failed", "open"], "new"], [["failed"], "new"],
    [["open", "open"], null], [["failed", "trying"], null], [["failed", "worked"], null],
  ] as const)("%p asks for %p", (states, which) => expect(spentWays(note(...states), 0)).toBe(which));
  test("no note, or a skip after it, asks for nothing; a skip before it changes nothing", () => {
    expect(spentWays(null, 0)).toBeNull();
    expect(spentWays(note("failed", "open"), T0 + 1)).toBeNull();
    expect(spentWays(note("failed", "open"), T0 - 1)).toBe("next");
  });
});

test.each(["tampilkan pesan error saat upload", "please add an error when it is not working", "bagus. buatkan halaman error ketika gagal", "show the error again"])(
  "%p is a wish: the sentence that opens with a wish verb does not count", (t) => expect(isComplaint(t)).toBe(false));
test.each(["Add to cart masih error", "buat yang tadi masih error", "tambahkan tombol simpan, yang lama masih error", "Tambah tombol, gagal simpan harus diberi tahu"])(
  "%p is a complaint: only the wish clause is left out, and none that says still", (t) => expect(isComplaint(t)).toBe(true));
test.each(["tampilkan pesan error saat upload", "tambahkan info kalau masih error"])("%p stays a wish", (t) => expect(isComplaint(t)).toBe(false));
test.each(["belum juga muncul", "tidak juga jalan", "tambahkan tombol salin. halamannya masih kosong dan belum juga tampil"])("%p is a complaint", (t) => expect(isComplaint(t)).toBe(true));

test("the manager's yes counts whatever the words; its no does not win over his words", () => {
  const rounds = [ended(1), ended(3)];
  const both = (text: string, stillWrong: boolean) => stuckOn(facts({ words: [{ ...said(2, text), stillWrong }, { ...said(4, text), stillWrong }], rounds }), launch(), NOW);
  expect(both("masih belum bisa", false)?.why).toEqual(["owner"]);
  expect(both("layarnya putih", true)?.why).toEqual(["owner"]);
  expect(both("tambahkan tombol hapus", false)).toBeNull();
  expect(both("kamu hanya menambal", false)?.why).toEqual(["owner"]);
});

describe("stop patching, think again", () => {
  const COMPLEX = "kamu membuat rumit hal yang sederhana";
  const rounds = (count: number) => Array.from({ length: count }, (_, i) => ended(i + 1));
  const held = (words: Facts["words"], count: number, o: Partial<Facts> = {}) => stuckOn(facts({ words, rounds: rounds(count), ...o }), launch(), T0 + 20 * H)?.why ?? null;
  const filedFalse = (h: number, text: string) => ({ ...said(h, text), stillWrong: false });

  test("after three ended rounds one complaint is enough, also one filed as no complaint", () => {
    expect(held([filedFalse(3.5, COMPLEX)], 3)).toEqual(["owner"]);
  });
  test("with fewer rounds it takes two", () => {
    expect(held([filedFalse(1.5, COMPLEX)], 1)).toBeNull();
    expect(held([filedFalse(2.5, COMPLEX)], 2)).toBeNull();
    expect(held([filedFalse(1.5, COMPLEX), filedFalse(2.5, COMPLEX)], 2)).toEqual(["owner"]);
  });
  test("naming the loop is enough after one round", () => {
    expect(held([filedFalse(1.5, "kamu mulai menambal lagi")], 1)).toEqual(["owner"]);
  });
  test("a new wish holds nothing after many rounds", () => {
    expect(held([filedFalse(5.5, "tambahkan tombol hapus")], 5)).toBeNull();
  });
  test("a complaint before any round ended does not count", () => {
    expect(held([said(0.5, COMPLEX)], 5)).toBeNull();
  });
  test("a note opens the way; rounds before it no longer count towards the three", () => {
    expect(held([said(3.5, COMPLEX)], 3, { openedAt: T0 + 4 * H })).toBeNull();
    expect(held([said(5.5, COMPLEX)], 5, { openedAt: T0 + 4 * H })).toBeNull();
    expect(held([said(7.5, COMPLEX)], 7, { openedAt: T0 + 4 * H })).toEqual(["owner"]);
  });
  test("rounds older than the window, or of another request, do not count towards the three", () => {
    const old = [1, 2, 3].map(() => round({ endedAt: NOW - STUCK_WINDOW_MS - H }));
    expect(stuckOn(facts({ words: [said(50, COMPLEX)], rounds: old }), launch(), NOW)).toBeNull();
    expect(stuckOn(facts({ words: [said(3.5, COMPLEX)], rounds: [ended(1), ended(2), ended(3, { onRequest: false })] }), launch(), NOW)).toBeNull();
  });

  test.each(["kamu mulai menambal lagi", "kamu hanya menambal", "menambal terus menerus", "terus menambal", "apakah kamu menambal lagi", "nambal lagi", "you are patching again", "you keep patching"])(
    "%p names the loop", (t) => expect(held([said(1.5, t)], 1)).toEqual(["owner"]));
  test.each(["tambal ban", "tombol tambal", "add a list of patches", "bagus, kamu tidak menambal lagi", "tambahkan tombol untuk menambal lagi", "lalu tambahkan kemampuan untuk tidak terus menerus menambal"])(
    "%p does not", (t) => expect(held([{ ...said(1.5, t), stillWrong: true }], 1)).toBeNull());

  test.each(["membuat rumit", "kamu membuatnya rumit", "kamu buat rumit", "ini terlalu rumit", "malah jadi rumit", "ini dibuat rumit", "itu tidak menyelesaikan masalahnya", "tidak menyelesaikan akar masalah", "diubah tanpa menyelesaikan apa pun", "you are making it complicated", "this is too complicated"])(
    "%p is a complaint", (t) => expect(isComplaint(t)).toBe(true));
  test.each(["tidak terlalu rumit", "jangan dibuat rumit ya", "buat yang tidak rumit", "not too complicated", "tambahkan halaman yang tidak terlalu rumit"])(
    "%p is not", (t) => expect(isComplaint(t)).toBe(false));

  test("empty and very long texts are judged fast", () => {
    const long = ["kamu " + "hanya ".repeat(4000), "kamu" + " ".repeat(20_000), "terus ".repeat(3500), "tidak " + "menyelesaikan ".repeat(1500), "a".repeat(20_000), ""];
    const start = performance.now();
    for (const text of long) expect(held([said(1.5, text)], 1)).toBeNull();
    expect(performance.now() - start).toBeLessThan(1000);
  });
});

describe("said twice", () => {
  test("two complaints, each after work had ended, hold a coder and quote both", () => {
    const f = facts({ words: [said(2), said(4, "tetap tidak muncul")], rounds: [ended(1), ended(3)] });
    expect(stuckOn(f, launch(), NOW)).toEqual({ why: ["owner"], words: [said(2), said(4, "tetap tidak muncul")], failed: [], newestAt: T0 + 4 * H });
  });
  test("two complaints about the same work count once", () => {
    expect(stuckOn(facts({ words: [said(2), said(4)], rounds: [ended(1)] }), launch(), NOW)).toBeNull();
  });
  test("nothing had ended yet: not a complaint about work", () => {
    expect(stuckOn(facts({ words: [said(0.5), said(4)], rounds: [ended(1)] }), launch(), NOW)).toBeNull();
  });
  test("work of another request of the project does not count", () => {
    expect(stuckOn(facts({ words: [said(2), said(4)], rounds: [ended(1), ended(3, { onRequest: false })] }), launch(), NOW)).toBeNull();
  });
  test("he names the loop himself: once is enough", () => {
    expect(stuckOn(facts({ words: [said(2, "aku menduga kamu hanya menambal")], rounds: [ended(1)] }), launch(), NOW)?.why).toEqual(["owner"]);
    expect(stuckOn(facts({ words: [said(2, "tambahkan kemampuan tidak terus menerus menambal")], rounds: [ended(1)] }), launch(), NOW)).toBeNull();
  });
  test.each(["researcher", "architect", "debugger", "reviewer", "tester"])("a %s is never held", (role) => {
    expect(stuckOn(facts({ words: [said(2), said(4)], rounds: [ended(1), ended(3)] }), launch({ role }), NOW)).toBeNull();
  });
  test("after a note only a complaint about newer work counts, and only that one is shown", () => {
    const base = { words: [said(2), said(4)], rounds: [ended(1), ended(3)], openedAt: T0 + 5 * H };
    expect(stuckOn(facts(base), launch(), NOW)).toBeNull();
    expect(stuckOn(facts({ ...base, words: [...base.words, said(6)] }), launch(), NOW)).toBeNull(); // nothing ended since the note
    expect(stuckOn(facts({ ...base, words: [...base.words, said(8)], rounds: [...base.rounds, ended(7)] }), launch(), NOW)?.words).toEqual([said(8)]);
  });
});

describe("failed rounds", () => {
  const brief = "Goal: read the window behind through the accessibility tree without raising it";
  const failed = (hoursAgo: number, o: Partial<Round> = {}) => round({ brief, failedAt: NOW - hoursAgo * H, endedAt: NOW - hoursAgo * H, outcome: "failed", ...o });
  test("two on the same matter within three days", () => {
    const s = stuckOn(facts({ rounds: [failed(20), failed(5)] }), launch({ brief }), NOW);
    expect(s?.why).toEqual(["failed"]);
    expect(s?.failed).toHaveLength(2);
    expect(s?.newestAt).toBe(NOW - 5 * H);
  });
  test("the same source file on the request is the same matter too", () => {
    expect(stuckOn(facts({ rounds: [failed(20, { brief: "", files: ["src/page.ts"] }), failed(5, { brief: "", files: ["src/page.ts"] })] }), launch(), NOW)?.why).toEqual(["failed"]);
  });
  test("one of them older than three days, one that did not fail, or another matter: not stuck", () => {
    expect(stuckOn(facts({ rounds: [failed(80), failed(5)] }), launch({ brief }), NOW)).toBeNull();
    expect(stuckOn(facts({ rounds: [failed(20, { failedAt: null }), failed(5)] }), launch({ brief }), NOW)).toBeNull();
    expect(stuckOn(facts({ rounds: [failed(20), failed(5)] }), launch({ brief: "Goal: a dark theme for the settings page" }), NOW)).toBeNull();
  });
});

describe("one file repaired again and again", () => {
  const repairs = (file: string, count = 3, o: Partial<Round> = {}) => Array.from({ length: count }, (_, i) => round({ goal: "fix the crash on opening", files: [file], endedAt: NOW - (i + 1) * H, ...o }));
  const fix = (file: string) => launch({ brief: `Goal: fix the lost row\nOwn: ${file}` });
  test("a fourth repair within three days names the file", () => {
    expect(stuckOn(facts({ rounds: repairs("src/tasks/tasks.db.ts") }), fix("src/tasks/tasks.db.ts"), NOW)).toMatchObject({ why: ["repaired"], file: { path: "src/tasks/tasks.db.ts", times: 3 }, newestAt: NOW - H });
  });
  test("repairs made for other requests say nothing about this one", () => {
    expect(stuckOn(facts({ rounds: repairs("src/app.tsx", 3, { onRequest: false }) }), fix("src/app.tsx"), NOW)).toBeNull();
  });
  test.each(["test/tasks.db.test.ts", "docs/plan.md", "src/index.ts", "changes/a.fixed.md"])("%s never counts", (f) => expect(stuckOn(facts({ rounds: repairs(f) }), fix(f), NOW)).toBeNull());
  test("a new feature, two repairs, old repairs, or a file it must leave alone: not stuck", () => {
    const f = "src/tasks/tasks.db.ts";
    expect(stuckOn(facts({ rounds: repairs(f) }), launch({ brief: `Goal: add a column for the color\nOwn: ${f}` }), NOW)).toBeNull();
    expect(stuckOn(facts({ rounds: repairs(f, 2) }), fix(f), NOW)).toBeNull();
    expect(stuckOn(facts({ rounds: repairs(f, 3, { endedAt: NOW - STUCK_WINDOW_MS - H }) }), fix(f), NOW)).toBeNull();
    expect(stuckOn(facts({ rounds: repairs(f) }), launch({ brief: `Goal: fix the lost row\nOwn: src/list.ts\nDon't touch: ${f}` }), NOW)).toBeNull();
  });
  test("many building steps on one file are not repairs", () => {
    expect(stuckOn(facts({ rounds: repairs("src/desk.ts", 9, { goal: "work in the Dock without raising anything" }) }), fix("src/desk.ts"), NOW)).toBeNull();
  });
});

test("no request, no facts: nothing is held", () => {
  expect(stuckOn(facts({ request: null, words: [said(2), said(4)], rounds: [ended(1), ended(3)] }), launch(), NOW)).toBeNull();
  expect(stuckOn(facts(), launch({ brief: "" }), NOW)).toBeNull();
});

test("the goal line and the words of a repair", () => {
  expect(goalOf("Task: #4\n**Goal**: fix the row\nOwn: a.ts")).toBe("fix the row");
  expect(goalOf("Perbaiki tombol")).toBe("Perbaiki tombol");
  expect(isRepair("perbaiki tombol yang rusak")).toBe(true);
  expect(isRepair("agents never raise a window and it still works")).toBe(false);
});

test("what was tried: rounds that failed or that he was not content with", () => {
  const [a, b, c] = [ended(1), ended(3), ended(6)];
  const f = facts({ words: [said(2), said(4)], rounds: [a, b, c] });
  expect(triedBefore(f)).toEqual([a, b]);
  expect(triedBefore(facts({ rounds: [a, b] }))).toEqual([a, b]);
  expect(complaintAfter(f, a)).toEqual(said(2));
  expect(complaintAfter(f, c)).toBeNull();
  const resumed = ended(6, { ends: [T0 + H, T0 + 6 * H] });
  expect(triedBefore(facts({ words: [said(2), said(4)], rounds: [resumed, c] }))).toEqual([resumed]);
});
