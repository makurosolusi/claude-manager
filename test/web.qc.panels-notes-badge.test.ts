import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";

// T-456 visual QC: the Notes trigger never showed its badge. useFloatBadges reads the notes with `useApi(NOTES_PATH, ...)`, a plain
// fetch, but GET /api/notes answers 403 "missing or invalid token" to a request without the page's token (the Notes panel reads
// it through `listNotes`/apiJson, which adds it). The 403 is swallowed, so the list is empty and the count stays 0, also on the
// phone "Panels" menu (the sum). Repro: open Workspace, `claude-manager app change notes.create` a note, wait 30 s: no badge.
// In the page: fetch("/api/notes?limit=200") -> 403, while fetch("/api/reminders") -> 200.
const src = readFileSync(new URL("../src/web/lib/workspace.floats.use.ts", import.meta.url), "utf8");

describe("Notes trigger badge", () => {
  test("reads the notes with the page's token, not with a bare fetch", () => {
    expect(src).not.toMatch(/useApi<NotesPage>\(\s*NOTES_PATH/);
    expect(src).toMatch(/listNotes\s*\(/);
  });
});
