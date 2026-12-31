import { redactSecrets } from "../policy/secret.redact.ts";
import type { HangRow } from "./tasks.hanging.ts";
import { sizeWords } from "./tasks.size.ts";
import { taskRef } from "./tasks.types.ts";

// What request_file and tasks_close add about the order of the work: where a request stands, and when only hard work is left.

const TITLE_MAX = 60;
/** Requests one sentence names; the rest is counted. */
const NAMED_MAX = 5;

/** `T-9 "title"` on one line, masked and cut. */
export function namedRow(r: Pick<HangRow, "id" | "title">, max = TITLE_MAX): string {
  const title = redactSecrets(r.title.replace(/\s+/g, " ").trim());
  return `${taskRef(r.id)} "${title.length > max ? `${title.slice(0, max)}…` : title}"`;
}

const some = (all: readonly string[]): string =>
  all.slice(0, NAMED_MAX).join(", ") + (all.length > NAMED_MAX ? ` and ${all.length - NAMED_MAX} more` : "");

/** One sentence about the size and place of `id` among the open rows of its chat; empty when it is not among them. */
export function placeWords(rows: readonly HangRow[], id: number): string {
  const i = rows.findIndex((r) => r.id === id);
  const row = rows[i];
  if (!row) return "";
  const place = `Size: ${sizeWords(row) || row.size}; place ${row.pos} of ${row.of}`;
  const others = (part: readonly HangRow[], size: HangRow["size"]) => part.filter((r) => r.kind === "request" && r.size === size && r.id !== row.parentId);
  if (row.size === "light") {
    const hard = others(rows.slice(i + 1), "hard")[0];
    return hard ? `${place}, before the hard ${namedRow(hard)}.` : `${place}.`;
  }
  const light = row.size === "hard" ? others(rows.slice(0, i), "light").filter((r) => r.turn === "manager" || r.turn === "working") : [];
  return light.length ? `${place}; ${light.length} light ${light.length === 1 ? "one goes" : "ones go"} first: ${some(light.map((r) => taskRef(r.id)))}.` : `${place}.`;
}

/** What to tell the owner when every request still in work or waiting for the manager is hard; else empty. */
export function onlyHardWords(rows: readonly HangRow[]): string {
  const left = rows.filter((r) => r.kind === "request" && (r.turn === "manager" || r.turn === "working"));
  if (!left.length || left.some((r) => r.size !== "hard")) return "";
  return `Only hard work is left: ${some(left.map((r) => `${namedRow(r)} (${sizeWords(r)})`))}. `
    + "Tell him in one line what is ready and what is left, so he can choose a release without it.";
}
