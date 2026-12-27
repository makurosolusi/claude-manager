import { describe, expect, test } from "bun:test";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
import { projectKeyOf } from "../src/host/pins.ts";
import { searchIdeas } from "../src/ideas/ideas.search.ts";
import { createIdea, deleteIdea, ideasDb, ideasDbPath, updateIdea } from "../src/ideas/ideas.store.ts";
import { useTempHome } from "./test.home.ts";

// test-only: made-up ideas in a temp HOME.
useTempHome();
const KEY = projectKeyOf("/w/toko");
let clock = 0;
const idea = (text: string, project = "/w/toko") =>
  createIdea({ id: crypto.randomUUID(), project, text, pictures: [] }, Date.parse("2026-12-20T08:00:00.000Z") + ++clock * 60_000).idea;
const search = (...asks: string[]) => searchIdeas(KEY, asks.map((a) => a.split(" ")), 5);

describe("searchIdeas", () => {
  test("every word of one wording first, then any word; newest first in each group", () => {
    idea("mode gelap lama");
    idea("warna gelap saja");
    idea("mode gelap baru");
    idea("mode cepat");
    idea("tidak cocok");
    expect(search("mode gelap").texts).toEqual(["mode gelap baru", "mode gelap lama", "mode cepat", "warna gelap saja"]);
  });

  test("only open ideas of this project; the box without a project is nobody's", () => {
    idea("kalender buka");
    idea("kalender proyek lain", "/w/lain");
    idea("kalender tanpa proyek", "");
    updateIdea(idea("kalender sudah dibahas").id, { discussed: true });
    deleteIdea(idea("kalender dihapus").id);
    expect(search("kalender")).toEqual({ texts: ["kalender buka"], more: 0 });
    expect(searchIdeas(projectKeyOf(""), [["kalender"]], 5).texts).toEqual([]);
  });

  test("an idea of pictures only is skipped", () => {
    createIdea({ id: crypto.randomUUID(), project: "/w/toko", text: "", pictures: [{ sha: "a".repeat(64), mime: "image/png", name: "gelap.png", content: new Uint8Array([1]) }] });
    expect(search("gelap")).toEqual({ texts: [], more: 0 });
  });

  test("a long idea is cut around the first match; a secret is masked", () => {
    idea(`${"awal ".repeat(200)}durian API_KEY=abcd1234efgh ${"akhir ".repeat(200)}`);
    const [text] = search("durian").texts;
    expect(text).toContain("durian");
    expect(text).not.toContain("abcd1234efgh");
    expect(text!.startsWith("…")).toBe(true);
    expect(text!.length).toBeLessThanOrEqual(402);
  });

  test("at most `limit`, the rest counted", () => {
    for (let i = 0; i < 30; i++) idea(`nanas ${i}`);
    const found = search("nanas");
    expect(found.texts).toHaveLength(5);
    expect(found.more).toBe(25);
  });

  test("a missing store is not created; a closed one is read and left unchanged", () => {
    expect(search("salak")).toEqual({ texts: [], more: 0 });
    expect(existsSync(ideasDbPath())).toBe(false);
    idea("salak tersimpan");
    ideasDb().close();
    const before = readFileSync(ideasDbPath());
    expect(search("salak").texts).toEqual(["salak tersimpan"]);
    expect(readFileSync(ideasDbPath())).toEqual(before);
  });

  test("a broken store throws and is left as it is", () => {
    mkdirSync(dirname(ideasDbPath()), { recursive: true });
    writeFileSync(ideasDbPath(), "not a database");
    expect(() => search("salak")).toThrow();
    expect(readFileSync(ideasDbPath(), "utf8")).toBe("not a database");
  });
});
