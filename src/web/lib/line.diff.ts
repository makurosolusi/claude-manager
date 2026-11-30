/** One line of a diff: "+" added, "-" removed, " " unchanged. */
export interface DiffLine { op: "+" | "-" | " "; text: string }

/** Above this many table cells (a.lines * b.lines) the diff is skipped; the table costs 4 bytes per cell. */
export const MAX_DIFF_CELLS = 4_000_000;
export const TOO_LARGE_TEXT = "Too large to compare";

/** Line diff of `a` into `b` by longest common subsequence; null when the pair is over MAX_DIFF_CELLS. */
export function diffLines(a: string, b: string): DiffLine[] | null {
  const x = a.split("\n");
  const y = b.split("\n");
  if (x.length * y.length > MAX_DIFF_CELLS) return null;
  const w = y.length + 1;
  const t = new Uint32Array((x.length + 1) * w);
  for (let i = x.length - 1; i >= 0; i--) {
    for (let j = y.length - 1; j >= 0; j--) t[i * w + j] = x[i] === y[j] ? t[(i + 1) * w + j + 1]! + 1 : Math.max(t[(i + 1) * w + j]!, t[i * w + j + 1]!);
  }
  const out: DiffLine[] = [];
  let i = 0;
  let j = 0;
  while (i < x.length || j < y.length) {
    if (i < x.length && j < y.length && x[i] === y[j]) out.push({ op: " ", text: x[i++]! }), j++;
    else if (j < y.length && (i === x.length || t[i * w + j + 1]! >= t[(i + 1) * w + j]!)) out.push({ op: "+", text: y[j++]! });
    else out.push({ op: "-", text: x[i++]! });
  }
  return out;
}
