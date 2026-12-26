import { describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { lintVoice, ownerLangOf, voiceNudge } from "../src/voice/voice.lint.ts";
import { lastOwnerText } from "../src/voice/voice.owner.ts";
import { ALERT_TEXT_MAX } from "../src/verify/verify.types.ts";

const BEFORE = "- Merged worktree QC9 fixes (sha 916c1983) · Phase 2B next · r-a14ba54f verified · targeted tests 119 pass";
const AFTER_ID = `Perbaikan halaman Aktivitas sudah selesai dan sudah masuk ke aplikasi di laptop ini.
Konteksnya: kemarin kamu minta halaman Aktivitas dirapikan; ini putaran pemeriksaan ke-9 dari daftar itu.
Yang berubah: filter sumber sekarang punya pilihan "Semua", dan baris pengingat tidak terpotong lagi di HP.
Sudah saya cek sendiri: pemeriksaan otomatis untuk bagian ini lulus.
Berikutnya: merapikan menu samping, biasanya 10-25 menit. Belum ada yang perlu kamu lakukan.`;
const AFTER_EN = "The Activity page fixes are done and in the app on this laptop. Context: you asked yesterday for a tidier Activity page; this was the 9th check round. What changed: the source filter has an 'All' option and reminder rows no longer cut off on phones. I checked it myself. Next: tidying the sidebar, usually 10-25 min. Nothing needed from you.";
const OWNER_ID = "Tolong rapikan halaman Aktivitas, yang di HP masih terpotong dan belum bisa dipakai.";

describe("lintVoice: machine-heavy replies fire", () => {
  test("the real before example", () => {
    const f = lintVoice(BEFORE);
    expect(f.fires).toBe(true);
    expect(f.hard).toEqual(expect.arrayContaining(["hash", "report id", "QC round", "phase", "test count"]));
  });
  test.each([
    ["a commit hash", "Sudah selesai, commit 4c81b534 masuk."],
    ["a task id", "Saya kerjakan T-606 sekarang."],
    ["path:line", "Salah ada di src/commands/hook.verify.ts:88 tadi."],
    ["a pass count", "Hasilnya 119 pass dan 0 fail."],
  ])("%s", (_n, text) => expect(lintVoice(text).fires).toBe(true));
  test("three different unexplained jargon terms", () => {
    const f = lintVoice("The worker finished the refactor and the migration is in the branch.");
    expect(f.jargon.length).toBeGreaterThanOrEqual(3);
    expect(f.fires).toBe(true);
  });
});

describe("lintVoice: realistic plain replies stay quiet", () => {
  test("the after examples", () => {
    expect(lintVoice(AFTER_ID, OWNER_ID).fires).toBe(false);
    expect(lintVoice(AFTER_EN, "Please tidy the Activity page, it is cut off on my phone and still not usable.").fires).toBe(false);
  });
  test.each([
    ["short ack", "Siap, saya kerjakan sekarang."],
    ["version number", "Versi 3.28.1 sudah siap dipasang di laptop ini."],
    ["a time range and a date", "Biasanya 10-25 menit, selesai sebelum 20 Desember."],
    ["a price and a heading number", "Biayanya sekitar $5 untuk 3 halaman."],
    ["one jargon word", "Ada satu worker yang sedang memeriksa halaman Aktivitas."],
    ["two jargon words", "Pekerjaan itu sudah merge dan saya cek hasilnya sendiri."],
    ["jargon explained at once", "The branch (a separate working copy), the commit (a saved step) and the diff (the changes) are fine."],
    ["fenced code", "Jalankan ini:\n```\ngit log 4c81b534 T-606 QC9 119 pass\n```\nLalu beri tahu saya hasilnya."],
    ["inline code", "Perintahnya `bun test 119 pass` sudah saya jalankan sendiri."],
    ["quoted line", "> r-a14ba54f verified\nItu kutipan dari laporan lama, belum ada yang berubah."],
  ])("%s", (_n, text) => expect(lintVoice(text).fires).toBe(false));
});

describe("language drift", () => {
  const EN_PROGRESS = "Still working on the Activity page. The source filter is done and now I am checking the reminder rows on the phone, then I will tell you when it is ready.";
  test("English progress to an Indonesian owner fires", () => {
    const f = lintVoice(EN_PROGRESS, OWNER_ID);
    expect(f).toMatchObject({ fires: true, drift: "en" });
    expect(voiceNudge(f)).toContain("owner's language");
  });
  test("Indonesian reply to an English owner fires", () => {
    const reply = "Halaman Aktivitas sudah selesai dan sudah masuk ke aplikasi. Yang berubah: filter sumber punya pilihan Semua, dan baris pengingat tidak terpotong di HP.";
    expect(lintVoice(reply, "Please tidy the Activity page, it is cut off on my phone and not usable.").drift).toBe("id");
  });
  test("guards: short reply, product terms, quoted labels, code, same language, unclear owner", () => {
    expect(lintVoice("Done. The page is ready.", OWNER_ID).drift).toBeNull();
    expect(lintVoice("Sudah saya perbaiki di Settings, Dashboard dan Workspace, tombol Save sekarang bisa dipakai dari HP dan tablet juga.", OWNER_ID).drift).toBeNull();
    expect(lintVoice('Tombol "Save the changes and close this page" sudah ada, dan sekarang bisa dipakai dari HP dan tablet tanpa terpotong lagi.', OWNER_ID).drift).toBeNull();
    expect(lintVoice(`Ini hasilnya:\n\`\`\`\n${EN_PROGRESS}\n\`\`\`\nSudah saya cek dan semua baris sudah terlihat di HP.`, OWNER_ID).drift).toBeNull();
    expect(lintVoice(EN_PROGRESS, "ok lanjut").drift).toBeNull();
    expect(ownerLangOf("ok lanjut")).toBeNull();
    expect(lintVoice(EN_PROGRESS, "Please keep going, and tell me when the page is done.").drift).toBeNull();
  });
});

describe("Indonesian replies after rows the owner never typed", () => {
  const SENTENCES = [
    "Kartu pesan masuk untuk chat antar orang akan ditumpuk rapi bersama kartu pesan yang sudah ada.",
    "Dua pekerjaan hampir selesai, tetapi keduanya belum terpasang di iMac.",
    "Pesan lama yang sejenis di chat ini juga ikut berubah. Kalau masih tampil seperti dulu, muat ulang halamannya sekali.",
    "Sudah digabung dan bersih. Sekarang saya pasang di iMac; pekerjaan yang sedang jalan tidak terputus.",
  ];
  const REPLIES = [...SENTENCES, SENTENCES.join(" ")];
  const NOTE = "The agent has finished and this is the result of the task that was run in the background for you.";
  const user = (content: string, extra: object = {}) => ({ type: "user", message: { role: "user", content }, ...extra });
  const MACHINE: [string, object][] = [
    ["a task notification", user(`<task-notification>${NOTE}</task-notification>`, { origin: { kind: "task-notification" }, promptSource: "system" })],
    ["a host note", user(`[claude-manager] ${NOTE}`, { promptSource: "sdk" })],
    ["hook feedback", user(`Stop hook feedback: ${NOTE}`, { isMeta: true })],
    ["a compaction summary", user(`This session is being continued. ${NOTE}`, { isCompactSummary: true })],
    ["an agent message", user(`Another Claude session sent a message:\n<agent-message from="a1">\n${NOTE}\n</agent-message>`, { promptSource: "sdk" })],
    ["a peer row", user(NOTE, { origin: { kind: "peer" } })],
  ];
  const ownerOf = (rows: object[]) => {
    const dir = mkdtempSync(join(tmpdir(), "cm-voice-"));
    try {
      const path = join(dir, "t.jsonl");
      writeFileSync(path, rows.map((r) => JSON.stringify(r)).join("\n"));
      return lastOwnerText(path);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  };

  test.each(MACHINE)("%s is not the owner's text", (_n, row) => {
    const owner = ownerOf([user(OWNER_ID), row]);
    expect(owner).toBe(OWNER_ID);
    for (const reply of REPLIES) expect(lintVoice(reply, owner).drift).toBeNull();
    expect(lintVoice(AFTER_EN, owner).drift).toBe("en");
  });

  test("no owner row read: no owner text, so no drift", () => {
    const owner = ownerOf(MACHINE.map(([, row]) => row));
    expect(owner).toBe("");
    for (const reply of [...REPLIES, AFTER_EN]) expect(lintVoice(reply, owner).drift).toBeNull();
  });

  test("the configured owner language wins over the owner's last words", () => {
    const englishOwner = "Please keep going, and tell me when the page is done.";
    for (const reply of REPLIES) expect(lintVoice(reply, englishOwner, "id").drift).toBeNull();
    expect(lintVoice(AFTER_EN, "", "id")).toMatchObject({ fires: true, drift: "en" });
  });
});

test("the nudges fit one alert", () => {
  expect(voiceNudge(lintVoice(BEFORE)).length).toBeLessThanOrEqual(ALERT_TEXT_MAX);
  expect(voiceNudge({ fires: true, hard: [], jargon: [], drift: "en", bare: false }).length).toBeLessThanOrEqual(ALERT_TEXT_MAX);
});

test("a picture path with no words of its own fires and says what to write (T-1863)", () => {
  const found = lintVoice("Here it is.\n\n/tmp/shots/a.png\n/tmp/shots/b.png");
  expect(found).toMatchObject({ fires: true, bare: true });
  expect(voiceNudge(found)).toContain("`Title - explanation: path`");
  expect(voiceNudge(found).length).toBeLessThanOrEqual(ALERT_TEXT_MAX);
  expect(lintVoice("Three screens:\n/tmp/a.png\n/tmp/b.png").bare).toBe(true); // one item for two pictures
});

test("a picture with words on its line, a link, or a lead line that lists them does not fire", () => {
  for (const reply of [
    "Report, after - each request has its own block: /tmp/a.png",
    "/tmp/a.png - Report after",
    "![Board view](/tmp/a.png)",
    "Before and after:\n\n- /tmp/a.png\n- /tmp/b.png",
    "The new icon is in /tmp/a.png and it is sharper.",
    "```\n/tmp/a.png\n```",
    "The notes are here.\n/tmp/notes.md",
  ]) expect([reply, lintVoice(reply).bare]).toEqual([reply, false]);
});
