import { describe, expect, test } from "bun:test";
import { acceptAnswer, asksIn, plainText, rewords, sameQuestion, typedAnswer } from "../src/tasks/questions.detect.ts";

const texts = (reply: string) => asksIn(reply).map((a) => a.text);

describe("asksIn: a question left in a reply", () => {
  test("Indonesian: the last paragraph, with the advice", () => {
    expect(asksIn("Selesai. Folder lama sudah dipindah.\n\nBoleh saya hapus arsip lama? Saran saya: ya, sudah ada cadangan.")).toEqual([
      { text: "Boleh saya hapus arsip lama?", recommend: "ya, sudah ada cadangan" },
    ]);
    expect(texts("Beres.\n\nApakah saya lanjut ke halaman Tasks?")).toEqual(["Apakah saya lanjut ke halaman Tasks?"]);
    expect(texts("Beres.\n\nMau saya rapikan sekalian?")).toEqual(["Mau saya rapikan sekalian?"]);
  });

  test("English: the three phrases, with the advice", () => {
    expect(asksIn("Done.\n\nMay I remove the old folder? My advice: yes.")).toEqual([{ text: "May I remove the old folder?", recommend: "yes" }]);
    expect(texts("Done.\n\nShall I release version 3.32 today?")).toEqual(["Shall I release version 3.32 today?"]);
    expect(texts("Done.\n\nDo you want me to merge it?")).toEqual(["Do you want me to merge it?"]);
  });

  test("advice after a blank line, before the question, or in bold", () => {
    expect(asksIn("Boleh saya hapus cadangan?\n\n**Saran saya:** tunggu seminggu.")).toEqual([{ text: "Boleh saya hapus cadangan?", recommend: "tunggu seminggu" }]);
    expect(asksIn("Menunggu Bapak:\n1. Boleh saya hapus cadangan (saran saya: ya)?")).toEqual([{ text: "Boleh saya hapus cadangan?", recommend: "ya" }]);
    expect(asksIn("Saran saya: ya. Boleh saya hapus cadangan?")).toEqual([{ text: "Boleh saya hapus cadangan?", recommend: "ya" }]);
  });

  test("a closing technical line does not hide the question", () => {
    expect(texts("Beres.\n\nBoleh saya hapus arsip lama?\n\nDetail teknis: `bun test` 12 lulus.")).toEqual(["Boleh saya hapus arsip lama?"]);
  });

  test.each(["## Masih menunggu Bapak", "**Menunggu Bapak:**", "Waiting on you:", "Menunggu keputusan Bapak (2):", "### Still waiting for your answer"])("items under the heading %s", (h) => {
    expect(asksIn(`Kabar hari ini.\n\n${h}\n\n1. **Nama domain** untuk halaman baru. Saran saya: yang pendek.\n   - catatan: dua sudah dicek\n2. Rilis versi 3.32\n\n## Berikutnya\n- memeriksa cadangan`)).toEqual([
      { text: "Nama domain untuk halaman baru.", recommend: "yang pendek" },
      { text: "Rilis versi 3.32" },
    ]);
  });

  test("one item on the heading's own line, and one plain paragraph below it", () => {
    expect(texts("Menunggu Bapak: boleh saya rilis versi 3.32?")).toEqual(["boleh saya rilis versi 3.32?"]);
    expect(texts("Waiting on you:\nThe name of the new domain.\n\nThe rest is done.")).toEqual(["The name of the new domain."]);
  });

  test("a question in a list item and in the last paragraph is one question", () => {
    expect(texts("Menunggu Bapak:\n- Boleh saya hapus arsip lama?\n\nBoleh saya hapus arsip lama itu?")).toHaveLength(1);
  });

  test("at most five", () => {
    expect(texts(`Menunggu Bapak:\n${["domain", "warna", "logo", "harga", "bahasa", "tanggal"].map((w) => `- Pilih ${w}`).join("\n")}`)).toHaveLength(5);
  });

  test("a name in code or quotes stays readable in the question", () => {
    expect(texts('Boleh saya hapus `old.ts` dan "arsip lama"?')).toEqual(['Boleh saya hapus old.ts dan "arsip lama"?']);
  });
});

