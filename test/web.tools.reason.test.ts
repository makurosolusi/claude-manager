import { afterEach, describe, expect, test } from "bun:test";
import { join } from "node:path";
import { setCurrentLang } from "../src/lang/lang.ts";
import { reasonWords } from "../src/web/lib/tools.reason.words.ts";
import { withReason } from "../src/web/lib/tools.toolbox.words.ts";

// A run line keeps the English sentence it was stopped with; each one the source can write needs words.

/** The files whose sentences are thrown while a run is on, so end up in its line. */
const SOURCES = ["toolbox.host.exec.ts", "toolbox.run.ts", "toolbox.spawn.ts", "confine.check.ts", "confine.hidden.ts", "confine.survivors.ts"];
/** Caught where thrown and said again in another sentence. */
const INNER = new Set(["a link"]);

/** Values a rule tells apart, by the name that stands in the sentence. */
const VALUES: Record<string, string[]> = { kind: ["folder", "file"] };

/** Where the code starting at `from` ends: at the first `,`, `)`, `}` or `;` outside brackets and texts. */
function endOf(source: string, from: number): number {
  let depth = 0;
  for (let i = from; i < source.length; i++) {
    const c = source[i]!;
    if (c === '"' || c === "'" || c === "`") i = closing(source, i);
    else if ("([{".includes(c)) depth++;
    else if (depth && ")]}".includes(c)) depth--;
    else if (!depth && ",)};".includes(c)) return i;
  }
  return source.length;
}

/** The index of the quote that closes the text opened at `open`. */
function closing(source: string, open: number): number {
  let i = open + 1;
  for (; i < source.length && source[i] !== source[open]; i++) {
    if (source[i] === "\\") i++;
    else if (source[open] === "`" && source.startsWith("${", i)) i = endOf(source, i + 2);
  }
  return i;
}

/** The texts an expression can give, with "1" for each value filled in at run time. */
function texts(code: string): string[] {
  const expression = code.trim();
  const branches = /\?\s*("[^"]*"|`[^`]*`)\s*:\s*("[^"]*"|`[^`]*`)$/.exec(expression);
  if (branches) return [...texts(branches[1]!), ...texts(branches[2]!)];
  if (!/^["`]/.test(expression) || closing(expression, 0) !== expression.length - 1) return VALUES[expression] ?? ["1"];
  let out = [""];
  for (let i = 1; i < expression.length - 1; i++) {
    let values = [expression[i]!];
    if (expression[0] === "`" && expression.startsWith("${", i)) {
      const end = endOf(expression, i + 2);
      values = texts(expression.slice(i + 2, end));
      i = end;
    } else if (expression[i] === "\\") values = [expression[++i]!];
    out = out.flatMap((head) => values.map((value) => head + value));
  }
  return out;
}

/** `Refused(…)`, `Error(…)`, `cannot(…)` and `why:` / `detail:` of a result. */
function sentencesIn(source: string): string[] {
  const said = source.matchAll(/(?:\bnew (?:Refused|Error)\(|\bcannot\(|\b(?:why|detail): )/g);
  return [...said].flatMap((m) => {
    const from = m.index + m[0].length;
    // A text with no word of its own only passes another sentence on.
    return texts(source.slice(from, endOf(source, from))).filter((t) => /[a-z]{3}/i.test(t) && !INNER.has(t));
  });
}

const read = (file: string) => Bun.file(join(import.meta.dir, "..", "src", "toolbox", file)).text();

afterEach(() => setCurrentLang("en"));

describe("why a run was refused, in plain words", () => {
  test("every sentence in the source has words in both languages", async () => {
    const all = (await Promise.all(SOURCES.map(async (file) => sentencesIn(await read(file)).map((s) => `${file}: ${s}`)))).flat();
    expect(all.length).toBeGreaterThan(30);
    for (const lang of ["en", "id"] as const) {
      setCurrentLang(lang);
      expect(all.filter((line) => !reasonWords(line.slice(line.indexOf(": ") + 2)))).toEqual([]);
    }
  });

  test("the walk reads each way a sentence is written", () => {
    const found = sentencesIn('new Refused(`a ${ok ? "good" : "bad"} day`); cannot("not today"); const r = { detail: "too late" }; new Error(`${x}.`);');
    expect(found).toEqual(["a good day", "a bad day", "not today", "too late"]);
  });

  test("the two about a hidden test and the web", async () => {
    const hidden = `case 3 was refused by the limits. The output is hidden, because the tool uses the web and your role may not.`;
    expect(await read("toolbox.host.checks.ts")).toContain("your role may not use the web.");
    expect(withReason("Refused", hidden)).toContain("what it printed stays hidden");
    expect(withReason("Refused", "your role may not use the web.")).toBe("Refused: this agent may not use the internet, and the tool does.");
    setCurrentLang("id");
    expect(withReason("Ditolak", hidden)).toContain("tetap disembunyikan");
    expect(withReason("Ditolak", "your role may not use the web.")).toContain("tidak boleh memakai internet");
  });

  test("a sentence nobody gave words stays as the app's own note", () => {
    expect(withReason("Refused", "something new")).toBe('Refused. The app\'s own note: "something new"');
  });
});
