import { describe, expect, test } from "bun:test";
import { spokenForm } from "../src/telegram/telegram.voice.text.ts";

describe("spokenForm", () => {
  test("drops headings, tables, list marks, code and paths; a short answer is whole", () => {
    const out = spokenForm("## Ringkasan\n\nTes sudah lulus dan siap.\n\n| Berkas | Hasil |\n|---|---|\n| a.ts | ok |\n\nName | State\n--- | ---\nb | red\n\n- [x] satu\n2. dua di src/a/b.ts juga\n\n```\nrm -rf x\n```\n");
    expect(out).toEqual({ lang: "id", short: "Tes sudah lulus dan siap. satu. dua di juga.", full: "Tes sudah lulus dan siap. satu. dua di juga.", cut: false });
  });

  test("a long answer is cut at a sentence end, short says the rest is in the text", () => {
    const en = spokenForm("The build passed. ".repeat(400));
    expect(en.cut).toBe(true);
    expect(en.lang).toBe("en");
    expect(en.short.length).toBeLessThanOrEqual(500);
    expect(en.short).toEndWith("The build passed. The rest is in the text.");
    expect(en.full.length).toBeLessThanOrEqual(4000);
    expect(en.full.length).toBeGreaterThan(3900);
    expect(en.full).toEndWith("passed.");
    const id = spokenForm("Ini sudah selesai. ".repeat(40));
    expect(id.short).toEndWith("Ini sudah selesai. Selengkapnya ada di teksnya.");
    expect(id.full.length).toBeGreaterThan(500);
  });

  test("text without any sentence end is cut between words and stays within the limit", () => {
    const { short } = spokenForm("word ".repeat(300));
    expect(short.length).toBeLessThanOrEqual(500);
    expect(short).toEndWith("word. The rest is in the text.");
  });

  test("credentials are not read out", () => {
    const key = `sk-ant-api03-${"A1b2".repeat(20)}`;
    expect(spokenForm(`Your key is ${key} now.`).full).not.toContain("A1b2A1b2");
  });

  test("nothing readable gives empty strings", () => {
    expect(spokenForm("# Title\n\n| a | b |\n|---|---|\n\n```\ncode\n```")).toMatchObject({ short: "", full: "", cut: false });
  });
});
