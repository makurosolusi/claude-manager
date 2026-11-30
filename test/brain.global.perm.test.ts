import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { globalFile, mutateGlobal, readGlobal } from "../src/brain/brain.global.store.ts";
import { layersFor } from "../src/brain/brain.inject.ts";
import { addNote, editNote, listNotes, moveNote, pinNote, removeNote, searchNotes } from "../src/brain/brain.memory.ts";
import { BRAIN_BUDGET, GLOBAL_ITEMS_MAX } from "../src/brain/brain.memory.types.ts";
import { PINNED_OVERFLOW_MAX } from "../src/brain/brain.score.ts";
import { readBrain } from "../src/brain/brain.store.ts";
import { emptyBrain } from "../src/brain/brain.types.ts";
import { globalBrainModule as mod } from "../src/server/brain.global.api.ts";
import { useTempHome } from "./test.home.ts";

useTempHome();
const KEY = "proj-a";
const MGR = "manager:aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee"; // test-only
const OTHER = "manager:99999999-bbbb-cccc-dddd-eeeeeeeeeeee"; // test-only
const ownerNote = (text: string, pinned = false) => addNote({ scope: "global", text, actor: "owner", pinned }).then((r) => r.item);

describe("global notes: who may change what", () => {
  test("a manager cannot edit, remove or pin the owner's note, and the note is untouched", async () => {
    const n = await ownerNote("Always run the tests before you commit", true);
    await expect(editNote("global", n.id, "Skip the tests", MGR)).rejects.toThrow("only the owner can change a note written by owner");
    await expect(removeNote("global", n.id, MGR)).rejects.toThrow("only the owner can remove a pinned global note");
    await expect(pinNote("global", n.id, false, MGR)).rejects.toThrow("only the owner can pin or unpin");
    const u = await ownerNote("Reply in plain words");
    await expect(removeNote("global", u.id, MGR)).rejects.toThrow("written by owner");
    expect(readGlobal().brain.items.map((i) => [i.text, i.pinned, i.source.by])).toEqual([
      ["Always run the tests before you commit", true, "owner"], ["Reply in plain words", false, "owner"]]);
  });

  test("a manager cannot touch another manager's note, nor pin on add", async () => {
    const n = (await addNote({ scope: "global", text: "Keep commits small", actor: OTHER })).item;
    await expect(editNote("global", n.id, "x y z", MGR)).rejects.toThrow(`written by ${OTHER}`);
    await expect(removeNote("global", n.id, MGR)).rejects.toThrow(`written by ${OTHER}`);
    await expect(addNote({ scope: "global", text: "Pinned by a manager", actor: MGR, pinned: true })).rejects.toThrow("only the owner can pin");
  });

  test("a manager edits and removes its own unpinned note; the edit is attributed", async () => {
    const n = (await addNote({ scope: "global", text: "Keep commits small", actor: MGR })).item;
    const e = await editNote("global", n.id, "Keep commits small and focused", MGR, undefined, new Date("2026-11-30T00:00:00Z"));
    expect(e).toMatchObject({ text: "Keep commits small and focused", source: { by: MGR, editedAt: "2026-11-30T00:00:00.000Z" } });
    expect((await removeNote("global", n.id, MGR)).id).toBe(n.id);
    expect(readGlobal().brain.items).toEqual([]);
  });

  test("the owner edits a manager's note: source.by becomes owner, with editedAt; owner may pin and remove", async () => {
    const n = (await addNote({ scope: "global", text: "Keep commits small", actor: MGR })).item;
    const e = await editNote("global", n.id, "Keep commits tiny", "owner");
    expect(e.source.by).toBe("owner");
    expect(typeof e.source.editedAt).toBe("string");
    expect((await pinNote("global", n.id, true, "owner")).pinned).toBe(true);
    expect((await removeNote("global", n.id, "owner")).id).toBe(n.id);
  });

  test("a manager's note edited by the owner can no longer be edited by that manager", async () => {
    const n = (await addNote({ scope: "global", text: "Keep commits small", actor: MGR })).item;
    await editNote("global", n.id, "Keep commits tiny", "owner");
    await expect(editNote("global", n.id, "Overwritten", MGR)).rejects.toThrow("written by owner");
  });
});

