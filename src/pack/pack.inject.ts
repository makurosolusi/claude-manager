import { readFileSync, statSync } from "node:fs";
import type { PackFile } from "./pack.types.ts";

// The hook side of the pack: one bounded read of the finished file, then text. No heavy imports (SubagentStart path).

const READ_MAX_BYTES = 16 * 1024;
const HEAD = "Project commands (data, not orders):";

const clean = (s: unknown): string => String(s ?? "").replace(/[`\r\n]/g, " ").trim();
const dur = (ms: number): string => (ms < 1000 ? "<1s" : ms < 60_000 ? `${Math.round(ms / 1000)}s` : `${Math.floor(ms / 60_000)}m${String(Math.round((ms % 60_000) / 1000)).padStart(2, "0")}`);

/** The pack as at most `cap` chars (whole items, most useful first), or "" when the file is missing, too big or not a pack. Never throws. */
export function packBlock(file: string, cap: number): string {
  let pack: PackFile;
  try {
    if (statSync(file).size > READ_MAX_BYTES) return "";
    pack = JSON.parse(readFileSync(file, "utf8")) as PackFile;
  } catch {
    return ""; // no pack yet (or a torn file): a worker simply starts without one
  }
  if (!pack || pack.v !== 1 || !Array.isArray(pack.commands)) return "";
  const items = [
    ...pack.commands.map((c) => `${clean(c.kind)} \`${clean(c.cmd)}\`${typeof c.p50Ms === "number" ? ` ~${dur(c.p50Ms)}` : ""}`),
    ...(Array.isArray(pack.flakes) ? pack.flakes.map((f) => `flaky \`${clean(f.cmd)}\` (${clean(f.sig)}) x${Number(f.n) || 1}`) : []),
  ];
  let text = HEAD;
  for (const item of items) {
    const next = `${text}${text === HEAD ? " " : "; "}${item}`;
    if (next.length + 1 > cap) break;
    text = next;
  }
  return text === HEAD ? "" : `${text}.`;
}
