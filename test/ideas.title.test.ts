import { describe, expect, test } from "bun:test";
import { IDEA_TITLE_MAX, ideaTitle, saysMore } from "../src/ideas/ideas.title.ts";

describe("ideaTitle", () => {
  test.each([
    ["pada bagian ide harusnya bisa diberikan title otomatis yang mudah dikenali daripada hanya 'Ide · 1', lalu saat edit tidak bisa menambah gambar, harusnya bisa, namanya juga edit",
      "Ide: title otomatis yang mudah dikenali"],
    ["pada bagian ide harunya bisa diberikan title otomatis yang mudah dikenali daripada hanya ide 1 , lalu saat edit tidak bisa menambah gambar", "Ide: title otomatis yang mudah dikenali"],
    ["lalu di widget card aku melihat beberapa menggunakan tombol yang besar menurutku itu kurang sesuai", "Widget card: beberapa menggunakan tombol yang besar"],
    ["pada koneksi yang di pause harusnya diberikan penanda pembeda yang mudah dikenali , dari background", "Pada koneksi yang di pause harusnya diberikan penanda…"],
    ["on the reports page, please add a dark mode so that nights are easier", "Reports page: add a dark mode"],
    ["di halaman utama ada tiga kartu yang sama", "Di halaman utama ada tiga kartu yang sama"],
    ["tambahkan filter pada daftar laporan bulanan milik semua divisi kantor yang lama", "Tambahkan filter pada daftar laporan bulanan milik semua…"],
    ["tampilkan ringkasan biaya untuk supaya mudah dibaca", "Tampilkan ringkasan biaya"],
    ["[Gambar 1] menurutku tombol simpan terlalu kecil di hp, tapi ini bisa dibesarkan", "Tombol simpan terlalu kecil di hp"],
    ["jujur, bagaimana agar notifikasi tidak terlalu ramai karena saya jadi terganggu", "Notifikasi tidak terlalu ramai"],
    ["tolong tambahkan mode gelap untuk halaman laporan", "Tambahkan mode gelap untuk halaman laporan"],
    ["saya mau daftar tugas bisa diurutkan lalu bisa difilter", "Daftar tugas bisa diurutkan"],
    ["coba cek lagi", "Coba cek lagi"],
    ["please add a dark mode to the reports page. It hurts at night.", "Add a dark mode to the reports page"],
    ["I think maybe we should cache the agent list because it loads slowly", "Cache the agent list"],
    ["can you rename the Save button, but keep the shortcut", "Rename the Save button"],
    ["Wow.\nThe sidebar jumps when a chat gets busy", "The sidebar jumps when a chat gets busy"],
    ["## Rencana\n- [ ] ekspor laporan ke **PDF** setiap minggu", "Ekspor laporan ke PDF setiap minggu"],
    ["> quoted line from before\n1. move the usage chart to the top", "Move the usage chart to the top"],
    ["fix login", "Fix login"],
    ["soal warna tombol di halaman utama", "Soal warna tombol di halaman utama"],
    ["[Image 1] [Image 2]", ""],
    ["", ""],
    ["ide ringkas\n\n[Owner is pointing at: button \"Save\" on /x (ref b1)]", "Ide ringkas"],
  ])("%j", (text, title) => {
    expect(ideaTitle(text)).toBe(title);
  });

  test("a long run of words is cut at a word, never over the limit", () => {
    const title = ideaTitle("alpha ".repeat(40));
    expect(title).toEndWith("alpha…");
    expect(title.length).toBeLessThanOrEqual(IDEA_TITLE_MAX + 1);
    expect(ideaTitle("x".repeat(200))).toHaveLength(IDEA_TITLE_MAX);
  });

  test("the text is shown under the title only when it says more", () => {
    expect(saysMore("fix login", ideaTitle("fix login"))).toBe(false);
    expect(saysMore("[Gambar 1] fix login.", "Fix login")).toBe(false);
    expect(saysMore("fix the login, it loops", ideaTitle("fix the login, it loops"))).toBe(true);
  });
});