describe("asksIn: no false alarm", () => {
  test.each([
    ["nothing to do (id)", "Selesai. Tidak ada yang perlu Bapak lakukan."],
    ["nothing to do (en)", "Done. Nothing needed from you."],
    ["an empty heading", "Menunggu Bapak: tidak ada."],
    ["an empty heading with a list", "## Waiting on you\n- Nothing needed from you."],
    ["a heading that says nobody waits", "Tidak ada yang menunggu Bapak:\n- semua beres"],
    ["another heading with Bapak", "Perlu Bapak ketahui:\n- rilis selesai pagi ini"],
    ["a done item", "Menunggu Bapak:\n- [x] nama domain\n- ~~logo~~\n- ✅ warna"],
    ["a code block", "Isi berkasnya:\n\n```\nBoleh saya hapus arsip?\nMenunggu Bapak:\n- kode\n```"],
    ["an unclosed code block", "Isinya:\n\n```\nMay I delete it?"],
    ["inline code", "Teks tombolnya `Boleh saya hapus arsip?`"],
    ["a quoted block", "Ia menulis:\n\n> Boleh saya hapus arsip?\n> Shall I go on?"],
    ["a quoted sentence", 'Halaman itu sekarang bertuliskan "Boleh saya hapus arsip?"'],
    ["curly quotes", "The page says “May I delete it?”"],
    ["an ordinary question", "Kenapa lambat? Karena berkasnya besar."],
    ["an ordinary last question", "Yang jadi soal: apa penyebabnya?"],
    ["a rhetorical question he answers himself", "Apakah saya menghapus sesuatu? Tidak, semua berkas masih ada."],
    ["the same in English", "Shall I explain why? Because the file was large."],
    ["why and how", "Kenapa boleh saya lewati langkah itu? Aturannya longgar."],
    ["somebody else's question", "Bapak tadi bertanya apakah saya bisa membaca gambar?"],
    ["a table", "| Tombol | Teks |\n|---|---|\n| Hapus | Boleh saya hapus arsip? |"],
    ["not the last paragraph", "Boleh saya hapus arsip?\n\nItu pertanyaan lama; sekarang sudah selesai."],
    ["nothing at all", ""],
  ])("%s", (_, reply) => expect(asksIn(reply)).toEqual([]));

  const report = "ada lima usulan pembaruan pustaka di GitHub. Empat lulus pemeriksaan, satu gagal. Saya masukkan ke laporan, tidak saya sentuh.";
  test.each([
    ["on the heading's line", `Menunggu Bapak: ${report}`],
    ["as a list item", `## Menunggu Bapak\n- ${report}`],
    ["in English", "Waiting on you: five updates are open. I have not touched them."],
    ["what it did not do", "Menunggu Bapak:\n- Lima usulan pembaruan. Sudah saya catat di laporan."],
  ])("a report under the heading is no question: %s", (_, reply) => expect(asksIn(reply)).toEqual([]));

  test.each([
    "Rilis 3.32.0",
    "Izin GitHub",
    "Buka Settings lalu izinkan mikrofon",
    "Saya butuh token baru",
    "Token GitHub: saya tunggu",
    "Saya tidak bisa masuk tanpa token baru",
    "Saya sudah siapkan rilisnya, tinggal Anda setujui",
    "Saya sudah cek. Lanjut rilis?",
    "Saya sudah cek dua pilihan. Saran saya: yang pertama",
    "I need a new token",
    "I cannot sign in without a token",
  ])("stays a question under the heading: %s", (entry) => expect(asksIn(`Menunggu Bapak:\n- ${entry}`)).toHaveLength(1));

  test("a note below a list item does not turn it into a report", () => {
    expect(texts("Menunggu Bapak:\n- Nama domain\n  Saya sudah cek dua.")).toEqual(["Nama domain"]);
  });

  test("a huge reply is read quickly", () => {
    const from = performance.now();
    asksIn(`${"[".repeat(60_000)}\n${"“".repeat(60_000)}\n${"a? ".repeat(30_000)}`);
    expect(performance.now() - from).toBeLessThan(1000);
  });
});

