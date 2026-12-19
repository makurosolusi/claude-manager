import { describe, expect, test } from "bun:test";
import { createNote, saveNote } from "../src/notes/notes.store.ts";
import { useTempHome } from "./test.home.ts";

useTempHome();

// T-458 visual QC: opening a note on the Notes page rewrote the file at once (the editor reports its own markdown back, the page
// autosaves it), so updated_by became "owner" and `updated` became now, for every note just looked at. A manager's last edit
// (and "edited by X") was lost, a worker note turned into an owner edit, and an old note without an author got "owner".
// Repro: create as a manager, saveNote with the same body, title, tags and pin as an owner.
// A save that changes nothing must leave `updated` and `updatedBy` alone.

const T0 = Date.UTC(2026, 11, 18, 10, 0, 0);

describe("a save that changes nothing", () => {
  test("keeps the last editor and the updated time", () => {
    const n = createNote({ project: "_global", title: "Plan", body: "text\n", by: "manager:aaaa1111-2222" }, new Date(T0));
    const after = saveNote({ project: "_global", file: n.path }, { title: "Plan", body: "text\n", tags: [], pinned: false }, { etag: n.etag, now: T0 + 3_600_000, by: "owner" });
    expect(after.updatedBy).toBe("manager:aaaa1111-2222");
    expect(after.updated).toBe(n.updated);
  });
  test("a real change still records the new editor", () => {
    const n = createNote({ project: "_global", title: "Plan", body: "text\n", by: "manager:aaaa1111-2222" }, new Date(T0));
    const after = saveNote({ project: "_global", file: n.path }, { body: "more\n" }, { etag: n.etag, now: T0 + 3_600_000, by: "owner" });
    expect(after.updatedBy).toBe("owner");
  });
});
