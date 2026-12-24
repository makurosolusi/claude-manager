import { describe, expect, setSystemTime, test } from "bun:test";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { claudeDir } from "../src/app.paths.ts";
import { globalFile, mutateGlobal, readGlobal } from "../src/brain/brain.global.store.ts";
import { addNote, bringBackNote, decideCandidate, editNote, removeNote, searchNotes, type AddInput } from "../src/brain/brain.memory.ts";
import { applyOps, archivedIn } from "../src/brain/brain.ops.ts";
import { readBrain, readHistory, undo } from "../src/brain/brain.store.ts";
import { useTempHome } from "./test.home.ts";

useTempHome();
const AGENT = "manager:11111111-2222-4333-8444-555555555555"; // test-only manager id
const NOW = new Date("2026-12-25T10:00:00.000Z");
const TODAY = "2026-12-25";
const KEY = "proj-replace";
const facts = { since: "2026-12-01", until: "2027-01-31", from: "T-1341" };

const owner = async (text: string, over: Partial<AddInput> = {}) => (await addNote({ scope: "global", text, actor: "owner", ...over })).item;
const items = () => readGlobal().brain.items;
const archived = () => readGlobal().brain.archived ?? [];
const reset = () => mutateGlobal((b) => void Object.assign(b, { items: [], candidates: [], archived: [] }));
const replace = (id: string, by: string, actor: "owner" | typeof AGENT = "owner") => removeNote("global", id, actor, undefined, NOW, undefined, { replacedBy: by });

describe("global note facts", () => {
  test("are stored for the owner, on a proposal and on the note he approves", async () => {
    await reset();
    expect(await owner("Budget is two hundred thousand", facts)).toMatchObject(facts);
    expect(items()[0]).toMatchObject(facts);
    const p = await addNote({ scope: "global", text: "Releases happen on Monday", actor: AGENT, ...facts });
    expect(readGlobal().brain.candidates[0]).toMatchObject(facts);
    expect(await decideCandidate(p.item.id, true)).toMatchObject(facts);
    expect(items()[1]).toMatchObject(facts);
  });

  test("bad values are refused in one sentence, and a file without the fields stays as it is", async () => {
    await reset();
    for (const [bad, said] of [[{ since: "2026-13-01" }, "since must be"], [{ until: "tomorrow" }, "until must be"], [{ from: "http://x" }, "from must be"]] as const) {
      await expect(owner("Keep answers short", bad)).rejects.toThrow(said);
    }
    expect(items()).toEqual([]);
    const file = { version: 1, seq: 1, items: [{ id: "g1", text: "Old note", scope: "global", pinned: false, createdAt: "2026-01-01T00:00:00.000Z", source: { by: "owner" }, uses: 0 }], candidates: [], archived: [], expired: [] };
    writeFileSync(globalFile(), `${JSON.stringify(file, null, 2)}\n`);
    await mutateGlobal(() => undefined);
    expect(await Bun.file(globalFile()).text()).toBe(`${JSON.stringify(file, null, 2)}\n`);
  });
});

