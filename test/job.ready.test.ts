import { describe, expect, test } from "bun:test";
import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { checksOf, missingOf, telegramPaired, type ReadyProbe } from "../src/jobs/job.ready.ts";
import { openTelegramDb, telegramDir } from "../src/telegram/telegram.db.ts";
import { createStore } from "../src/telegram/telegram.store.ts";
import { useTempHome } from "./test.home.ts";

const home = useTempHome();
const probe = (over: Partial<ReadyProbe> = {}): ReadyProbe => ({ claude: async () => true, telegram: () => true, folder: () => true, ...over });
const want = (over: Partial<Parameters<typeof checksOf>[0]> = {}) => ({ deliver: "app" as const, needs: [], project: "", ...over });

describe("job.ready", () => {
  test("a plain reminder is only checked for Claude", async () => {
    expect(await checksOf(want(), probe())).toEqual([{ need: "claude", ok: true }]);
  });

  test("web follows Claude; Telegram and the project are listed only when they apply", async () => {
    const all = want({ deliver: "telegram", needs: ["web", "project"], project: "/tmp/work/shop" });
    expect(await checksOf(all, probe())).toEqual([
      { need: "claude", ok: true }, { need: "web", ok: true }, { need: "telegram", ok: true }, { need: "project", ok: true, name: "shop" },
    ]);
    const none = probe({ claude: async () => false, telegram: () => false, folder: () => false });
    expect((await checksOf(all, none)).map((c) => c.ok)).toEqual([false, false, false, false]);
    expect(await missingOf(all, none)).toEqual(["claude", "telegram", "project"]);
    expect(await missingOf(all, probe())).toEqual([]);
  });

  test("a job that needs a project but has none misses it", async () => {
    expect(await missingOf(want({ needs: ["project"] }), probe({ folder: (p) => !!p }))).toEqual(["project"]);
  });

  test("the folder is looked at on disk", async () => {
    const dir = join(home.home, "shop");
    mkdirSync(dir);
    const real = { ...probe(), folder: (await import("../src/jobs/job.ready.ts")).READY_PROBE.folder };
    expect(await missingOf(want({ project: dir }), real)).toEqual([]);
    expect(await missingOf(want({ project: join(dir, "gone") }), real)).toEqual(["project"]);
  });

  test("Telegram is paired only once this computer has an owner chat", () => {
    expect(telegramPaired()).toBe(false);
    mkdirSync(telegramDir(), { recursive: true });
    const db = openTelegramDb();
    const store = createStore({ db, now: Date.now });
    expect(telegramPaired()).toBe(false);
    store.set("ownerUserId", "1"); // test-only ids
    store.set("chatId", "1");
    db.close();
    expect(telegramPaired()).toBe(true);
  });
});
