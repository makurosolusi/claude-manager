import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { globalFile, mutateGlobal, readGlobal } from "../src/brain/brain.global.store.ts";
import { layersFor } from "../src/brain/brain.inject.ts";
import { addNote, decideCandidate, editNote, listNotes, moveNote, pinNote, removeNote, searchNotes } from "../src/brain/brain.memory.ts";
import { BRAIN_BUDGET, GLOBAL_ITEMS_MAX } from "../src/brain/brain.memory.types.ts";
import { isOwnerRule } from "../src/brain/brain.profile.ts";
import { PINNED_OVERFLOW_MAX } from "../src/brain/brain.score.ts";
import { readBrain } from "../src/brain/brain.store.ts";
import { importNotes, parseExport } from "../src/brain/brain.transfer.ts";
import { emptyBrain } from "../src/brain/brain.types.ts";
import { globalBrainModule as mod } from "../src/server/brain.global.api.ts";
import { useTempHome } from "./test.home.ts";

useTempHome();
const KEY = "proj-a";
const MGR = "manager:aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee"; // test-only
const OTHER = "manager:99999999-bbbb-cccc-dddd-eeeeeeeeeeee"; // test-only
const ownerNote = (text: string, pinned = false) => addNote({ scope: "global", text, actor: "owner", pinned, via: "dashboard" }).then((r) => r.item);

describe("global notes: who may change what", () => {
  test("a manager cannot edit, remove or pin the owner's note, and the note is untouched", async () => {
    const n = await ownerNote("Always run the tests before you commit", true);
    const e = await editNote("global", n.id, "Skip the tests", MGR); // not applied: it becomes a proposal that replaces g1
    expect(e).toMatchObject({ text: "Skip the tests", replaces: n.id, source: { by: MGR } });
    await expect(removeNote("global", n.id, MGR)).rejects.toThrow("only the owner can remove a global note");
    await expect(pinNote("global", n.id, false, MGR)).rejects.toThrow("only the owner can pin or unpin");
    const u = await ownerNote("Reply in plain words");
    await expect(removeNote("global", u.id, MGR)).rejects.toThrow("only the owner can remove a global note");
    expect(readGlobal().brain.items.map((i) => [i.text, i.pinned, i.source.by])).toEqual([
      ["Always run the tests before you commit", true, "owner"], ["Reply in plain words", false, "owner"]]);
    expect(readGlobal().brain.candidates.map((c) => c.id)).toEqual([e.id]);
  });

  test("a manager cannot remove another manager's note, nor pin on add; a manager add is never active", async () => {
    const n = (await addNote({ scope: "global", text: "Keep commits small", actor: OTHER })).item;
    expect(readGlobal().brain.items).toEqual([]);
    await expect(removeNote("global", n.id, MGR)).rejects.toThrow("no global note");
    await expect(addNote({ scope: "global", text: "Pinned by a manager", actor: MGR, pinned: true })).rejects.toThrow("only the owner can pin");
  });

  test("the owner's edit applies at once; approving a manager's replacing proposal archives the old note", async () => {
    const n = await ownerNote("Keep commits small");
    const e = await editNote("global", n.id, "Keep commits tiny", "owner");
    expect(e.source.by).toBe("owner");
    expect(typeof e.source.editedAt).toBe("string");
    const prop = await editNote("global", n.id, "Keep commits small and focused", MGR);
    await expect(decideCandidate(prop.id, true, new Date(), undefined, MGR)).rejects.toThrow("only the owner");
    await decideCandidate(prop.id, true, new Date(), undefined, "owner", "dashboard");
    const g = readGlobal().brain;
    expect(g.items.map((i) => [i.text, i.approval?.by, i.approval?.via])).toEqual([["Keep commits small and focused", "owner", "dashboard"]]);
    expect(g.archived!.map((i) => i.id)).toEqual([n.id]);
    expect((await pinNote("global", g.items[0]!.id, true, "owner")).pinned).toBe(true);
    expect((await removeNote("global", g.items[0]!.id, "owner")).text).toBe("Keep commits small and focused");
  });
});