describe("replacing a global note", () => {
  test("the owner's replacement archives the old one readably, and bringing it back keeps its own until", async () => {
    await reset();
    const old = await owner("The limit is two hundred thousand", facts);
    const next = await owner("We raised the ceiling to three hundred");
    expect(await replace(old.id, next.id)).toMatchObject({ id: old.id, until: TODAY, replacedBy: next.id, since: facts.since });
    expect(items().map((i) => i.id)).toEqual([next.id]);
    expect((await searchNotes("limit", { scope: "global" }))[0]).toMatchObject({ id: old.id, archived: true, replacedBy: next.id });
    const back = await bringBackNote("global", old.id, "owner");
    expect(back).toMatchObject({ id: old.id, until: facts.until });
    expect(back.replacedBy).toBeUndefined();
    expect(back.beforeReplaced).toBeUndefined();
    expect(items().map((i) => i.id).sort()).toEqual([old.id, next.id].sort());
    expect(archived()).toEqual([]);
  });

  test("refuses the note itself, a missing, project or expired note", async () => {
    await reset();
    const a = await owner("Write commits in English");
    const gone = await owner("Deploys are frozen in December", { until: "2026-12-01" });
    for (const by of [a.id, "g999", "b1", gone.id]) await expect(replace(a.id, by)).rejects.toThrow();
    await expect(replace("g999", a.id)).rejects.toThrow("no global note g999");
    expect(items()).toHaveLength(2);
    expect(archived()).toEqual([]);
  });

  test("an agent's replacement by an active note waits for the owner's click", async () => {
    await reset();
    const old = await owner("The limit is two hundred thousand", { pinned: true });
    const next = await owner("We raised the ceiling to three hundred");
    const proposal = await replace(old.id, next.id, AGENT);
    expect(proposal).toMatchObject({ replaces: old.id, text: next.text });
    expect((await replace(old.id, next.id, AGENT)).id).toBe(proposal.id);
    expect(items()).toHaveLength(2);
    expect(await decideCandidate(proposal.id, true)).toMatchObject({ id: next.id });
    expect(archived()[0]).toMatchObject({ id: old.id, replacedBy: next.id });
    expect((await bringBackNote("global", old.id, "owner")).replacedBy).toBeUndefined();
    expect(items()).toHaveLength(2);
  });

  test("one click approves a pending note and the replacement; bringing back reverts both", async () => {
    await reset();
    const old = await owner("The limit is two hundred thousand");
    const p = await addNote({ scope: "global", text: "We raised the ceiling to three hundred", actor: AGENT });
    await replace(old.id, p.item.id, AGENT);
    expect(items().map((i) => i.id)).toEqual([old.id]);
    const made = (await decideCandidate(p.item.id, true))!;
    expect(items().map((i) => i.id)).toEqual([made.id]);
    expect(archived()[0]).toMatchObject({ id: old.id, replacedBy: made.id });
    await expect(bringBackNote("global", old.id, AGENT)).rejects.toThrow("only the owner");
    await bringBackNote("global", old.id, "owner");
    expect(items().map((i) => i.id)).toEqual([old.id]);
    expect(readGlobal().brain.candidates).toMatchObject([{ id: p.item.id, replaces: old.id }]);
  });

  test("an edit backed by the owner's words stamps the old note, and bringing it back archives the new text", async () => {
    await reset();
    const said = "Always answer the owner in Indonesian and keep it short";
    const old = await owner("The owner reads English replies");
    await addNote({ scope: "global", text: "Placeholder rule about something unrelated", actor: AGENT });
    await editNote("global", old.id, "Reply in Indonesian, briefly", AGENT, undefined, NOW, undefined, said);
    const plain = await owner("Ship on weekdays");
    const waiting = (await addNote({ scope: "global", text: "Weekends are fine for releases", actor: AGENT, evidence: "nobody ever wrote this sentence anywhere" })).item;
    await replace(plain.id, waiting.id, AGENT);
    mkdirSync(claudeDir(), { recursive: true });
    writeFileSync(join(claudeDir(), "CLAUDE.md"), `${said}\nnobody ever wrote this sentence anywhere\n`);
    setSystemTime(Date.now() + 60 * 60_000); // past the owner-words cache
    await mutateGlobal(() => undefined);
    setSystemTime();
    const next =items().find((i) => i.text === "Reply in Indonesian, briefly")!;
    expect(next).toMatchObject({ replaces: old.id });
    expect(archived()).toMatchObject([{ id: old.id, replacedBy: next.id }]);
    expect(items().map((i) => i.id)).toContain(plain.id); // an asked-for replacement still waits for his click
    await bringBackNote("global", old.id, "owner");
    expect(items().map((i) => i.id)).toContain(old.id);
    expect(archived().map((i) => i.id)).toEqual([next.id]);
  });
});

describe("bringing a replaced project note back", () => {
  const project = (text: string, over: Partial<AddInput> = {}) => addNote({ scope: "project", key: KEY, text, actor: "owner", ...over });

  test("through removeNote, the history undo and bringBackNote it is current again with its own until", async () => {
    const old = (await project("The limit is two hundred thousand", facts)).item;
    const next = (await project("We raised the ceiling to three hundred")).item;
    const swap = () => removeNote("project", old.id, "owner", KEY, NOW, undefined, { replacedBy: next.id });
    const note = () => readBrain(KEY).sections.conventions.find((i) => i.id === old.id)!;
    expect(await swap()).toMatchObject({ until: TODAY, replacedBy: next.id });
    undo(KEY, readHistory(KEY, 1)[0]!.ts);
    expect(note()).toMatchObject(facts);
    await swap();
    expect(await bringBackNote("project", old.id, "owner", KEY)).toMatchObject(facts);
    expect(note()).not.toHaveProperty("replacedBy");
    await expect(bringBackNote("project", old.id, "owner", KEY)).rejects.toThrow("no replaced note");
  });

  test("restoring the archived copy itself leaves no replacement day behind", async () => {
    const old = (await project("Staging lives on the blue server")).item;
    const next = (await project("Preview builds moved to green")).item;
    await removeNote("project", old.id, "owner", KEY, NOW, undefined, { replacedBy: next.id });
    const copy = archivedIn(readHistory(KEY, Infinity), readBrain(KEY)).find((i) => i.id === old.id)!;
    const res = applyOps(readBrain(KEY), [{ op: "restore", section: copy.section, item: copy, index: 0 }], { source: "owner", now: NOW.toISOString() });
    expect(res.brain.sections.conventions[0]).not.toHaveProperty("until");
    expect(res.brain.sections.conventions[0]).not.toHaveProperty("replacedBy");
  });
});
