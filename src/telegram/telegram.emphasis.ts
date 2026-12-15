// Bold, italic and strike for one line of already escaped text, in one linear pass. A marker opens or closes only when it
// does not touch a word character on its outer side, so identifiers (`__init__`, `mcp__a__b`, `src/**/*.ts`) stay as
// written. Pairs are matched like a stack: a pair never crosses another, and a marker left unmatched stays literal.

type Kind = "**" | "*" | "_" | "~~";
const TAGS: Record<Kind, string> = { "**": "b", "*": "i", "_": "i", "~~": "s" };
const WORD_RE = /[\p{L}\p{N}]/u;
const SPACE_RE = /\s/;

type Role = "open" | "close" | "literal";
interface Unit { kind: Kind; role: Role }
interface Run { from: number; to: number; ids: number[] }

/** The marker units of a run of `n` marker characters; a lone `*` goes last when opening and first when closing, so `***x***` nests. */
function unitsOf(ch: string, n: number, closing: boolean): Kind[] {
  if (ch === "_") return n === 1 ? ["_"] : []; // "__x__" is not bold: only a lone underscore is italic
  if (ch === "~") return n >= 2 ? ["~~"] : [];
  const pairs: Kind[] = Array.from({ length: Math.floor(n / 2) }, () => "**" as const);
  return n % 2 ? (closing ? ["*", ...pairs] : [...pairs, "*"]) : pairs;
}

/** Wraps matched emphasis markers in Telegram tags. `s` must already be HTML-escaped and have no tags. */
export function emphasize(s: string): string {
  if (!/[*_~]/.test(s)) return s;
  const units: Unit[] = [];
  const runs: Run[] = [];
  const dead = new Set<number>(); // openers discarded because a pair closed around them
  const stack: number[] = []; // openers still waiting for a closer
  const byKind: Record<Kind, number[]> = { "**": [], "*": [], "_": [], "~~": [] };
  const top = (k: Kind): number | undefined => {
    const list = byKind[k];
    while (list.length && dead.has(list[list.length - 1]!)) list.pop();
    return list[list.length - 1];
  };
  const add = (kind: Kind, role: Role): number => units.push({ kind, role }) - 1;
  for (let i = 0; i < s.length; i++) {
    const ch = s[i]!;
    if (ch !== "*" && ch !== "_" && ch !== "~") continue;
    let j = i;
    while (s[j + 1] === ch) j++;
    const prev = i > 0 ? s[i - 1]! : " ";
    const next = j + 1 < s.length ? s[j + 1]! : " ";
    const canOpen = !SPACE_RE.test(next) && !WORD_RE.test(prev) && !(ch === "*" && "/\\.".includes(prev));
    const canClose = !SPACE_RE.test(prev) && !WORD_RE.test(next);
    const closing = canClose ? unitsOf(ch, j - i + 1, true) : [];
    const run: Run = { from: i, to: j, ids: [] };
    if (closing.some((k) => top(k) !== undefined)) {
      for (const kind of closing) {
        const open = top(kind);
        if (open === undefined) { run.ids.push(add(kind, "literal")); continue; }
        byKind[kind].pop();
        while (stack[stack.length - 1] !== open) dead.add(stack.pop()!); // a pair that would cross stays literal
        stack.pop();
        units[open]!.role = "open";
        run.ids.push(add(kind, "close"));
      }
    } else if (canOpen) {
      for (const kind of unitsOf(ch, j - i + 1, false)) {
        const id = add(kind, "literal"); // becomes "open" only once its closer is found
        stack.push(id);
        byKind[kind].push(id);
        run.ids.push(id);
      }
    }
    runs.push(run);
    i = j;
  }
  let out = "";
  let pos = 0;
  for (const r of runs) {
    out += s.slice(pos, r.from);
    let left = r.to - r.from + 1;
    for (const id of r.ids) {
      const u = units[id]!;
      out += u.role === "literal" ? u.kind : u.role === "open" ? `<${TAGS[u.kind]}>` : `</${TAGS[u.kind]}>`;
      left -= u.kind.length;
    }
    out += s[r.from]!.repeat(Math.max(0, left));
    pos = r.to + 1;
  }
  return out + s.slice(pos);
}
