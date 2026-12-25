// What a component can put on screen, read from its source: for the tests on words (web.words.test.ts) and languages (web.lang.test.ts).

const tsxCode = new Bun.Transpiler({ loader: "tsx" });
const tsCode = new Bun.Transpiler({ loader: "ts" });
/** A `.ts` file with `<T>` generics is no TSX: it is read as TypeScript, which throws for a source that is neither. */
const toJs = (source: string): string => {
  try { return tsxCode.transformSync(source); } catch { return tsCode.transformSync(source); }
};
/** What stands before a string nobody sees: a class, an id, a comparison, a log line, a value of the code. */
const NOT_SHOWN = /(?:\b(?:className|id|key|href|htmlFor|name|type|role|kind|value|rel|method)|"(?:data-[\w-]+|aria-(?:controls|labelledby|describedby|keyshortcuts))"): $|(?:\bcn|\blazyPage|console\.\w+|\bError|querySelector|querySelectorAll|closest|includes|from|import)\s?\($|[=!]==? $|\[$|\bcase $|\.displayName = $|\bthis\.name = $|[A-Z]_PREFIX = $/;
/** Values that look like words: an HTTP method as the first argument of a call, a header's name as a key, a media query, a list of DOM tag names. */
const isCode = (text: string, before: string, after: string): boolean =>
  (/^(?:GET|PUT|POST|PATCH|DELETE)$/.test(text) && before.endsWith("(") && after === ",") ||
  (/^[A-Z][A-Za-z]*(?:-[A-Z][A-Za-z]*)+$/.test(text) && after === ":") ||
  /^calc\([\d\s.%+*/pxrem-]+\)$/.test(text) ||
  /^repeat\(auto-fill, minmax\(min\([\w%, ]+\), 1fr\)\)$/.test(text) ||
  /^\([a-z-]+: [\w.%-]+\)(?: and \([a-z-]+: [\w.%-]+\))*$/.test(text) ||
  (/^[A-Z]+$/.test(text) && /\[(?:"[A-Z]+", )+$/.test(before));
/** Words, not a value of the code: two of them, a capital first, or a sentence mark. */
const isWords = (text: string) => /^[A-Z]/.test(text) || /^\S+( \S+)+$/.test(text) || /[.,:?!…]$/.test(text);
/** `words(` as a call of its own (src/lang/lang.ts). */
const TABLE = /(?:^|[^\w.$])words\($/;

/**
 * Every string `tsx` can show. Bun drops the comments and types and turns JSX into calls; what is left are the strings of plain code.
 * `outsideTables`: only those that stand in no `words(…)` table. A single lower-case word is taken for a value of the code.
 */
export function shownStrings(tsx: string, outsideTables = false): string[] {
  const js = toJs(tsx);
  const out: string[] = [];
  let i = 0;
  /** Open round brackets, and at which of them a word table began. */
  let open = 0;
  let table: number | null = null;
  const add = (from: number, raw: string) => {
    if (table !== null) return;
    const text = raw.replace(/\\n|\s+/g, " ").trim();
    const before = js.slice(Math.max(0, from - 60), from);
    if (text && (isWords(text) || /\bplural\([^()]*, $/.test(before)) && !NOT_SHOWN.test(before) && !isCode(text, before, js[i + 1] ?? "")) out.push(text);
  };
  /** A quote or slash this reader never saw closed: it read something wrongly, so what it found cannot be trusted. */
  const unclosed = (what: string, from: number): Error => new Error(`shownStrings: ${what} never closed, at: ${js.slice(from, from + 60)}`);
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
        while (i < js.length && js[i] !== c) i += js[i] === "\\" ? 2 : 1;
        if (i >= js.length) throw unclosed("string", from);
        add(from, js.slice(from + 1, i));
      } else if (c === "`") template();
      else if (c === "/" && /(?:[(=,:!&|?{};[]|=>|return)\s*$/.test(js.slice(Math.max(0, i - 10), i))) {
        const from = i;
        for (let set = false; ++i < js.length && (set || js[i] !== "/"); ) { if (js[i] === "\\") i++; else if (js[i] === "[") set = true; else if (js[i] === "]") set = false; }
        if (i >= js.length) throw unclosed("regular expression", from);
      }
    }
  };
  const template = (): void => {
    const start = i++;
    let words = "";
    for (; i < js.length && js[i] !== "`"; i++) {
      if (js[i] === "\\") words += js[++i];
      else if (js[i] === "$" && js[i + 1] === "{") { i += 2; code(true); words += "9"; } else words += js[i];
    }
    if (i >= js.length) throw unclosed("template", start);
    add(start, words);
  };
  code(false);
  return out;
}
