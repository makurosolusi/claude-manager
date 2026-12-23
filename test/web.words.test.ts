import { describe, expect, test } from "bun:test";
import { readdirSync } from "node:fs";
import { join } from "node:path";
import { twinsIn, WORDS } from "../src/web/lib/workspace.words.ts";

// F10 (IMPROVE/06): the workspace page calls one thing by one name. Reads what the workspace components can put on screen and fails on
// a banned twin of a word in the list. `OTHERS` are strings in files another worker owned when the list was made: fix one, then drop it.

const COMPONENTS = join(import.meta.dir, "..", "src", "web", "components");
const transpiler = new Bun.Transpiler({ loader: "tsx" });
/** What stands before a string nobody sees: a class, an id, a comparison, a log line. */
const NOT_SHOWN = /(?:\b(?:className|id|key|href|htmlFor|name|type|role|kind|value)|"(?:data-[\w-]+|aria-(?:controls|labelledby|describedby))"): $|(?:\bcn|console\.\w+|\bError|querySelector|querySelectorAll|closest|from|import)\s?\($|[=!]==? $|\[$/;
/** Words, not a value of the code: two of them, a capital first, or a sentence mark. */
const isWords = (text: string) => /^[A-Z]/.test(text) || /^\S+( \S+)+$/.test(text) || /[.,:?!…]$/.test(text);

/** Every string `tsx` can show. Bun drops the comments and types and turns JSX into calls; what is left are the strings of plain code. */
function shownStrings(tsx: string): string[] {
  const js = transpiler.transformSync(tsx);
  const out: string[] = [];
  let i = 0;
  const add = (from: number, raw: string) => {
    const text = raw.replace(/\\n|\s+/g, " ").trim();
    const before = js.slice(Math.max(0, from - 60), from);
    if (text && (isWords(text) || /\bplural\([^()]*, $/.test(before)) && !NOT_SHOWN.test(before)) out.push(text);
  };
  /** Reads code up to the brace that ends a `${`, or to the end. */
  const code = (inTemplate: boolean): void => {
    for (let depth = 0; i < js.length; i++) {
      const c = js[i]!;
      if (c === "{") depth++;
      else if (c === "}" && depth-- === 0 && inTemplate) return;
      else if (c === '"' || c === "'") {
        const from = i++;
        while (js[i] !== c) i += js[i] === "\\" ? 2 : 1;
        add(from, js.slice(from + 1, i));
      } else if (c === "`") template();
      else if (c === "/" && /(?:[(=,:!&|?{;[]|return)\s*$/.test(js.slice(Math.max(0, i - 10), i))) {
        for (let set = false; ++i < js.length && (set || js[i] !== "/"); ) { if (js[i] === "\\") i++; else if (js[i] === "[") set = true; else if (js[i] === "]") set = false; }
      }
    }
  };
  const template = (): void => {
    const start = i++;
    let words = "";
    for (; js[i] !== "`"; i++) {
      if (js[i] === "\\") words += js[++i];
      else if (js[i] === "$" && js[i + 1] === "{") { i += 2; code(true); words += "9"; } else words += js[i];
    }
    add(start, words);
  };
  code(false);
  return out;
}

/** Strings with a twin in files that belonged to somebody else on 2026-12-23, by file. */
const OTHERS: Readonly<Record<string, readonly string[]>> = {
  "workspace.chips.tsx": ["Plans the work and hands it to workers"], // the message box's mode picker
};

describe("one word for one thing", () => {
  test("a banned twin is found in what is shown, not in code, classes, comments or ids", () => {
    const shown = shownStrings(`import x from "./workers.ts"; /* a worker's row */ const a = cn("worker row"); console.warn("worker lost"); const re = /"worker/;
      const Row = () => <li id="worker" className="worker" title={\`\${n ? "Two subagents" : "none"} of workers here\`} aria-label="Open worker">A worker row</li>; if (kind === "worker") go();`);
    expect(shown.flatMap(twinsIn).map((t) => t.found).sort()).toEqual(["subagents", "worker", "worker", "workers"]);
    expect(twinsIn("3 helpers in this chat")).toEqual([]);
  });
  test("no word is both the name of a thing and a twin of another", () => {
    expect(WORDS.filter((w) => twinsIn(w.say).length)).toEqual([]);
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