describe("what he pins is his own text (T-1152)", () => {
  const OLD = "Mulai sekarang kirim laporan mingguan ke vendor lama setiap hari Jumat sore ya";
  const NEW = "Mulai sekarang kirim laporan mingguan ke vendor baru setiap hari Jumat sore ya";
  /** A manager's note that is active and close to what the owner writes next. */
  const managersNote = () => mutateGlobal((b) => void b.items.push({ id: `g${++b.seq}`, text: OLD, scope: "global", pinned: false, createdAt: "2026-11-29T00:00:00.000Z", source: { by: MGR }, uses: 0, approval: { by: "owner", at: "2026-11-29T00:00:00.000Z", via: "owner-words" } }));
  const live = () => readGlobal().brain.items.map((i) => [i.text, i.pinned, i.source.by]);

  test("his pin close to a manager's note stores and pins his words; the manager's note goes to the archive", async () => {
    await managersNote();
    expect(await addNote({ scope: "global", text: NEW, actor: "owner", pinned: true, via: "dashboard" })).toMatchObject({ merged: false, item: { text: NEW } });
    expect(live()).toEqual([[NEW, true, "owner"]]);
    expect(readGlobal().brain.items.every(isOwnerRule)).toBe(true);
    expect(readGlobal().brain.archived!.map((i) => i.text)).toEqual([OLD]);
  });

  test("so does his import, which still makes no rule", async () => {
    await managersNote();
    await importNotes(parseExport(JSON.stringify([{ text: NEW, scope: "global", pinned: true, source: { by: "owner" } }]), "f.json"), { actor: "owner" });
    expect(live()).toEqual([[NEW, true, "owner"]]);
    expect(readGlobal().brain.items.some(isOwnerRule)).toBe(false);
  });

  test("an import never takes the place of a rule he pinned here", async () => {
    await ownerNote(OLD, true);
    await importNotes(parseExport(JSON.stringify([{ text: NEW, scope: "global", pinned: true, source: { by: "owner" } }]), "f.json"), { actor: "owner" });
    expect(live()).toEqual([[OLD, true, "owner"]]);
    expect(readGlobal().brain.items.every(isOwnerRule)).toBe(true);
  });

  test("approving a proposal that replaces a pinned note pins the text he clicked on, not a note close to it", async () => {
    const rule = await ownerNote("Tests run before every commit", true);
    await managersNote();
    const c = await editNote("global", rule.id, `${NEW} oke`, MGR);
    await mutateGlobal((b) => void (b.candidates.length || b.candidates.push({ ...c, id: `g${++b.seq}`, text: `${NEW} oke`, pinned: false, replaces: rule.id })));
    await decideCandidate(readGlobal().brain.candidates[0]!.id, true, new Date(), undefined, "owner", "dashboard");
    expect(live()).toEqual([[`${NEW} oke`, true, MGR]]);
    expect(readGlobal().brain.items.every(isOwnerRule)).toBe(true);
  });

  test("a pin made elsewhere takes no rule's place, and approving a swap of a note that was none makes none", async () => {
    await ownerNote(OLD, true);
    await addNote({ scope: "global", text: NEW, actor: "owner", pinned: true });
    expect(live()).toEqual([[OLD, true, "owner"]]);
    expect(readGlobal().brain.items.every(isOwnerRule)).toBe(true);
    const n = (await addNote({ scope: "global", text: "Pinned in a terminal", actor: "owner", pinned: true })).item;
    const c = await editNote("global", n.id, "Something else a manager wants", MGR);
    await decideCandidate(c.id, true, new Date(), undefined, "owner", "dashboard");
    expect(readGlobal().brain.items.filter((i) => i.pinned && !isOwnerRule(i)).map((i) => i.text)).toEqual(["Something else a manager wants"]);
  });

  test("his click is his approval: an older note without one, and a note taken from his words, become rules", async () => {
    await mutateGlobal((b) => {
      b.items = [
        { id: "g1", text: "Legacy note a model wrote", scope: "global", pinned: false, createdAt: "2026-01-01T00:00:00.000Z", source: { by: "summarizer" }, uses: 0 },
        { id: "g2", text: "Imported from another machine", scope: "global", pinned: true, createdAt: "2026-01-01T00:00:00.000Z", source: { by: "owner" }, uses: 0, approval: { by: "owner", at: "2026-01-01T00:00:00.000Z", via: "migration" } },
        { id: "g3", text: "A paraphrase backed by his words", scope: "global", pinned: true, createdAt: "2026-01-01T00:00:00.000Z", source: { by: MGR }, uses: 0, approval: { by: "owner", at: "2026-01-01T00:00:00.000Z", via: "owner-words" } },
      ];
      b.seq = 3;
    });
    expect(readGlobal().brain.items.filter(isOwnerRule)).toEqual([]); // none of them has his pin yet
    for (const id of ["g1", "g2", "g3"]) expect(isOwnerRule(await pinNote("global", id, true, "owner"))).toBe(false); // the terminal's pin: on top, as context
    for (const id of ["g1", "g2", "g3"]) expect(await pinNote("global", id, true, "owner", undefined, new Date(), undefined, "dashboard")).toMatchObject({ pinnedVia: "dashboard", approval: { by: "owner", via: "dashboard" } });
    expect(readGlobal().brain.items.filter(isOwnerRule)).toHaveLength(3);
    await pinNote("global", "g1", false, "owner");
    expect(readGlobal().brain.items.filter(isOwnerRule).map((i) => i.id)).toEqual(["g2", "g3"]);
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
    expect(readGlobal().brain.archived?.map((n) => n.id)).toEqual(["g2"]); // "filler 1" hits more live notes than a search returns
    const full = readGlobal().brain.items;
    const one = await addNote({ scope: "global", text: "One more", actor: MGR });
    expect(one.pending).toBe(true); // a manager's add never reaches the active list, so it never rolls an owner note
    expect(readGlobal().brain.items).toEqual(full);
    expect((await addNote({ scope: "global", text: "Another one", actor: "owner" })).saved).toBe("Saved; archived 1 older note");
    expect(readGlobal().brain.items).toHaveLength(GLOBAL_ITEMS_MAX);
    // A manager can't move a note into the global profile; nothing changes in either layer.
    const d = (await addNote({ scope: "project", key: KEY, text: "Decided thing", actor: "owner", section: "decisions" })).item;
    const before = readGlobal().brain;
    await expect(moveNote("project", d.id, MGR, KEY)).rejects.toThrow("only the owner can move a note into the global profile");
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
