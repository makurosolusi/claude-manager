import { describe, expect, test } from "bun:test";
import { act, alike, habitsIn, keyOf, NO_OFFERS, OFFER_MS, pick, type Asked, type Offers } from "../src/habits/habits.rules.ts";

const at = (day: number, h: number, m = 0) => new Date(2026, 11, day, h, m).getTime(); // December 2026: the 21st is a Monday
const NOW = at(23, 12);
const ask = (when: number, text = "Buat ringkasan minggu ini", over: Partial<Asked> = {}): Asked => ({ at: when, text, project: "/work/app", filed: true, ...over });
const MONDAYS = [ask(at(7, 9, 5)), ask(at(14, 9, 40)), ask(at(21, 9, 20))];
const found = (list: Asked[], now = NOW) => habitsIn(list, now).map((h) => [h.rhythm, h.weekday, h.at]);

describe("a habit is the same request three times in a row", () => {
  test("three Mondays at about nine; two are not enough", () => {
    expect(found(MONDAYS)).toEqual([["weekly", 1, "09:15"]]);
    expect(found(MONDAYS.slice(1))).toEqual([]);
    expect(habitsIn(MONDAYS, NOW)[0]).toMatchObject({ project: "/work/app", text: "Buat ringkasan minggu ini" });
  });
  test("three times on one day, or in three weeks on other days, is none", () => {
    expect(found([ask(at(21, 9)), ask(at(21, 9, 10)), ask(at(21, 9, 20))])).toEqual([]);
    expect(found([ask(at(8, 9)), ask(at(16, 9)), ask(at(21, 9))])).toEqual([]);
  });
  test("a week missed, another hour, another project, other words: silence", () => {
    expect(found([ask(at(30, 9) - 30 * 86_400_000), ask(at(14, 9)), ask(at(21, 9))])).toEqual([]);
    expect(found([ask(at(7, 15)), ...MONDAYS.slice(1)])).toEqual([]);
    expect(found([ask(at(7, 9), undefined, { project: "/work/shop" }), ...MONDAYS.slice(1)])).toEqual([]);
    expect(found([ask(at(7, 9), "Buat daftar belanja minggu ini"), ...MONDAYS.slice(1)])).toEqual([]);
  });
  test("a habit he stopped is no habit", () => {
    expect(found(MONDAYS, at(29, 12))).toEqual([["weekly", 1, "09:15"]]);
    expect(found(MONDAYS, at(30, 12))).toEqual([]);
  });
  test("days in a row: with a weekend day every day, over a weekend without one every weekday, else neither", () => {
    expect(found([ask(at(19, 8)), ask(at(20, 8)), ask(at(21, 8)), ask(at(22, 8))])).toEqual([["daily", 2, "08:00"]]);
    expect(found([ask(at(17, 8)), ask(at(18, 8)), ask(at(21, 8)), ask(at(22, 8))])).toEqual([["weekdays", 2, "08:00"]]);
    expect(found([ask(at(11, 8)), ask(at(14, 8)), ask(at(15, 8)), ask(at(16, 8)), ask(at(17, 8)), ask(at(18, 8)), ask(at(19, 8))], at(20, 12))).toEqual([]);
    expect(found([ask(at(16, 8)), ask(at(17, 8)), ask(at(18, 8))])).toEqual([]); // he stopped on Friday, today is Wednesday
  });
  test("numbers must be the same, small words may differ", () => {
    const task = (n: number, day: number) => ask(at(day, 9), `Periksa hasil tes untuk tugas nomor ${n} lalu laporkan`);
    expect(found([task(1, 7), task(2, 14), task(3, 21)])).toEqual([]);
    expect(alike(keyOf("Tolong buat ringkasan pekerjaan minggu ini"), keyOf("buat ringkasan pekerjaan minggu ini!"))).toBe(true);
  });
  test("going on, a word or two, a long text, and what no manager made a task of are none", () => {
    for (const text of ["Lanjutkan pekerjaan yang tadi", "Go ahead with the plan", "cek lagi", Array.from({ length: 41 }, (_, i) => `kata${i}`).join(" ")]) expect(found(MONDAYS.map((m) => ({ ...m, text })))).toEqual([]);
    expect(found(MONDAYS.map((m) => ({ ...m, filed: false })))).toEqual([]);
  });
});

describe("one suggestion at a time, one new one a week, none twice", () => {
  const a = { id: keyOf("Buat ringkasan minggu ini") }, b = { id: "hide:notes" };
  const shown = act(NO_OFFERS, a.id, "shown", [a, b], NOW)!;
  test("the first stands until it is answered; the other waits a week", () => {
    expect(pick(NO_OFFERS, [a, b], NOW)).toBe(a);
    expect(act(NO_OFFERS, b.id, "shown", [a, b], NOW)).toBeNull();
    expect(pick(shown, [b, a], NOW + 1)).toBe(a);
    expect(pick(shown, [b], NOW + 1)).toBeNull();
    const closed = act(shown, a.id, "close", [], NOW + 1)!;
    expect(pick(closed, [a, b], NOW + OFFER_MS - 1)).toBeNull();
    expect(pick(closed, [a, b], NOW + OFFER_MS)).toBe(b);
  });
  test("no is for good, also in other words, and one he let pass does not come back", () => {
    const later = NOW + 50 * OFFER_MS;
    const closed = act(shown, a.id, "close", [], NOW)!;
    expect(pick(closed, [a, { id: keyOf("Tolong buat ringkasan minggu ini") }], later)).toBeNull();
    expect(pick(shown, [a], later)).toBeNull();
  });
  test("undo brings the current one back, an answer about another one changes nothing", () => {
    const closed: Offers = act(shown, a.id, "close", [], NOW)!;
    expect(pick(act(closed, a.id, "undo", [], NOW)!, [a], NOW)).toBe(a);
    expect([act(shown, b.id, "close", [], NOW), act(NO_OFFERS, a.id, "close", [], NOW), act(closed, a.id, "undo", [], NOW + OFFER_MS)]).toEqual([null, null, null]);
  });
  test("his words are not kept, only their marks", () => {
    expect(JSON.stringify(shown)).not.toMatch(/ringkasan|minggu/i);
  });
});
