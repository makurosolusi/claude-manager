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
    expect(c.flush()).toEqual(["Lalu."]);
  });

  test("the second chunk goes out from 40 characters, later sentences merge until about 80", () => {
    const s = "Ini kalimat kedua yang cukup panjang.";
    const out = run(["Halo, ini kalimat pertama. ", `${s} `, `${s} `, `${s} `, `${s} `, `${s} `]);
    expect(out).toEqual(["Halo, ini kalimat pertama.", `${s} ${s}`, `${s} ${s} ${s}`]); // 37+1+37 >= 40, three of them >= 80
  });

  test("the second chunk is not cut at a comma in a sentence under 110 characters: it waits for the end", () => {
    const c = createChunker();
    c.push("Halo, ini kalimat pertama. ");
    expect(c.push("Lalu saya periksa lagi semua berkas lama, satu per satu")).toEqual([]);
    expect(c.push(" sampai selesai. Lalu")).toEqual(["Lalu saya periksa lagi semua berkas lama, satu per satu sampai selesai."]);
  });

  test("the second chunk ends at a comma once the open sentence has 110 characters; the third never does", () => {
    const head = "Lalu saya periksa lagi semua berkas lama,";
    const open = `${head} ${"satu ".repeat(14)}`.padEnd(110, "a");
    const c = createChunker();
    c.push("Halo, ini kalimat pertama. ");
    expect(c.push(open.slice(0, 109))).toEqual([]);
    expect(c.push(open.slice(109))).toEqual([head]);
    expect(c.push(`, dan hasilnya saya catat di sana, ${"lagi ".repeat(20)}`)).toEqual([]);
  });

  test("short sentences still go out as the second chunk from 40 characters at a sentence end", () => {
    const c = createChunker();
    c.push("Halo, ini kalimat pertama. ");
    expect(c.push("Sudah saya cek. ")).toEqual([]);
    expect(c.push("Semua berkasnya aman. Lagi. ")).toEqual(["Sudah saya cek. Semua berkasnya aman. Lagi."]);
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

  test("a cut in a streamed sentence keeps the space before the next delta, so no two words are glued", () => {
    const c = createChunker({ max: 50 });
    const got = [...c.push("satu dua tiga empat lima enam tujuh delapan sembilan sepuluh "), ...c.push("sebelas."), ...c.flush()];
    expect(got.join(" ")).toBe("satu dua tiga empat lima enam tujuh delapan sembilan sepuluh sebelas.");
  });

  test("fenced code is dropped, also when the fence arrives in pieces", () => {
    const out = run(["Ini perubahannya. Kode:\n``", "`ts\nconst a = 1. ", "Not speech.\n```\nSudah ", "selesai semuanya."]);
    expect(out.join(" ")).toBe("Ini perubahannya. Kode: Sudah selesai semuanya.");
  });

  test("a table is read row by row, the header only as names, also streamed one character at a time", () => {
    const read = (text: string) => {
      expect(run([...text]).join(" ")).toBe(run([text]).join(" "));
      return run([...text]).join(" ");
    };
    expect(read("| Nama | Umur |\n|---|---|\n| Budi | 30 |")).toBe("Budi: 30.");
    expect(read("Hasilnya begini.\n| a | b. c |\n|:--|--:|\n| 1 | 2 |\nSelesai ya.")).toBe("Hasilnya begini. 1: 2. Selesai ya.");
    expect(read("| Nama | Umur | Kota |\n|---|---|---|\n| Budi | 30 | Solo |\n| Ani |  | Bogor |\n")).toBe("Budi: Umur 30, Kota Solo. Ani: Kota Bogor.");
    expect(read("| satu | dua |\n\nLalu lanjut.")).toBe("satu, dua. Lalu lanjut.");
    expect(read("| satu | dua |")).toBe("satu, dua.");
    expect(read("```\n| a | b |\n```\n")).toBe("");
    expect(read("| Nama | Catatan | password |\n|--|--|--|\n| Budi | ok | hunter2x |")).toBe("Budi: Catatan ok.");
  });

  test("a line end closes a sentence: a heading, a list item or a short line gets a full stop", () => {
    const both = (text: string) => {
      const whole = run([text]).join(" ");
      expect(run([...text]).join(" ")).toBe(whole);
      return whole;
    };
    expect(both("## Ikon bergerak\nBisa diterapkan.")).toBe("Ikon bergerak. Bisa diterapkan.");
    expect(both("- Pindah halaman: berhenti\n- Sambungan putus")).toBe("Pindah halaman: berhenti. Sambungan putus.");
    expect(both("**Yang belum beres**\n1. satu\nsisa tanpa titik")).toBe("**Yang belum beres**. 1. satu. sisa tanpa titik.");
    expect(both("Ini daftarnya:\nsatu dan dua,\ntiga —\n**Catatan:**\n---\n")).toBe("Ini daftarnya: satu dan dua, tiga — **Catatan:**");
    const long = "Kalimat yang panjangnya lebih dari enam puluh karakter dan belum selesai";
    expect(both(`${long}\nlanjutannya.`)).toBe(`${long} lanjutannya.`);
    expect(both(`- ${long}\n`)).toBe(`${long}.`);
  });

  test("a clause mark inside backticks is no cut", () => {
    expect(createChunker().push("Jalankan perintah ini sekarang `satu, dua` lalu selesai")).toEqual([]);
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
    expect(c.flush()).toEqual(["lalu saya lihat hasilnya, dan semuanya aman"]); // the line is long: no full stop added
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
