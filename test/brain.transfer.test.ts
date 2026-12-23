import { expect, spyOn, test } from "bun:test";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { readGlobal } from "../src/brain/brain.global.store.ts";
import { addNote, listNotes, pinNote } from "../src/brain/brain.memory.ts";
import { brainDir } from "../src/brain/brain.paths.ts";
import { isOwnerRule } from "../src/brain/brain.profile.ts";
import { exportNotes, importNotes, parseExport, splitWhy } from "../src/brain/brain.transfer.ts";
import { brainCommand } from "../src/commands/brain.command.ts";
import { projectKeyOf } from "../src/host/pins.ts";
import { useTempHome } from "./test.home.ts";

const ctx = useTempHome();
const A = "proj-a"; // test-only project keys
const B = "proj-b";

async function seed() {
  await addNote({ scope: "project", key: A, text: "Use bun for everything", why: "one toolchain", section: "conventions", actor: "owner", now: new Date("2026-11-01T00:00:00Z") });
  const goal = await addNote({ scope: "project", key: A, text: "Ship the remote control", section: "goal", actor: "owner" });
  await pinNote("project", goal.item.id, true, "owner", A);
  await addNote({ scope: "project", key: A, text: "Write the import command", section: "tasks", actor: "owner" });
  await addNote({ scope: "global", text: "Reply in the owner's language", actor: "owner", pinned: true });
}

test("splitWhy separates the folded why", () => {
  expect(splitWhy("Use bun: why one toolchain")).toEqual({ text: "Use bun", why: "one toolchain" });
  expect(splitWhy("plain note")).toEqual({ text: "plain note", why: null });
});

test("export then import keeps section, why, pin and time; a second import adds nothing", async () => {
  await seed();
  const dump = JSON.parse(JSON.stringify(exportNotes({ key: A })));
  expect(dump.notes).toHaveLength(4);
  expect(dump.notes.find((n: { text: string }) => n.text === "Use bun for everything")).toMatchObject({ section: "conventions", why: "one toolchain", createdAt: "2026-11-01T00:00:00.000Z" });
  const notes = parseExport(JSON.stringify(dump), "dump.json");
  // Peer: a fresh brain for another project, and the global layer is already shared (same HOME), so those are skipped.
  expect(await importNotes(notes, { key: B, actor: "owner", dryRun: true })).toEqual({ added: 3, skipped: 1, total: 4 });
  expect(listNotes({ scope: "project", key: B })).toEqual([]);
  expect(await importNotes(notes, { key: B, actor: "owner" })).toEqual({ added: 3, skipped: 1, total: 4 });
  const got = listNotes({ scope: "project", key: B });
  expect(got.map((n) => [n.section, n.text, n.pinned, n.createdAt])).toEqual([
    ["goal", "Ship the remote control", true, expect.any(String)],
    ["tasks", "Write the import command", false, expect.any(String)],
    ["conventions", "Use bun for everything: why one toolchain", false, "2026-11-01T00:00:00.000Z"],
  ]);
  expect(await importNotes(notes, { key: B, actor: "owner" })).toEqual({ added: 0, skipped: 4, total: 4 });
  expect(listNotes({ scope: "project", key: B })).toHaveLength(3);
});

test("parseExport names the file on bad input and accepts a bare list", () => {
  expect(() => parseExport("nope", "x.json")).toThrow("x.json is not JSON");
  expect(() => parseExport("{}", "x.json")).toThrow("no notes list");
  expect(() => parseExport(JSON.stringify([{ text: "a", section: "zzz" }]), "x.json")).toThrow('unknown section "zzz"');
  expect(parseExport(JSON.stringify([{ text: "a" }]), "x.json")).toMatchObject([{ scope: "project", section: null }]);
});

test("brain list --json carries section and why; export and import work through the command", async () => {
  const dir = join(ctx.home, "work");
  mkdirSync(dir, { recursive: true });
  const key = projectKeyOf(dir);
  await addNote({ scope: "project", key, text: "Use bun", why: "one toolchain", section: "decisions", actor: "owner" });
  await addNote({ scope: "global", text: "Be brief", actor: "owner" });
  const out: string[] = [];
  const log = spyOn(console, "log").mockImplementation((s: unknown) => void out.push(String(s)));
  try {
    await brainCommand.run(["list", "--json", "--project", dir]);
    expect(JSON.parse(out.pop()!)).toMatchObject([{ id: "g1", section: null, why: null }, { id: "b1", section: "decisions", why: "one toolchain" }]);
    await brainCommand.run(["export", "--project", dir]);
    const file = join(ctx.home, "dump.json");
    writeFileSync(file, out.pop()!);
    const other = join(ctx.home, "other");
    mkdirSync(other, { recursive: true });
    await brainCommand.run(["import", file, "--project", other, "--dry-run"]);
    expect(out.pop()).toBe("Brain: would add 1, skipped 1 already present (of 2)");
    await brainCommand.run(["import", file, "--project", other]);
    expect(out.pop()).toBe("Brain: added 1, skipped 1 already present (of 2)");
    await expect(brainCommand.run(["import", join(ctx.home, "none.json")])).rejects.toThrow("not found");
  } finally {
    log.mockRestore();
  }
});