test("plainText drops markdown and keeps the words", () => {
  expect(plainText("## **Rilis** [halaman](https://x.test/a) `3.32` *sekarang*")).toBe("Rilis halaman 3.32 sekarang");
  expect(plainText("- hapus *.ts di src_old_dir")).toBe("hapus *.ts di src_old_dir");
});

describe("sameQuestion", () => {
  test("a reworded question is the same one", () => {
    expect(sameQuestion("Boleh saya hapus arsip lama?", "Hapus arsip lama (3 GB) sekarang?")).toBe(true);
    expect(sameQuestion("May I remove the old folder?", "Do you want me to remove the old folder?")).toBe(true);
  });
  test("only the polite words are shared: two questions", () => {
    expect(sameQuestion("Boleh saya hapus?", "Boleh saya rilis?")).toBe(false);
    expect(sameQuestion("Do you want me to merge it?", "Do you want me to delete it?")).toBe(false);
  });
  test("a word more or another order asks for something else: two questions, either way round", () => {
    for (const [a, b] of [["Hapus folder lama?", "Hapus folder lama dan database produksi?"], ["Hapus arsip?", "Hapus semua arsip?"], ["Boleh saya salin A ke B?", "Boleh saya salin B ke A?"], ["May I do it?", "Shall I do that now?"]] as const) {
      expect([a, sameQuestion(a, b), sameQuestion(b, a)]).toEqual([a, false, false]);
    }
  });
  test("another number or letter: two questions", () => {
    expect(sameQuestion("Boleh saya rilis versi 3.31?", "Boleh saya rilis versi 3.32?")).toBe(false);
    expect(sameQuestion("Boleh saya hapus folder A?", "Boleh saya hapus folder B?")).toBe(false);
  });
});

test("rewords: a closing question in other words than the filed one", () => {
  for (const [said, filed] of [
    ["Satu pertanyaan: boleh saya hapus sisa bahan uji lama di folder sementara, sekitar 6,6 GB?", "Boleh saya hapus sisa bahan uji lama di folder sementara Mac ini, sekitar 6,6 GB?"],
    ["Boleh saya kerjakan?", "Boleh saya buka berbagi alat buatan agent antarproyek?"],
    ["Boleh saya pasang sekarang, Malik?", "Boleh saya pasang versi dengan kartu widget berhalaman di mesin ini sekarang?"],
    ["Boleh saya buat dan masukkan ke versi berikutnya?", "Boleh saya buat pembaruan yang hanya mengunduh bagian yang berubah, dan memasukkannya ke versi berikutnya?"],
    ["Boleh saya mulai dari kartu kerja hidup?", "Boleh saya mulai membuat kartu kerja hidup di chat: satu kartu per permintaan yang berubah sendiri di tempatnya, dari dikerjakan sampai selesai?"],
    ["Boleh saya buatkan panel video di aplikasi Mac dan memasangnya di komputer kantor?", "Supaya video benar-benar menempel di samping chat dalam satu jendela, claude-manager perlu dibuka sebagai aplikasi Mac, bukan di tab Chrome. Boleh saya buatkan dan pasang di komputer kantor?"],
    ["Boleh saya mulai uji kecil di Mac ini?", "Boleh saya mulai uji kecil fitur Desktop di Mac ini? Anda perlu mengeklik dua izin macOS (Aksesibilitas dan Perekaman Layar) untuk satu aplikasi uji."],
  ] as const) expect([said, rewords(said, filed)]).toEqual([said, true]);
});

