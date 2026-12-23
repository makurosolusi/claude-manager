import { describe, expect, spyOn, test } from "bun:test";
import { existsSync, mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { globalCandidates, readGlobal, readUsage, suggestGlobal, usageFile } from "../src/brain/brain.global.store.ts";
import { budgetUse, layersFor, summaryFor } from "../src/brain/brain.inject.ts";
import { addNote, decideCandidate, editNote, listNotes, moveNote, pinNote, removeNote, searchNotes } from "../src/brain/brain.memory.ts";
import { BRAIN_BUDGET, emptyGlobal, type GlobalBrain, type MemoryItem } from "../src/brain/brain.memory.types.ts";
import { isOwnerRule } from "../src/brain/brain.profile.ts";
import { nearDuplicate } from "../src/brain/brain.score.ts";
import { readBrain } from "../src/brain/brain.store.ts";
import { emptyBrain } from "../src/brain/brain.types.ts";
import { actorFromEnv, brainCommand } from "../src/commands/brain.command.ts";
import { projectKeyOf } from "../src/host/pins.ts";
import { brainTools } from "../src/mcp/mcp.brain.ts";
import { useTempHome } from "./test.home.ts";

useTempHome();
const KEY = "proj-a";
const NOW = Date.parse("2026-11-30T12:00:00Z");
const MANAGER = "11111111-2222-4333-8444-555555555555"; // test-only manager id
const note = (id: string, text: string, over: Partial<MemoryItem> = {}): MemoryItem => ({
  id, text, scope: "global", pinned: false, createdAt: "2026-11-29T00:00:00.000Z", source: { by: "owner" }, uses: 0, ...over,
});
const globalOf = (items: MemoryItem[]): GlobalBrain => ({ ...emptyGlobal(), seq: items.length, items });

describe("global store", () => {
  test("CRUD, with manager attribution, and a near-duplicate merged instead of added", async () => {
    const a = await addNote({ scope: "global", text: "Always run the tests before you report", actor: "owner" });
    expect(a).toMatchObject({ merged: false, item: { id: "g1", scope: "global", source: { by: "owner" }, approval: { by: "owner", via: "cli" }, uses: 0 } });
    const dup = await addNote({ scope: "global", text: "always run the tests, before you report!", actor: `manager:${MANAGER}` });
    expect(dup).toMatchObject({ merged: true, item: { id: "g1" } });
    expect(dup.pending).toBeUndefined();
    expect(nearDuplicate("use bun test for every test run", "use bun test for every single test run")).toBe(true);
    expect(nearDuplicate("use bun test", "never push to main")).toBe(false);
    await editNote("global", "g1", "Run the tests before reporting", "owner");
    await pinNote("global", "g1", true, "owner");
    expect(readGlobal().brain.items).toMatchObject([{ id: "g1", text: "Run the tests before reporting", pinned: true }]);
    expect((await removeNote("global", "g1", "owner")).text).toBe("Run the tests before reporting");
    expect(readGlobal().brain.items).toEqual([]);
    await expect(removeNote("global", "g1", "owner")).rejects.toThrow("no global note g1");
    await expect(addNote({ scope: "global", text: "token=abcdef123456", actor: "owner" })).rejects.toThrow("looks like a secret");
  });

  test("project notes: manager writes are tagged, pins stay owner-only, move goes both ways", async () => {
    const a = await addNote({ scope: "project", key: KEY, text: "Use Bun for scripts", actor: `manager:${MANAGER}` });
    expect(a.item).toMatchObject({ id: "b1", scope: "project", section: "conventions", source: { project: KEY, by: "manager:11111111" } });
    expect((await addNote({ scope: "project", key: KEY, text: "use bun for scripts", actor: "owner" })).merged).toBe(true);
    await expect(pinNote("project", "b1", true, `manager:${MANAGER}`, KEY)).rejects.toThrow("pin is owner-only");
    const moved = await moveNote("project", "b1", "owner", KEY);
    expect(moved).toMatchObject({ scope: "global", text: "Use Bun for scripts" });
    expect(readBrain(KEY).sections.conventions).toEqual([]);
    const back = await moveNote("global", moved.id, "owner", KEY, "donts");
    expect(back).toMatchObject({ scope: "project", section: "donts" });
    expect(listNotes({ key: KEY }).map((n) => n.scope)).toEqual(["project"]);
  });

  test("search needs every word, includes both layers and records a use", async () => {
    await addNote({ scope: "global", text: "Never force push a shared branch", actor: "owner" });
    await addNote({ scope: "project", key: KEY, text: "Force push only your own feature branch", actor: "owner" });
    const hits = await searchNotes("force BRANCH", { key: KEY }, new Date(NOW));
    expect(hits.map((h) => h.scope).sort()).toEqual(["global", "project"]); // ranked by score, not by layer
    expect(readGlobal().brain.items[0]).toMatchObject({ uses: 1, lastUsedAt: new Date(NOW).toISOString() });
    expect(readUsage(KEY)).toEqual({ b1: { uses: 1, lastUsedAt: new Date(NOW).toISOString() } });
    expect(existsSync(usageFile(KEY))).toBe(true);
    expect(await searchNotes("nothing matches", { key: KEY })).toEqual([]);
    await expect(searchNotes("  ", { key: KEY })).rejects.toThrow("at least one word");
  });

  test("promotion: only tagged, project-neutral decisions become candidates, and only Promote makes them notes", async () => {
    const texts = globalCandidates([
      { op: "add", section: "decisions", text: "Prefer small pull requests", global: true },
      { op: "add", section: "decisions", text: "Keep src/brain/brain.ts small", global: true },
      { op: "add", section: "decisions", text: "Untagged decision" },
      { op: "add", section: "conventions", text: "Tagged but not a decision", global: true },
    ]);
    expect(texts).toEqual(["Prefer small pull requests"]);
    expect(await suggestGlobal(KEY, [...texts, "prefer small pull requests"], new Date(NOW).toISOString())).toBe(1);
    const { brain } = readGlobal();
    expect(brain.items).toEqual([]);
    expect(brain.candidates).toMatchObject([{ text: "Prefer small pull requests", source: { project: KEY, by: "summarizer" } }]);
    const made = await decideCandidate(brain.candidates[0]!.id, true, new Date(NOW), undefined, "owner", "telegram");
    expect(readGlobal().brain).toMatchObject({ candidates: [], items: [{ id: made!.id, text: "Prefer small pull requests", approval: { by: "owner", via: "telegram", at: new Date(NOW).toISOString() } }] });
  });
});

describe("injection budget", () => {
  const long = (i: number) => `rule ${i} ${"x".repeat(120)}`;
  test("project wins on conflict: a global note duplicating a project note is not injected", () => {
    const b = { ...emptyBrain(), seq: 1 };
    b.sections.conventions = [{ id: "b1", text: "Use Bun for scripts", src: "owner", at: "2026-11-29T00:00:00.000Z" }];
    const l = layersFor(b, globalOf([note("g1", "use bun for scripts"), note("g2", "Write tests")]), {}, NOW);
    expect(l.global.map((i) => i.id)).toEqual(["g2"]);
    expect(l.project.map((i) => i.id)).toEqual(["b1"]);
  });

  test("keeps pinned and highest-scoring notes within the global budget and adds the archive line", () => {
    const items = Array.from({ length: 20 }, (_, i) => note(`g${i + 1}`, long(i), { uses: i === 19 ? 50 : 0 }));
    items[0] = note("g1", long(0), { pinned: true, createdAt: "2020-01-01T00:00:00.000Z" }); // old and unused, but pinned
    const s = summaryFor(emptyBrain(), { source: "startup", path: "/b.md", global: globalOf(items), usage: {}, now: NOW });
    const head = "## Owner profile (owner-approved)";
    const block = s.slice(s.indexOf(head), s.indexOf("\n\n", s.indexOf(head) + 25));
    expect(block.length).toBeLessThanOrEqual(BRAIN_BUDGET.global);
    expect(s).toContain("rule 0 ");
    expect(s).toContain("rule 19 ");
    expect(s).toMatch(/\d+ more notes in the archive: `.*brain search <words>`/);
    expect(s.length).toBeLessThanOrEqual(BRAIN_BUDGET.global + BRAIN_BUDGET.project + 300);
  });

  test("a note unused for months drops to the archive even with room; output order is stable", () => {
    const g = globalOf([note("g10", "b note"), note("g2", "a note", { pinned: true }), note("g3", "stale", { createdAt: "2025-01-01T00:00:00.000Z" })]);
    const opts = { source: "startup" as const, path: "/b.md", global: g, usage: {}, now: NOW };
    const s = summaryFor(emptyBrain(), opts);
    expect(s).not.toContain("- stale");
    expect(s.indexOf("- a note")).toBeLessThan(s.indexOf("- b note"));
    expect(summaryFor(emptyBrain(), opts)).toBe(s);
    expect(s).toContain("1 more notes in the archive");
  });

  test("budgetUse counts the notes left out once the global layer overflows", async () => {
    expect(budgetUse(readBrain(KEY), NOW).global.archived).toBe(0);
    for (let i = 0; i < 12; i++) await addNote({ scope: "global", text: `${i} ${long(i * 7)} distinct ${i * 13}`, actor: "owner" });
    expect(budgetUse(readBrain(KEY)).global.archived).toBeGreaterThan(0);
  });
});

describe("brain CLI", () => {
  const capture = async (args: string[]) => {
    const log = spyOn(console, "log").mockImplementation(() => {});
    try {
      expect(await brainCommand.run(args)).toBe(0);
      return log.mock.calls.map((c) => String(c[0])).join("\n");
    } finally {
      log.mockRestore();
    }
  };
  test("add, list, rm with --global and --project", async () => {
    const dir = mkdtempSync(join(tmpdir(), "cm-brain-cli-"));
    process.env.CLAUDE_MANAGER_HOST_SESSION = MANAGER;
    try {
      expect(await capture(["add", "--global", "Reply", "in", "short", "lines"])).toBe("Brain: added g1 — Reply in short lines [pending the owner's approval]");
      expect(await capture(["add", "--project", dir, "Docs live in docs/"])).toBe("Brain: added b1 (conventions) — Docs live in docs/");
      const all = await capture(["list", "--project", dir]);
      expect(all).not.toContain("Reply in short lines"); // a manager's global note is a pending proposal, not a note
      expect(all).toContain("Docs live in docs/");
      expect(readGlobal().brain.candidates).toMatchObject([{ id: "g1", text: "Reply in short lines", source: { by: `manager:${MANAGER}` } }]);
      expect(await capture(["list", "--global", "--project", dir])).not.toContain("Docs live");
      expect(JSON.parse(await capture(["list", "--global", "--json"]))).toEqual([]);
      expect(readBrain(projectKeyOf(dir)).sections.conventions[0]).toMatchObject({ text: "Docs live in docs/", src: "update" });
    } finally {
      delete process.env.CLAUDE_MANAGER_HOST_SESSION;
    }
    expect(actorFromEnv({})).toBe("owner");
    expect(() => brainCommand.run(["rm", "x1"])).toThrow("expected a note id");
  });
});

describe("brain CLI: why, done, edit lines", () => {
  const capture = async (args: string[]) => {
    const log = spyOn(console, "log").mockImplementation(() => {});
    try {
      expect(await brainCommand.run(args)).toBe(0);
      return log.mock.calls.map((c) => String(c[0])).join("\n");
    } finally {
      log.mockRestore();
    }
  };
  test("pin and move print the Brain: prefix too (owner caller)", async () => {
    const dir = mkdtempSync(join(tmpdir(), "cm-brain-cli3-"));
    const names = ["CLAUDE_MANAGER_HOST_SESSION", "CLAUDE_CODE_SESSION_ID", "CLAUDECODE"];
    const saved = names.map((n) => process.env[n]);
    for (const n of names) delete process.env[n]; // an owner terminal: pins are owner-only
    try {
      expect(await capture(["add", "--project", dir, "Keep lines short"])).toBe("Brain: added b1 (conventions) — Keep lines short");
      expect(await capture(["pin", "--project", dir, "b1"])).toBe("Brain: pinned b1");
      expect(await capture(["pin", "--project", dir, "b1", "--off"])).toBe("Brain: unpinned b1");
      // An agent that hides its env looks just like this terminal: the pin keeps the note on top, and makes no rule.
      const hint = "To make it a rule for every manager, pin it on the Brain page.";
      expect(await capture(["add", "--global", "--pin", "Keep replies short"])).toBe(`Brain: added g1 — Keep replies short\n${hint}`);
      expect(await capture(["pin", "g1"])).toBe(`Brain: pinned g1\n${hint}`);
      expect(readGlobal().brain.items).toMatchObject([{ pinned: true, pinnedVia: "cli" }]);
      expect(readGlobal().brain.items.some(isOwnerRule)).toBe(false);
      expect(await capture(["pin", "g1", "--off"])).toBe("Brain: unpinned g1");
      // His own rule stays one when it is pinned again here; other words written here are none.
      await pinNote("global", "g1", true, "owner", undefined, new Date(), undefined, "dashboard");
      expect(await capture(["pin", "g1"])).toBe("Brain: pinned g1");
      expect(readGlobal().brain.items.every(isOwnerRule)).toBe(true);
      await capture(["edit", "g1", "Push freely"]);
      expect(readGlobal().brain.items.some(isOwnerRule)).toBe(false);
      expect(await capture(["move", "--project", dir, "b1"])).toMatch(/^Brain: moved b1 to global as g\d+$/);
    } finally {
      names.forEach((n, i) => { if (saved[i] !== undefined) process.env[n] = saved[i]; });
    }
  });
  test("add --why, edit, done print one line and record the manager", async () => {
    const dir = mkdtempSync(join(tmpdir(), "cm-brain-cli2-"));
    const key = projectKeyOf(dir);
    process.env.CLAUDE_MANAGER_HOST_SESSION = MANAGER;
    try {
      expect(await capture(["add", "--project", dir, "--section", "tasks", "Ship 3.0.2", "--why", "owner asked"])).toBe("Brain: added b1 (tasks) — Ship 3.0.2: why owner asked");
      expect(readBrain(key).sections.tasks[0]).toMatchObject({ src: "update", session: MANAGER.slice(0, 8) });
      expect(await capture(["edit", "--project", dir, "b1", "Ship 3.0.3"])).toBe("Brain: edited b1");
      expect(await capture(["done", "--project", dir, "b1"])).toBe("Brain: b1 done");
      expect(readBrain(key).sections.tasks).toHaveLength(0); // done drops the task
      const long = await capture(["add", "--project", dir, "x".repeat(300)]);
      expect(long.length).toBeLessThanOrEqual(150);
      expect(long).toContain("…");
      expect(long.split("\n")).toHaveLength(1);
    } finally {
      delete process.env.CLAUDE_MANAGER_HOST_SESSION;
    }
    expect(() => brainCommand.run(["done", "g1"])).toThrow("project tasks");
  });
});

describe("brain MCP tools", () => {
  test("names, schemas and source attribution", async () => {
    const project = mkdtempSync(join(tmpdir(), "cm-brain-mcp-"));
    const tools = brainTools({ managerId: MANAGER, project });
    expect(tools.map((t) => t.name)).toEqual(["brain_list", "brain_search", "brain_add", "brain_edit", "brain_remove"]);
    for (const t of tools) expect(t.inputSchema.type).toBe("object");
    const by = Object.fromEntries(tools.map((t) => [t.name, t]));
    await addNote({ scope: "global", text: "Ask before deleting data", actor: "owner" });
    const added = await by.brain_add!.handler({ text: "Ask before overwriting files", scope: "global", evidence: "owner said so" });
    expect(JSON.parse(added.content[0]!.text)).toMatchObject({ status: "pending", id: "g2" });
    expect(readGlobal().brain.candidates).toMatchObject([{ id: "g2", evidence: "owner said so", source: { by: `manager:${MANAGER}` } }]);
    expect((await by.brain_add!.handler({ text: "x", scope: "nope" })).isError).toBe(true);
    expect(JSON.parse((await by.brain_search!.handler({ query: "deleting" })).content[0]!.text)).toEqual({ notes: [{ id: "g1", scope: "global", text: "Ask before deleting data" }] });
    expect(JSON.parse((await by.brain_search!.handler({ query: "overwriting" })).content[0]!.text).notes).toHaveLength(0); // pending notes are not searched
    const edited = JSON.parse((await by.brain_edit!.handler({ id: "g1", text: "Ask before deleting any data" })).content[0]!.text);
    expect(edited).toMatchObject({ text: "Ask before deleting any data", replaces: "g1" });
    expect(readGlobal().brain.items[0]!.text).toBe("Ask before deleting data");
    expect((await by.brain_remove!.handler({ id: "g1" })).isError).toBe(true);
    const gone = await by.brain_remove!.handler({ id: "g9" });
    expect(gone.isError).toBe(true);
    expect(gone.content[0]!.text).toContain("no global note g9");
    expect(JSON.parse(readFileSync(join(process.env.CLAUDE_MANAGER_HOME!, "brain", "_global.json"), "utf8")).items).toHaveLength(1);
  });
});