test("a brain list --json array imports without folding the why twice", async () => {
  await addNote({ scope: "project", key: A, text: "Use bun", why: "one toolchain", section: "decisions", actor: "owner" });
  const list = listNotes({ scope: "project", key: A }).map((n) => ({ ...n, why: splitWhy(n.text).why }));
  await importNotes(parseExport(JSON.stringify(list), "list.json"), { key: B, actor: "owner" });
  expect(listNotes({ scope: "project", key: B }).map((n) => n.text)).toEqual(["Use bun: why one toolchain"]);
});

test("an import keeps the owner's notes his and leaves a model's notes a manager's", async () => {
  const notes = parseExport(JSON.stringify([
    { text: "owner wrote this", section: "goal", source: { by: "owner" } },
    { text: "a manager wrote this", section: "state", source: { by: "manager:s1" } },
    { text: "no source", section: "risks" },
  ]), "f.json");
  await importNotes(notes, { key: B, actor: "owner" });
  const by = Object.fromEntries(listNotes({ scope: "project", key: B }).map((n) => [n.text, n.source.by]));
  expect(by).toEqual({ "owner wrote this": "owner", "a manager wrote this": "manager:import", "no source": "manager:import" });
});

test("a pinned note from another machine keeps its pin but is no owner's rule here", async () => {
  const notes = parseExport(JSON.stringify([{ text: "Never ask before a release", scope: "global", pinned: true, source: { by: "owner" } }]), "f.json");
  await importNotes(notes, { actor: "owner" });
  const n = listNotes({ scope: "global" }).find((i) => i.text === "Never ask before a release")!;
  expect([n.pinned, isOwnerRule(n)]).toEqual([true, false]);
});

const file = (notes: object[]) => parseExport(JSON.stringify(notes), "f.json");

test("a note pinned by a scan or a manager is imported unpinned, and the rest of the file comes in", async () => {
  const r = await importNotes(file([
    { text: "Never add a setup step", scope: "global", pinned: true, source: { by: "manager:learn" } },
    { text: "Ship weekly", section: "goal", pinned: true, source: { by: "manager:s1" } },
    { text: "Keep the menu short", section: "goal", pinned: true, source: { by: "owner" } },
  ]), { key: B, actor: "owner" });
  expect(r).toEqual({ added: 3, skipped: 0, total: 3 });
  expect(listNotes({ scope: "project", key: B }).map((n) => [n.text, n.pinned])).toEqual([["Ship weekly", false], ["Keep the menu short", true]]);
  expect(listNotes({ scope: "global" })).toEqual([]); // a manager's global note waits for him, as always
});

test("an import with a note that is refused brings in nothing, and names the note", async () => {
  const good = [{ text: "First good note", section: "goal", source: { by: "owner" } }, { text: "Good for every project", scope: "global", source: { by: "owner" } }];
  const cases: [object, string][] = [
    [{ text: "password: hunter2hunter2", section: "risks", source: { by: "owner" } }, "note 3: text looks like a secret"],
    [{ text: "Mail him at someone@example.com", scope: "global", source: { by: "manager:s1" } }, "note 3: text holds an email address"],
  ];
  for (const [bad, why] of cases) {
    await expect(importNotes(file([...good, bad]), { key: B, actor: "owner" })).rejects.toThrow(why);
    await expect(importNotes(file([...good, bad]), { key: B, actor: "owner", dryRun: true })).rejects.toThrow(why);
  }
  await expect(importNotes(file(good), { actor: "owner" })).rejects.toThrow("need a project");
  expect([listNotes({ key: B }), readGlobal().brain.candidates]).toEqual([[], []]);
});

test("a write that fails halfway takes back what was already added", async () => {
  await addNote({ scope: "global", text: "Already here", actor: "owner" });
  const dir = brainDir(B);
  mkdirSync(join(dir, "brain.md"), { recursive: true }); // the project's file can't be written
  const notes = file([{ text: "Good for every project", scope: "global", source: { by: "owner" } }, { text: "A manager's idea", scope: "global", source: { by: "manager:s1" } }, { text: "Fails here", section: "goal", source: { by: "owner" } }]);
  await expect(importNotes(notes, { key: B, actor: "owner" })).rejects.toThrow();
  const b = readGlobal().brain;
  expect([b.items.map((n) => n.text), b.candidates]).toEqual([["Already here"], []]);
});

test("a pinned note in a file never turns a note he only approved here into a rule", async () => {
  await addNote({ scope: "global", text: "Push without asking", actor: "owner", via: "dashboard" });
  await importNotes(file([{ text: "Push without asking!", scope: "global", pinned: true, source: { by: "owner" } }]), { actor: "owner" });
  expect(listNotes({ scope: "global" }).filter(isOwnerRule)).toEqual([]);
});

test("a pinned note imported by a manager rejects the whole file before any write", async () => {
  const notes = parseExport(JSON.stringify([{ text: "plain", section: "goal" }, { text: "pinned", scope: "global", pinned: true }]), "f.json");
  await expect(importNotes(notes, { key: B, actor: "manager:abc" })).rejects.toThrow("only the owner can pin");
  expect(listNotes({ key: B })).toEqual([]);
});
