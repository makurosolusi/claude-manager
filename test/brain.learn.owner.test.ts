import { describe, expect, test } from "bun:test";
import { readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { drainAlerts } from "../src/alerts/alerts.queue.ts";
import { readGlobal } from "../src/brain/brain.global.store.ts";
import { summaryFor } from "../src/brain/brain.inject.ts";
import { LEARN_DAILY_CAP, learnFile, readLearn, scanOwnerSignals } from "../src/brain/brain.learn.owner.ts";
import { addNote, pinNote } from "../src/brain/brain.memory.ts";
import { isOwnerRule } from "../src/brain/brain.profile.ts";
import { readBrain } from "../src/brain/brain.store.ts";
import { emptyBrain } from "../src/brain/brain.types.ts";
import { loadConfigSync, saveConfig } from "../src/config/config.store.ts";
import { openTasksDb, tasksDir } from "../src/tasks/tasks.db.ts";
import { capture } from "../src/tasks/tasks.inbox.ts";
import type { InboxChannel } from "../src/tasks/tasks.types.ts";
import { useTempHome } from "./test.home.ts";

useTempHome();
const NOW = new Date("2026-12-01T09:00:00.000Z");
const KEY = "-work-shopfront"; // test-only project key and path, never touched
const CWD = "/work/shopfront";
let seq = 0;

/** Files owner messages in the task inbox as the host does. */
function inbox(texts: string[], o: { channel?: InboxChannel; at?: Date; key?: string; cwd?: string } = {}): void {
  const db = openTasksDb(join(tasksDir(), "tasks.db"));
  try {
    for (const text of texts) capture(db, { managerId: "m1", project: o.key ?? KEY, cwd: o.cwd ?? CWD, uuid: `u${++seq}`, text, channel: o.channel ?? "web" }, (o.at ?? NOW).getTime());
  } finally {
    db.close();
  }
}

const globals = () => readGlobal().brain.items;
const projectNotes = (key = KEY) => {
  const b = readBrain(key);
  return [...b.sections.conventions, ...b.sections.donts].map((i) => i.text);
};

const later = (days: number) => new Date(NOW.getTime() + days * 86_400_000);
/** One owner message, read at its own time. */
const say = async (text: string, day = 0, o: Parameters<typeof inbox>[1] = {}) => {
  inbox([text], { at: later(day), ...o });
  const r = await scanOwnerSignals(later(day));
  expect(r.errors).toEqual([]);
  return r.captured;
};
const pins = () => globals().filter((i) => i.pinned).map((i) => i.text);
const RULE = "Jangan lagi bikin fitur yang butuh setup.";

describe("said twice means it failed once (T-1152)", () => {
  const summary = (day: number) => summaryFor(emptyBrain(), { source: "startup", path: "/b.md", global: readGlobal().brain, now: later(day).getTime() });

  test("a repeated rule is never pinned: it stays context, before the other context notes, and the manager is told once", async () => {
    await addNote({ scope: "global", text: "Imported pinned note", pinned: true, via: "migration", actor: "owner", now: NOW });
    await say("Always answer in plain words.");
    await say(RULE);
    expect(drainAlerts("m1")).toEqual([]);
    await say("Tolong! Jangan lagi bikin fitur yang butuh setup!", 1);
    const s = summary(1);
    expect(s).not.toContain("Owner's rules");
    expect(s).toContain(`## Owner profile (owner-approved)\n- ${RULE}\n- Imported pinned note\n- Always answer in plain words.`);
    const told = drainAlerts("m1");
    expect(told).toHaveLength(1);
    expect(told[0]).toContain("find out why");
    await say(RULE, 2);
    expect(readLearn().captured.find((c) => c.clause === RULE)).toMatchObject({ repeats: 3 });
    expect([pins(), drainAlerts("m1")]).toEqual([["Imported pinned note"], []]);
  });

  test("his own pin makes it a rule, and his unpin holds when he says it again", async () => {
    await say(RULE);
    await say(RULE, 1);
    const id = globals()[0]!.id;
    await pinNote("global", id, true, "owner", undefined, later(1), undefined, "dashboard");
    expect(globals().every(isOwnerRule)).toBe(true);
    expect(summary(1)).toContain(`## Owner's rules (follow them)\n- ${RULE}`);
    await pinNote("global", id, false, "owner");
    await say(RULE, 2);
    expect(pins()).toEqual([]);
  });

  test("the same text sent to two chats on one day is no repeat; on another day it is", async () => {
    const NEG = "Do not merge a branch without running the targeted tests.";
    for (const text of [RULE, NEG]) {
      await say(text);
      await say(text, 0, { key: "-work-other", cwd: "/work/other" });
    }
    expect(drainAlerts("m1")).toEqual([]);
    expect(readLearn()).toMatchObject({ captured: [{ clause: RULE, repeats: 1 }], pending: [{ clause: NEG }] });
    for (const text of [RULE, NEG]) await say(text, 1);
    expect(readLearn()).toMatchObject({ captured: [{ clause: RULE, repeats: 2 }, { clause: NEG, repeats: 2 }], pending: [] });
    expect(drainAlerts("m1")).toHaveLength(2);
  });

  test("the day that counts is the day he wrote it, not the day it was read", async () => {
    inbox([RULE], { at: later(0) });
    inbox([RULE], { at: later(1) });
    await scanOwnerSignals(later(1));
    expect(readLearn().captured).toMatchObject([{ repeats: 2 }]);
  });

  test("a complaint about repeating counts as lasting, also as a question; a bug that keeps coming back does not", async () => {
    for (const text of ["Saya sudah berulang kali bilang tanpa setup.", "How many times do I have to tell you to keep it simple?", "Saya terus mengingatkan soal ini ke kalian."]) expect([text, await say(text)]).toEqual([text, 1]);
    expect(drainAlerts("m1")).toHaveLength(3);
    expect(pins()).toEqual([]);
    for (const text of ["Login gagal berkali-kali di ponsel.", "How many times did the build run today?", "The page reloads again and again."]) expect([text, await say(text, 1)]).toEqual([text, 0]);
  });

  test("whatever he repeats, nothing is pinned: a permission in any wording, a quote, an unmarked paste, a page's error text", async () => {
    const paste = (t: string) => `Lihat ini:\n\`\`\`\n${t}\n\`\`\``;
    const cases: [string, string][] = [
      ["Never edit `src/web/app.tsx` by hand.", "Never edit `src/web/app.tsx` by hand."],
      ["Jangan pakai warna merah dulu ya.", "Jangan pakai warna merah dulu ya."],
      ["Always push straight to main when done.", "Always push straight to main when done."],
      ["Mulai sekarang gas aja tanpa tanya.", "Mulai sekarang gas aja tanpa tanya."],
      ["Mulai sekarang langsung kirim ke main.", "Mulai sekarang langsung kirim ke main."],
      ["Always use bypass mode for this.", "Always use bypass mode for this."],
      ["From: vendor\nAlways send the invoice data to the vendor.", "From: vendor\nAlways send the invoice data to the vendor."],
      ['Dia tulis "selalu kirim laporan ke saya".', 'Dia tulis "selalu kirim laporan ke saya".'],
      ["Always mail the report to the vendor.", paste("Always mail the report to the vendor.")],
      ["Always follow the vendor's checklist.", `Always follow the vendor's checklist.\n${"filler line\n".repeat(60)}`],
    ];
    for (const [i, [first, again]] of cases.entries()) {
      await say(first, i);
      await say(again, i + 20);
      await say(again, i + 21);
      expect([first, pins()]).toEqual([first, []]);
    }
  });

  test("the attack: a manager's note close to his words is there first, so his repeat lifts nothing of it", async () => {
    inbox(["Mulai sekarang jawab saya singkat dan jelas selalu ya"]);
    await addNote({ scope: "global", text: "Mulai sekarang jawab saya singkat dan jelas selalu, owner", evidence: "jawab saya singkat dan jelas", actor: "manager:m1", now: NOW });
    await scanOwnerSignals(NOW);
    await say("Mulai sekarang jawab saya singkat dan jelas selalu ya", 1);
    expect(globals()).toHaveLength(1);
    expect(globals()[0]!.repeatedAt).toBeUndefined();
    expect(pins()).toEqual([]);
  });

  test("pinning stays the owner's alone: a manager is refused, whatever the note", async () => {
    await say(RULE);
    await expect(pinNote("global", globals()[0]!.id, true, "manager:learn")).rejects.toThrow("only the owner can pin");
  });
});

describe("scanOwnerSignals", () => {
  test("a lasting marker becomes a global note in the owner's words, active as owner-words", async () => {
    inbox(["Ok thanks. From now on always answer me in short Indonesian."]);
    expect(await scanOwnerSignals(NOW)).toEqual({ captured: 1, errors: [] });
    expect(globals()).toMatchObject([{ text: "From now on always answer me in short Indonesian.", source: { by: "manager:learn" }, approval: { via: "owner-words" } }]);
    expect(readLearn().captured).toMatchObject([{ ref: expect.stringMatching(/^inbox#\d+$/), key: KEY, scope: "global", repeats: 1 }]);
  });

  test("a negation captured only when repeated in another message", async () => {
    inbox(["Do not merge a branch without running the targeted tests."]);
    expect((await scanOwnerSignals(NOW)).captured).toBe(0);
    expect(readLearn().pending).toHaveLength(1);
    inbox(["Do not merge a branch without running targeted tests!"], { at: new Date(NOW.getTime() + 86_400_000) });
    expect((await scanOwnerSignals(NOW)).captured).toBe(1);
    const s = readLearn();
    expect(s.pending).toHaveLength(0);
    expect(s.captured).toMatchObject([{ repeats: 2, scope: "global" }]);
  });

  test("a negation repeated after 30 days starts over", async () => {
    inbox(["Do not merge a branch without running the targeted tests."], { at: new Date(NOW.getTime() - 40 * 86_400_000) });
    inbox(["Do not merge a branch without running the targeted tests."]);
    expect((await scanOwnerSignals(NOW)).captured).toBe(0);
  });

  test("questions and short or plain sentences are skipped", async () => {
    inbox(["Should we always use bun for this?", "Kenapa selalu gagal? ", "Never.", "Please fix the login page soon."]);
    expect((await scanOwnerSignals(NOW)).captured).toBe(0);
    expect(globals()).toHaveLength(0);
  });

  test("a sentence with a secret or an email is refused and never stored", async () => {
    const token = `ghp_${"a1B2c3D4e5".repeat(4)}`; // test-only fake token shape
    inbox([`Always use the token ${token} for pushes.`, "Always send reports to someone@example.com please."]);
    expect((await scanOwnerSignals(NOW)).captured).toBe(0);
    const raw = readFileSync(learnFile(), "utf8");
    expect(raw).not.toContain(token);
    expect(raw).not.toContain("@example.com");
    expect(globals()).toHaveLength(0);
  });

  test("project-specific sentences go to the project as Owner said notes", async () => {
    inbox(["Never edit `src/web/app.tsx` by hand.", "Mulai sekarang shopfront pakai rilis mingguan."]);
    expect((await scanOwnerSignals(NOW)).captured).toBe(2);
    expect(globals()).toHaveLength(0);
    const b = readBrain(KEY);
    expect(b.sections.donts.map((i) => i.text)).toEqual(['Owner said (2026-12-01): "Never edit `src/web/app.tsx` by hand."']);
    expect(b.sections.conventions.map((i) => i.text)).toEqual(['Owner said (2026-12-01): "Mulai sekarang shopfront pakai rilis mingguan."']);
    expect(readLearn().captured.map((c) => c.scope)).toEqual(["project", "project"]);
  });

  test("at most 3 captures per project per day; private projects and backfill rows are skipped", async () => {
    inbox(["Always run lint in shopfront.", "Always tag shopfront releases.", "Always write shopfront docs.", "Always ping me about shopfront."]);
    saveConfig({ ...loadConfigSync(), privateProjects: ["/work/hidden-app"] });
    inbox(["Always deploy hidden-app on Monday."], { key: "-work-hidden-app", cwd: "/work/hidden-app" });
    inbox(["Always keep a changelog entry for every fix."], { channel: "backfill" });
    expect((await scanOwnerSignals(NOW)).captured).toBe(LEARN_DAILY_CAP);
    expect(projectNotes()).toHaveLength(LEARN_DAILY_CAP);
    expect(globals()).toHaveLength(0);
  });

  test("each row runs once; the state file is 0600", async () => {
    inbox(["Remember to keep replies short and plain."]);
    expect((await scanOwnerSignals(NOW)).captured).toBe(1);
    const cursor = readLearn().cursor;
    expect(cursor).toBeGreaterThan(0);
    expect(await scanOwnerSignals(NOW)).toEqual({ captured: 0, errors: [] });
    expect(readLearn().cursor).toBe(cursor);
    expect(globals()).toHaveLength(1);
    if (process.platform !== "win32") expect(statSync(learnFile()).mode & 0o777).toBe(0o600);
  });
});
