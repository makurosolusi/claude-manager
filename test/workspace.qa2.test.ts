import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { undoAllLabel } from "../src/web/components/workspace.changes.undo.tsx";

// Workspace phase 2 browser-QA regressions. The web ones read the source: the suite has no DOM for tab switches.
const web = (f: string) => readFileSync(join(import.meta.dir, "..", "src", "web", f), "utf8");

describe("Changes tab stays current", () => {
  // Repro: save a file (or create, delete, upload) and open Changes: the new "Edit a.txt" entry was missing until a page reload,
  // because only turn and worker entries arrive over the socket and the list was fetched once.
  test("opening the Changes tab reads the list again, in place", () => {
    expect(web("components/workspace.panel.tsx")).toMatch(/tab === "changes"\) reloadChanges\(\)/);
    const hook = web("lib/workspace.changes.ts");
    expect(hook).toContain('heldName("card:changes", rootId)'); // the list is held per project, so only another project empties it ...
    expect(hook).toMatch(/\[rootId, enabled, tick, update\]\)/); // ... and a reload (tick) refetches over it without a loading flash
  });
});

describe("Undo wording", () => {
  // Repro: a saved file's entry offered "Undo reply", and undo entries were titled "Undo by loopback".
  test("each entry kind has its own whole-entry button label", () => {
    const labels = (["turn", "worker", "manual", "undo"] as const).map(undoAllLabel);
    expect(labels).toEqual(["Undo reply", "Undo helper's changes", "Undo this change", "Undo the undo"]);
  });
});
