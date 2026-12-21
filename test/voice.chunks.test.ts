import { describe, expect, test } from "bun:test";
import { createChunker } from "../src/voice/voice.chunks.ts";

const run = (parts: string[], o = {}) => {
  const c = createChunker(o);
  return [...parts.flatMap((p) => c.push(p)), ...c.flush()];
};

describe("createChunker", () => {
  test("the first chunk goes out at the first sentence end with 12+ characters", () => {
    const c = createChunker();
    expect(c.push("Oke. ")).toEqual([]); // 4 characters: too short alone
    expect(c.push("Saya cek dulu ya. Lalu")).toEqual(["Oke. Saya cek dulu ya."]);
    expect(c.flush()).toEqual(["Lalu"]);
  });

  test("later sentences merge until about 80 characters", () => {
    const s = "Ini kalimat kedua yang cukup panjang.";
    const out = run(["Halo, ini kalimat pertama. ", `${s} `, `${s} `, `${s} `, `${s} `]);
    expect(out[0]).toBe("Halo, ini kalimat pertama.");
    expect(out[1]).toBe(`${s} ${s} ${s}`); // 37+1+37+1+37 >= 80
    expect(out[2]).toBe(s);
  });

  test("a sentence is spoken only once the space after its mark arrives, so 3.5 stays whole", () => {
    const c = createChunker();
    expect(c.push("Versi 3.5 sudah rilis.")).toEqual([]);
    expect(c.push(" Berikut")).toEqual(["Versi 3.5 sudah rilis."]);
  });

  test("Indonesian punctuation and abbreviations: dll. does not end a sentence", () => {
    const out = run(["Kita pakai sapu, pel, dll. untuk bersih-bersih rumah. Selesai! Benarkah? Ya."]);
    expect(out).toEqual(["Kita pakai sapu, pel, dll. untuk bersih-bersih rumah.", "Selesai! Benarkah? Ya."]);
  });

  test("a sentence with no end mark is cut at the last comma or space past max, never inside a word", () => {
    const words = Array.from({ length: 60 }, (_, i) => `kata${i}`).join(" ");
    const out = run([words], { max: 100 });
    expect(out.length).toBeGreaterThan(2);
    for (const c of out) expect(c.length).toBeLessThanOrEqual(100);
    expect(out.join(" ")).toBe(words);
    const withComma = run([`${"a".repeat(40)}, ${"b".repeat(30)} ${"c".repeat(60)}`], { max: 100 });
    expect(withComma[0]).toBe(`${"a".repeat(40)},`);
  });

  test("a long streamed run is cut while it streams, before the sentence ends", () => {
    const c = createChunker({ max: 50 });
    const got = c.push("satu dua tiga empat lima enam tujuh delapan sembilan sepuluh sebelas dua belas");
    expect(got.length).toBeGreaterThan(0);
    expect(got[0]!.length).toBeLessThanOrEqual(50);
  });

  test("fenced code is dropped, also when the fence arrives in pieces", () => {
    const out = run(["Ini perubahannya. Kode:\n``", "`ts\nconst a = 1. ", "Not speech.\n```\nSudah ", "selesai semuanya."]);
    expect(out.join(" ")).toBe("Ini perubahannya. Kode: Sudah selesai semuanya.");
  });

  test("table lines are dropped, even when they arrive in pieces", () => {
    const out = run(["Hasilnya begini.\n| a | b. c ", "|\n|---|---|\n| 1 | 2 |\nSelesai ya."]);
    expect(out.join(" ")).toBe("Hasilnya begini. Selesai ya.");
  });

  test("a line end closes a sentence (a list), and flush returns the unfinished line", () => {
    const out = run(["- Satu langkah awal\n- Dua langkah akhir\nsisa tanpa titik"], { firstMin: 5 });
    expect(out.join("|")).toBe("- Satu langkah awal|- Dua langkah akhir sisa tanpa titik");
  });

  test("flush resets: the next reply starts with a short first chunk again", () => {
    const c = createChunker();
    c.push("Kalimat panjang satu. ");
    c.flush();
    expect(c.push("Halo dunia ya. x")).toEqual(["Halo dunia ya."]);
  });

  test("the first chunk ends at a comma, semicolon or colon once it has 24+ characters; later chunks do not", () => {
    const c = createChunker();
    expect(c.push("Oke, ")).toEqual([]); // 4 characters: too short
    expect(c.push("saya sudah cek semua berkasnya, lalu")).toEqual(["Oke, saya sudah cek semua berkasnya,"]);
    expect(c.push(" saya lihat hasilnya, dan semuanya aman")).toEqual([]);
    expect(c.flush()).toEqual(["lalu saya lihat hasilnya, dan semuanya aman"]);
    expect(createChunker().push("Hasil pengecekan terakhir; semua aman")).toEqual(["Hasil pengecekan terakhir;"]);
    expect(createChunker().push("Yang perlu kamu tahu sekarang: ini")).toEqual(["Yang perlu kamu tahu sekarang:"]);
  });

  test("a sentence end that comes first still wins, and a mark with no space after it is not a cut", () => {
    const c = createChunker();
    expect(c.push("Sudah saya cek semuanya. Lalu, kalau mau lanjut, bilang")).toEqual(["Sudah saya cek semuanya."]);
    expect(createChunker().push("Totalnya Rp 1,500 untuk semua berkas di folder itu")).toEqual([]);
  });

  test("empty and symbol-only pieces give nothing", () => {
    expect(run(["", "  \n", "...", "\n"])).toEqual([]);
  });
});
