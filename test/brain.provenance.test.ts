import { describe, expect, test } from "bun:test";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { claudeDir } from "../src/app.paths.ts";
import { globalFile, mutateGlobal, readGlobal, upgradedGlobal } from "../src/brain/brain.global.store.ts";
import { summaryFor } from "../src/brain/brain.inject.ts";
import { addNote, editNote } from "../src/brain/brain.memory.ts";
import { PROFILE_CANDIDATE_TTL_MS, type GlobalBrain } from "../src/brain/brain.memory.types.ts";
import { findOwnerWords, ownerSources, ownerText, PROVENANCE_MIN_CHARS } from "../src/brain/brain.provenance.ts";
import { emptyBrain } from "../src/brain/brain.types.ts";
import { openTasksDb, tasksDir } from "../src/tasks/tasks.db.ts";
import { capture } from "../src/tasks/tasks.inbox.ts";
import type { InboxChannel } from "../src/tasks/tasks.types.ts";
import { useTempHome } from "./test.home.ts";

useTempHome();
const MGR = "manager:11111111-2222-4333-8444-555555555555"; // test-only
const NOW = "2026-12-01T00:00:00.000Z";
const OWNER_SAID = "Jangan buat system yang nantinya bisa menyalahkanku karena aku lalai";
/** The summary as a hook builds it (global notes as stored) and as the host builds it (legacy notes upgraded on read). */
const inject = () => summaryFor(emptyBrain(), { source: "startup", path: "/b.md", now: Date.parse(NOW) });
const injectUpgraded = () => summaryFor(emptyBrain(), { source: "startup", path: "/b.md", now: Date.parse(NOW), global: upgradedGlobal() });
const manager = (text: string, evidence?: string, now = NOW) => addNote({ scope: "global", text, actor: MGR, now: new Date(now), ...(evidence ? { evidence } : {}) });

/** Files owner messages in the task inbox as the host does; returns their inbox ids. */
function inbox(texts: string[], channel: InboxChannel = "telegram"): number[] {
  const db = openTasksDb(join(tasksDir(), "tasks.db"));
  try {
    return texts.map((text, i) => capture(db, { managerId: "m1", project: "p", cwd: "/p", uuid: `u${channel}${i}`, text, channel }, Date.parse(NOW)).id!);
  } finally {
    db.close();
  }
}

function rules(name: string, text: string): void {
  mkdirSync(claudeDir(), { recursive: true });
  writeFileSync(join(claudeDir(), name), text);
}

const rawFile = () => JSON.parse(readFileSync(globalFile(), "utf8")) as GlobalBrain;

describe("provenance: matching the owner's words", () => {
  test("normalised text: case, quotes and whitespace do not matter; a short or absent quote is no match", () => {
    expect(ownerText(`  “Keep  IT\n'short' ”`)).toBe("keep it short");
    const sources = [{ ref: "inbox#3", text: ownerText(OWNER_SAID) }];
    expect(findOwnerWords(`"jangan buat   SYSTEM yang nantinya"`, sources)).toBe("inbox#3");
    expect(findOwnerWords("jangan buat", sources)).toBeNull(); // under PROVENANCE_MIN_CHARS
    expect("jangan buat".length).toBeLessThan(PROVENANCE_MIN_CHARS);
    expect(findOwnerWords("the owner never said this at all", sources)).toBeNull();
  });

  test("sources: web and Telegram inbox rows, CLAUDE.md and CLAUDE.full-*.md; backfill rows and other files are left out", () => {
    const [web] = inbox(["Please always write the tests first"], "web");
    inbox(["A backfilled line that is not trusted"], "backfill");
    rules("CLAUDE.md", "Rule one");
    rules("CLAUDE.full-2026-12-18.md", "Rule two");
    rules("NOTES.md", "Rule three");
    const { sources, skipped } = ownerSources();
    expect(skipped).toEqual([]);
    expect(sources.map((s) => s.ref).sort()).toEqual(["CLAUDE.full-2026-12-18.md", "CLAUDE.md", `inbox#${web}`].sort());
  });
});

