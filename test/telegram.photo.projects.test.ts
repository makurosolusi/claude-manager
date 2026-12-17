import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { knownFolders } from "../src/claude/claude.projects.ts";
import { openDb } from "../src/db/db.schema.ts";
import { hostProjects } from "../src/host/host.projects.ts";
import type { ManagerRecord } from "../src/host/host.types.ts";
import { openTasksDb } from "../src/tasks/tasks.db.ts";
import { createTgApi } from "../src/telegram/telegram.api.ts";
import { TELEGRAM_DEFAULTS } from "../src/telegram/telegram.config.ts";
import type { PhotoDeps } from "../src/telegram/telegram.contracts.ts";
import { createPhotos } from "../src/telegram/telegram.photo.ts";
import { createRedactor } from "../src/telegram/telegram.redact.ts";
import { startFakeTelegram, type FakeTelegram } from "./telegram.fake.ts";
import { useTempHome } from "./test.home.ts";

// The host-side telegram.photo handler against the real stores: the project folders come from data.db (the `sessions`
// table the files API reads), not from tasks.db, which has no such table (the "no such table: sessions" send failure).

const ctx = useTempHome();
const CHAT = 4242; // test-only
const PNG = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 7, 7]); // test-only
const MANAGER = { id: "m-1", sessionId: "s-1", name: "Main" } as ManagerRecord; // test-only

let fake: FakeTelegram, proj: string, logs: string[];
beforeEach(() => {
  fake = startFakeTelegram();
  logs = [];
  mkdirSync(join(ctx.home, "work", "proj"), { recursive: true });
  proj = join(ctx.home, "work", "proj"); // not realpath'd: the session cwd is recorded as the manager saw it, under HOME
  writeFileSync(join(proj, "p.png"), PNG);
  const db = openDb();
  db.run("INSERT INTO sessions (id, project_cwd, first_ts, last_ts) VALUES ('s1', ?, 1, 2)", [proj]);
  db.close();
});
afterEach(() => fake.stop());

function photos(projects: PhotoDeps["projects"]) {
  const api = createTgApi(fake.token, fake.url);
  return createPhotos({
    settings: () => ({ ...TELEGRAM_DEFAULTS, screenshots: "send", screenshotDirs: [] }), owner: () => ({ userId: 7, chatId: CHAT, name: "Owner", username: null, pairedAt: 0 }),
    api: () => api, redact: createRedactor(() => []), push: () => true, issue: () => "n1", managers: () => [MANAGER], nameOf: () => "Main",
    quiet: () => false, now: () => Date.parse("2026-12-14T10:00:00Z"), log: (l) => logs.push(l), appDir: join(ctx.home, "app"), home: ctx.home, projects,
  });
}
const send = (p: ReturnType<typeof photos>, path: string) => (p.handlers["telegram.photo"] as (a: unknown, c: unknown) => Promise<any>)({ managerId: "m-1", path }, {});

describe("telegram.photo project folders from the host stores", () => {
  test("tasks.db has no sessions table, so it cannot be the source of the project list", () => {
    const tasks = openTasksDb();
    expect(() => knownFolders(tasks)).toThrow("no such table: sessions");
    tasks.close();
  });

  test("hostProjects reads data.db and a screenshot in a registered project is sent", async () => {
    const host = hostProjects();
    expect(host.folders()).toContain(proj);
    expect(await send(photos(host.folders), join(proj, "p.png"))).toMatchObject({ status: "sent", as: "photo" });
    expect(fake.callsTo("sendPhoto")).toHaveLength(1);
    host.dispose();
  });

  test("a project list that throws is logged once and the other default folders still send", async () => {
    const shots = join(ctx.home, "app", "screenshots");
    mkdirSync(shots, { recursive: true });
    writeFileSync(join(shots, "s.png"), PNG);
    const p = photos(() => { throw new Error("no such table: sessions"); });
    expect(await send(p, join(shots, "s.png"))).toMatchObject({ status: "sent" });
    expect(logs.filter((l) => l.includes("project folders skipped"))).toHaveLength(1);
    expect(logs.join("\n")).toContain("no such table: sessions");
  });
});