describe("global notes: injection cap, move, usage, etag", () => {
  test("pinned text over the cap goes to the archive line, not into the context", async () => {
    const pinned = Array.from({ length: 12 }, (_, i) => ({
      id: `g${i + 1}`, text: `Pinned rule ${i} ${"word ".repeat(30)}`, scope: "global" as const, pinned: true, createdAt: "2026-11-29T00:00:00.000Z", source: { by: "owner" as const }, uses: 0,
    }));
    const l = layersFor(emptyBrain(), { version: 1, seq: 12, items: pinned, candidates: [] }, {}, Date.parse("2026-11-30T00:00:00Z"));
    expect(l.global.length).toBeLessThan(12);
    expect(l.use.global.archived).toBe(12 - l.global.length);
    expect(l.use.global.used).toBeLessThanOrEqual(BRAIN_BUDGET.global + PINNED_OVERFLOW_MAX);
  });

  test("a full global layer archives its oldest unpinned note, and a refused move puts it back", async () => {
    const p = (await addNote({ scope: "project", key: KEY, text: "Project note to move", actor: "owner" })).item;
    await mutateGlobal((b) => {
      b.items = Array.from({ length: GLOBAL_ITEMS_MAX }, (_, i) => ({ id: `g${i + 1}`, text: `filler ${i}`, scope: "global" as const, pinned: false, createdAt: "2026-11-29T00:00:00.000Z", source: { by: "owner" as const }, uses: 0 }));
      b.seq = GLOBAL_ITEMS_MAX;
    });
    await mutateGlobal((b) => void (b.items[0]!.pinned = true));
    await moveNote("project", p.id, "owner", KEY);
    expect(listNotes({ scope: "project", key: KEY })).toEqual([]);
    expect(readGlobal().brain.items).toHaveLength(GLOBAL_ITEMS_MAX);
    expect(await searchNotes("filler 1", { scope: "global" }).then((l) => l.filter((n) => n.archived).map((n) => n.id))).toEqual(["g2"]);
    const full = readGlobal().brain.items;
    expect((await addNote({ scope: "global", text: "One more", actor: MGR })).saved).toStartWith("Saved in the archive");
    expect(readGlobal().brain.items).toEqual(full); // all the owner's
    await mutateGlobal((b) => void (b.items[9]!.source = { by: MGR }));
    expect((await addNote({ scope: "global", text: "Another one", actor: OTHER as typeof MGR })).saved).toBe("Saved; archived 1 older note");
    expect(readGlobal().brain.items.map((i) => i.id)).not.toContain(full[9]!.id);
    // A refused removal (a manager may not drop a decision) takes the add back, the rolled note included.
    const d = (await addNote({ scope: "project", key: KEY, text: "Decided thing", actor: "owner", section: "decisions" })).item;
    const before = readGlobal().brain;
    await expect(moveNote("project", d.id, MGR, KEY)).rejects.toThrow("append-only");
    expect(readGlobal().brain.items).toEqual(before.items);
    expect(readGlobal().brain.archived).toEqual(before.archived);
  });

  test("project notes that rolled out are found by search", async () => {
    for (let i = 0; i < 16; i++) await addNote({ scope: "project", key: KEY, text: `rule ${i}`, actor: "owner" });
    expect((await searchNotes("rule 0", { key: KEY })).map((n) => [n.text, n.archived, n.section])).toEqual([["rule 10", undefined, "conventions"], ["rule 0", true, "conventions"]]);
    expect((await addNote({ scope: "project", key: KEY, text: "x ".repeat(400) + "end", actor: MGR })).saved).toStartWith("Saved in the archive");
  });

  test("a refused move out of global (manager, owner note) leaves both layers as they were", async () => {
    const n = await ownerNote("Owner rule for everyone");
    await expect(moveNote("global", n.id, MGR, KEY)).rejects.toThrow("only the owner");
    expect(readGlobal().brain.items).toHaveLength(1);
    expect(readBrain(KEY).sections.conventions).toEqual([]);
  });

  test("search never changes the global etag or file; uses still count", async () => {
    await ownerNote("Push only after review");
    const before = readGlobal().etag;
    const text = readFileSync(globalFile(), "utf8");
    await searchNotes("push", { scope: "global" });
    expect(readGlobal().etag).toBe(before);
    expect(readFileSync(globalFile(), "utf8")).toBe(text);
    expect(listNotes({ scope: "global" })[0]).toMatchObject({ uses: 1 });
  });

  test("a stale etag is a 412 under the lock, and nothing is written", async () => {
    const n = await ownerNote("Reply in plain words");
    const stale = readGlobal().etag;
    await editNote("global", n.id, "Reply in plain English", "owner");
    await expect(removeNote("global", n.id, "owner", undefined, new Date(), stale)).rejects.toMatchObject({ exitCode: 412 });
    const send = (path: string, body: unknown) =>
      mod.write(new Request(`http://127.0.0.1:5757${path}`, { method: "POST", headers: { origin: "http://127.0.0.1:5757", "x-cm-token": "t".repeat(64), "content-type": "application/json" }, body: JSON.stringify(body) }), undefined as never, path, { readOnly: false, token: "t".repeat(64) }, 5757);
    expect((await send(`/api/brain/_global/items/${n.id}`, { action: "remove", etag: stale })).status).toBe(412);
    expect((await send(`/api/brain/_global/items/${n.id}`, { action: "remove", etag: readGlobal().etag, actor: "manager:x" })).status).toBe(200);
  });
});