describe("provenance: a manager's global add", () => {
  test("evidence found in the owner's inbox activates the note at once, approved via owner-words, and it is injected as verified", async () => {
    const [id] = inbox([OWNER_SAID]);
    const r = await manager("Never make the owner the bottleneck for approvals", "jangan buat system yang nantinya bisa menyalahkanku");
    expect(r.pending).toBeUndefined();
    expect(r.saved).toContain(`inbox#${id}`);
    const b = readGlobal().brain;
    expect(b.candidates).toEqual([]);
    expect(b.items).toMatchObject([{ text: "Never make the owner the bottleneck for approvals", approval: { by: "owner", via: "owner-words", source: `inbox#${id}`, at: NOW } }]);
    expect(inject()).toContain("- Never make the owner the bottleneck for approvals\n");
  });

  test("evidence found in CLAUDE.full-*.md activates; evidence not found stays a candidate (manager inference)", async () => {
    rules("CLAUDE.full-2026-12-18.md", "## Kerja\n- Fitur baru di branch baru, dengan test.\n");
    await manager("Start every feature on a new branch", "Fitur baru di branch baru");
    expect(readGlobal().brain.items[0]!.approval).toMatchObject({ via: "owner-words", source: "CLAUDE.full-2026-12-18.md" });
    const miss = await manager("Prefer tabs everywhere", "the owner seemed to like tabs");
    expect(miss.pending).toBe(true);
    expect(readGlobal().brain.candidates).toMatchObject([{ text: "Prefer tabs everywhere", evidence: "the owner seemed to like tabs" }]);
  });

  test("a backfill inbox row is not the owner's words", async () => {
    inbox([OWNER_SAID], "backfill");
    expect((await manager("Never make the owner the bottleneck", OWNER_SAID)).pending).toBe(true);
  });

  test("a conflict still activates, and the conflicting note is listed on it", async () => {
    await addNote({ scope: "global", text: "Run the dev server on port 3000 for every project", actor: "owner", now: new Date(NOW) });
    rules("CLAUDE.md", "- Run the dev server on port 4000 for every project.");
    const r = await manager("Run the dev server on port 4000 for every project", "dev server on port 4000");
    expect(r.pending).toBeUndefined();
    const b = readGlobal().brain;
    expect(b.items).toHaveLength(2);
    expect(b.items[1]).toMatchObject({ approval: { via: "owner-words" }, conflicts: ["g1"] });
  });

  test("a manager's edit with the owner's words replaces the note at once; the old one is archived and named", async () => {
    await addNote({ scope: "global", text: "Answer in English", actor: "owner", now: new Date(NOW) });
    inbox(["Mulai sekarang balas aku dalam bahasa Indonesia ya"]);
    const n = await editNote("global", "g1", "Answer the owner in Indonesian", MGR, undefined, new Date(NOW), undefined, "balas aku dalam bahasa Indonesia");
    const b = readGlobal().brain;
    expect(b.items).toMatchObject([{ id: n.id, text: "Answer the owner in Indonesian", replaces: "g1", approval: { via: "owner-words" } }]);
    expect(b.archived).toMatchObject([{ id: "g1", text: "Answer in English" }]);
    expect(b.candidates).toEqual([]);
  });

  test("secrets and personal data are refused even when the evidence is the owner's words", async () => {
    rules("CLAUDE.md", "Deploy key is token=abcdef123456789 and mail me at jane.doe@example.com always");
    await expect(manager("Use token=abcdef123456789 to deploy", "deploy key is")).rejects.toThrow("refused");
    await expect(manager("Mail the owner about releases", "mail me at jane.doe@example.com always")).rejects.toThrow("refused");
    expect(readGlobal().brain).toMatchObject({ items: [], candidates: [] });
  });
});

describe("provenance: candidates expire and never block", () => {
  const later = new Date(Date.parse(NOW) + PROFILE_CANDIDATE_TTL_MS + 60_000).toISOString();

  test("a candidate undecided for 14 days reads as expired, and is moved to expired by the next write", async () => {
    await manager("Prefer small pull requests");
    expect(readGlobal(new Date(NOW)).brain.candidates).toHaveLength(1);
    const view = readGlobal(new Date(later)).brain;
    expect(view.candidates).toEqual([]);
    expect(view.expired).toMatchObject([{ id: "g1", expiredAt: later }]);
    expect(rawFile().candidates).toHaveLength(1); // a read changes nothing on disk
    await manager("Prefer short commit titles", undefined, later);
    expect(rawFile().candidates.map((c) => c.text)).toEqual(["Prefer short commit titles"]);
    expect(rawFile().expired).toMatchObject([{ id: "g1", text: "Prefer small pull requests", expiredAt: later }]);
  });

  test("one day short of the TTL it still waits", async () => {
    await manager("Prefer small pull requests");
    const before = new Date(Date.parse(NOW) + PROFILE_CANDIDATE_TTL_MS - 86_400_000);
    expect(readGlobal(before).brain.candidates).toHaveLength(1);
  });
});

