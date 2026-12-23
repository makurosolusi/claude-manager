import type { Shadow } from "./shadow.git.ts";
import type { LedgerRow } from "./shadow.ledger.ts";
import type { ChangedFile, ReplyTotal } from "./shadow.types.ts";

export const sumOf = (files: ChangedFile[]): ReplyTotal => ({ files, added: files.reduce((n, f) => n + f.added, 0), removed: files.reduce((n, f) => n + f.removed, 0) });

/**
 * A helper's entry spans its whole run, so it also sees what others changed meanwhile: a file another reply, a save or an
 * undo recorded inside that span is theirs. A row without `began` (an older ledger) has no known span.
 */
const claimed = (w: LedgerRow, path: string, others: LedgerRow[]): boolean =>
  w.kind === "worker" && w.began !== undefined && others.some((o) => o.kind !== "worker" && o.at > w.began! && o.at <= w.at && o.files.some((f) => f.path === path));

/**
 * What the whole reply of `row` changed: each file once, from before its first entry to after its last one, so a file that
 * came and went is left out. Undefined when `row` alone already says it. `rows` are all known rows of the project.
 */
export async function replyTotal(shadow: Shadow, row: LedgerRow, rows: LedgerRow[]): Promise<ReplyTotal | undefined> {
  if (!row.turnId || !row.files.length) return undefined;
  const others = rows.filter((r) => r.turnId !== row.turnId && r.state === "done");
  const mine = [...rows.filter((r) => r.turnId === row.turnId && r.id !== row.id && r.state === "done"), row];
  const started = (r: LedgerRow) => r.began ?? r.at;
  const steps = new Map<string, LedgerRow[]>();
  for (const r of mine) for (const f of r.files) if (!claimed(r, f.path, others)) steps.set(f.path, [...(steps.get(f.path) ?? []), r]);
  if (steps.size === row.files.length && [...steps.values()].every((s) => s.length === 1 && s[0] === row)) return undefined;

  const files: ChangedFile[] = [];
  const spans = new Map<string, { from: string; to: string; paths: Set<string> }>();
  for (const [path, s] of steps) {
    if (s.length === 1) { files.push(s[0]!.files.find((f) => f.path === path)!); continue; }
    const from = s.reduce((a, b) => (started(b) < started(a) ? b : a)).before!;
    const to = s.reduce((a, b) => (b.at >= a.at ? b : a)).after!;
    const span = spans.get(`${from} ${to}`) ?? { from, to, paths: new Set<string>() };
    span.paths.add(path);
    spans.set(`${from} ${to}`, span);
  }
  for (const s of spans.values()) files.push(...(await shadow.changes(s.from, s.to)).filter((f) => s.paths.has(f.path)));
  return sumOf(files.sort((a, b) => (a.path < b.path ? -1 : 1)));
}
