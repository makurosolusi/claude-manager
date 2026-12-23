// What a component can put on screen, read from its source: for the tests on words (web.words.test.ts) and languages (web.lang.test.ts).

const transpiler = new Bun.Transpiler({ loader: "tsx" });
/** What stands before a string nobody sees: a class, an id, a comparison, a log line. */
const NOT_SHOWN = /(?:\b(?:className|id|key|href|htmlFor|name|type|role|kind|value)|"(?:data-[\w-]+|aria-(?:controls|labelledby|describedby))"): $|(?:\bcn|console\.\w+|\bError|querySelector|querySelectorAll|closest|from|import)\s?\($|[=!]==? $|\[$/;
/** Words, not a value of the code: two of them, a capital first, or a sentence mark. */
const isWords = (text: string) => /^[A-Z]/.test(text) || /^\S+( \S+)+$/.test(text) || /[.,:?!…]$/.test(text);
/** `words(` as a call of its own (src/lang/lang.ts). */
const TABLE = /(?:^|[^\w.$])words\($/;

/**
 * Every string `tsx` can show. Bun drops the comments and types and turns JSX into calls; what is left are the strings of plain code.
 * `outsideTables`: only those that stand in no `words(…)` table. A single lower-case word is taken for a value of the code.
 */
export function shownStrings(tsx: string, outsideTables = false): string[] {
  const js = transpiler.transformSync(tsx);
  const out: string[] = [];
  let i = 0;
  /** Open round brackets, and at which of them a word table began. */
  let open = 0;
  let table: number | null = null;
  const add = (from: number, raw: string) => {
    if (table !== null) return;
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
      else if (c === "(") {
        if (outsideTables && table === null && TABLE.test(js.slice(Math.max(0, i - 6), i + 1))) table = open;
        open++;
      } else if (c === ")") {
        if (--open === table) table = null;
      } else if (c === '"' || c === "'") {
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