describe("provenance: legacy notes", () => {
  const legacy = (notes: [string, string?][]) => mutateGlobal((b) => {
    for (const [text, evidence] of notes) b.items.push({ id: `g${++b.seq}`, text, scope: "global", pinned: false, createdAt: NOW, source: { by: MGR }, uses: 0, ...(evidence ? { evidence } : {}) });
  });

  test("a legacy note whose text or evidence is the owner's words becomes owner-approved; the next write stores it", async () => {
    rules("CLAUDE.md", "- Balas owner dalam bahasa owner (Indonesia), singkat.");
    await legacy([["Balas owner dalam bahasa owner"], ["Reply briefly", "bahasa owner (Indonesia), singkat"], ["Prefer dark mode"]]);
    const items = readGlobal().brain.items;
    expect(items.map((i) => [i.id, i.approval?.by, i.approval?.via, i.approval?.source])).toEqual([
      ["g1", "owner", "owner-words", "CLAUDE.md"], ["g2", "owner", "owner-words", "CLAUDE.md"], ["g3", "legacy", "migration", undefined],
    ]);
    expect(injectUpgraded()).toContain("- Prefer dark mode (unverified)");
    expect(injectUpgraded()).toContain("- Balas owner dalam bahasa owner\n");
    // A hook reads the global notes as stored (it must not load the owner-words lookup, which opens sqlite): not yet upgraded.
    expect(inject()).toContain("- Balas owner dalam bahasa owner (unverified)");
    expect(rawFile().items[0]!.approval).toBeUndefined();
    await mutateGlobal(() => undefined);
    expect(rawFile().items.map((i) => i.approval?.via ?? null)).toEqual(["owner-words", "owner-words", null]);
    expect(inject()).toContain("- Balas owner dalam bahasa owner\n"); // once stored, the hook sees it as approved
  });
});

describe("provenance: pending candidates upgrade on load", () => {
  test("a candidate whose evidence is found later activates on load (text alone does not count); not-found stays pending", async () => {
    // Filed in one write by an older manager build; a second write would index the owner's words (cached for PROVENANCE_CACHE_MS) too early.
    await mutateGlobal((b) => {
      for (const [text, evidence] of [["Start every feature on a new branch", "Fitur baru di branch baru"], ["Prefer tabs everywhere", "the owner seemed to like tabs"], ["Ship small pull requests only"]] as [string, string?][]) {
        b.candidates.push({ id: `g${++b.seq}`, text, scope: "global", pinned: false, createdAt: NOW, source: { by: MGR }, uses: 0, ...(evidence ? { evidence } : {}) });
      }
    });
    expect(rawFile().items).toEqual([]);
    rules("CLAUDE.full-2026-12-18.md", "## Kerja\n- Fitur baru di branch baru, dengan test.\n- Ship small pull requests only.\n");
    const b = readGlobal().brain;
    expect(b.items).toMatchObject([{ text: "Start every feature on a new branch", evidence: "Fitur baru di branch baru", approval: { by: "owner", via: "owner-words", source: "CLAUDE.full-2026-12-18.md" } }]);
    expect(b.candidates.map((c) => c.text)).toEqual(["Prefer tabs everywhere", "Ship small pull requests only"]);
    expect(rawFile().candidates).toHaveLength(3); // a read changes nothing on disk
    await mutateGlobal(() => undefined);
    expect(rawFile()).toMatchObject({ items: [{ approval: { via: "owner-words" } }], candidates: [{}, {}] });
  });

  test("an owner message that arrives after the proposal activates it too, and what it replaces is archived", async () => {
    await addNote({ scope: "global", text: "Answer in English", actor: "owner", now: new Date(NOW) });
    await editNote("global", "g1", "Answer the owner in Indonesian", MGR, undefined, new Date(NOW), undefined, "balas aku dalam bahasa Indonesia");
    expect(rawFile()).toMatchObject({ items: [{ id: "g1" }], candidates: [{ replaces: "g1" }] });
    inbox(["Mulai sekarang balas aku dalam bahasa Indonesia ya"]);
    const b = readGlobal().brain;
    expect(b.candidates).toEqual([]);
    expect(b.items).toMatchObject([{ text: "Answer the owner in Indonesian", replaces: "g1", approval: { via: "owner-words" } }]);
    expect(b.archived).toMatchObject([{ id: "g1", text: "Answer in English" }]);
  });

  test("a candidate holding personal data stays pending even when its evidence is the owner's words", async () => {
    await mutateGlobal((b) => {
      b.seq = 1;
      b.candidates.push({ id: "g1", text: "Mail the owner about releases", scope: "global", pinned: false, createdAt: NOW, source: { by: MGR }, uses: 0, evidence: "mail me at jane.doe@example.com always" });
    });
    rules("CLAUDE.md", "mail me at jane.doe@example.com always");
    const b = readGlobal().brain;
    expect(b.items).toEqual([]);
    expect(b.candidates).toHaveLength(1);
  });
});
