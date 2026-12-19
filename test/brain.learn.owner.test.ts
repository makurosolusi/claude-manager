import { describe, expect, test } from "bun:test";
import { readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { readGlobal } from "../src/brain/brain.global.store.ts";
import { LEARN_DAILY_CAP, learnFile, readLearn, scanOwnerSignals } from "../src/brain/brain.learn.owner.ts";
import { readBrain } from "../src/brain/brain.store.ts";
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
