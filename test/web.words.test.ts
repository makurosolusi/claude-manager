import { describe, expect, test } from "bun:test";
import { readdirSync } from "node:fs";
import { join } from "node:path";
import { twinsIn, WORDS } from "../src/web/lib/workspace.words.ts";
import { shownStrings } from "./shown.strings.ts";

// F10 (IMPROVE/06): the workspace page calls one thing by one name. Reads what the workspace components can put on screen and fails on
// a banned twin of a word in the list. `OTHERS` are strings in files another worker owned when the list was made: fix one, then drop it.
// The Indonesian side of a word table is checked by web.lang.test.ts.

const COMPONENTS = join(import.meta.dir, "..", "src", "web", "components");

/** Strings with a twin in files that belonged to somebody else on 2026-12-23, by file. */
const OTHERS: Readonly<Record<string, readonly string[]>> = {
  "workspace.chips.tsx": ["Plans the work and hands it to workers"], // the message box's mode picker
};

describe("one word for one thing", () => {
  test("a banned twin is found in what is shown, not in code, classes, comments or ids", () => {
    const shown = shownStrings(`import x from "./workers.ts"; /* a worker's row */ const a = cn("worker row"); console.warn("worker lost"); const re = /"worker/;
      const Row = () => <li id="worker" className="worker" title={\`\${n ? "Two subagents" : "none"} of workers here\`} aria-label="Open worker">A worker row</li>; if (kind === "worker") go();`);
    expect(shown.flatMap((s) => twinsIn(s)).map((t) => t.found).sort()).toEqual(["subagents", "worker", "worker", "workers"]);
    expect(twinsIn("3 helpers in this chat")).toEqual([]);
  });
  test("no word is both the name of a thing and a twin of another, in either language", () => {
    expect(WORDS.filter((w) => twinsIn(w.say).length || twinsIn(w.id.say, "id").length)).toEqual([]);
    for (const say of [WORDS.map((w) => w.say), WORDS.map((w) => w.id.say)]) expect(new Set(say).size).toBe(WORDS.length);
    expect(twinsIn("3 pekerja, 1 task baru", "id").map((t) => t.say)).toEqual(["pembantu", "tugas"]);
  });
  test("no workspace component shows a banned twin", async () => {
    const files = readdirSync(COMPONENTS).filter((f) => /^workspace\..*\.tsx?$/.test(f)).sort();
    expect(files.length).toBeGreaterThan(100);
    const hits: string[] = [];
    const left = new Set(Object.entries(OTHERS).flatMap(([f, list]) => list.map((s) => `${f}: ${s}`)));
    for (const f of files) {
      for (const text of shownStrings(await Bun.file(join(COMPONENTS, f)).text())) {
        const twins = twinsIn(text);
        if (!twins.length || left.delete(`${f}: ${text}`) || OTHERS[f]?.includes(text)) continue;
        hits.push(`${f}: "${text}" (${twins.map((t) => `${t.found} -> ${t.say}`).join(", ")})`);
      }
    }
    expect(hits).toEqual([]);
    expect([...left]).toEqual([]); // fixed: drop it from OTHERS
  });
});