test("rewords: a different question is never one", () => {
  for (const [said, filed] of [
    ["Boleh saya pasang kedua perbaikan ini di komputer ini?", "Boleh saya hapus 148 salinan aplikasi sisa uji pasang di folder sementara komputer ini?"],
    ["Should I merge?", "Should I delete the old branch after the merge?"],
    ["Boleh saya rilis versi 3.31?", "Boleh saya rilis versi 3.32?"],
    ["Boleh saya hapus salinan uji dan database produksi?", "Boleh saya hapus salinan uji?"],
    ["Boleh saya hapus semua salinan uji lama?", "Boleh saya hapus 148 salinan uji lama?"],
    ["Boleh saya hapus folder A?", "Boleh saya hapus folder B?"],
    ["Boleh saya pasang di komputer ini sekarang?", "Boleh saya hapus 148 salinan aplikasi sisa uji pasang di folder sementara komputer ini (sekitar 15 GB)?"],
    ["", "Boleh saya rilis?"],
    ["?", "Boleh saya rilis?"],
  ] as const) expect([said, rewords(said, filed)]).toEqual([said, false]);
});

describe("typedAnswer", () => {
  const q = (text: string, o: { recommend?: string; options?: string[] } = {}) => ({ text, recommend: o.recommend ?? null, options: o.options ?? [] });
  test("a plain yes or no answers a yes/no question in his own word", () => {
    for (const w of ["ya", "Ya.", "iya pak", "yes", "boleh", "setuju", "tidak", "Nggak", "no", "jangan"]) expect([w, typedAnswer(q("Boleh saya hapus arsip lama?"), w)]).toEqual([w, w]);
  });
  test("a plain yes accepts the recommendation of an open question; a plain no answers nothing", () => {
    const open = q("Warna apa untuk tombol?", { recommend: "biru" });
    expect(typedAnswer(open, "ya")).toBe("biru");
    expect(typedAnswer(open, "tidak")).toBeNull();
    expect(typedAnswer(q("Warna apa untuk tombol?"), "ya")).toBeNull();
    expect(typedAnswer(q("Rilis hari ini atau besok?"), "ya")).toBeNull();
  });
  test("options: the exact option, a yes option, or the recommended one", () => {
    const o = { options: ["Hari ini", "Besok"] };
    expect(typedAnswer(q("Kapan rilis?", o), "besok")).toBe("Besok");
    expect(typedAnswer(q("Kapan rilis?", o), "besok saja ya kalau bisa")).toBeNull();
    expect(typedAnswer(q("Kapan rilis?", o), "ya")).toBeNull();
    expect(typedAnswer(q("Kapan rilis?", { ...o, recommend: "Besok" }), "ya")).toBe("Besok");
    expect(typedAnswer(q("Rilis?", { options: ["Ya, sekarang", "Tidak"], recommend: "Tidak" }), "ya")).toBe("Ya, sekarang");
    expect(typedAnswer(q("Rilis?", { options: ["Ya, sekarang", "Tidak"] }), "tidak")).toBe("Tidak");
  });
  test("anything longer, or a question back, is for the manager", () => {
    for (const w of ["ya?", "ya, tapi besok", "ok", "lanjut", "", "ya tidak", "tidak ada"]) expect([w, typedAnswer(q("Boleh saya hapus arsip lama?"), w)]).toEqual([w, null]);
  });
});

test("acceptAnswer (\"ya semua\"): the recommendation, yes for a yes/no question, null when he must choose", () => {
  expect(acceptAnswer({ text: "Warna apa?", recommend: "biru", options: ["biru", "hijau"] })).toBe("biru");
  expect(acceptAnswer({ text: "Boleh saya hapus?", recommend: null, options: [] })).toBe("yes");
  expect(acceptAnswer({ text: "Hapus?", recommend: null, options: ["satu", "dua"] })).toBeNull();
  expect(acceptAnswer({ text: "Warna apa?", recommend: null, options: [] })).toBeNull();
});
