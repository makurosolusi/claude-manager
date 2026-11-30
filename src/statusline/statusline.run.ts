import { writeSync } from "node:fs";
import { readFacts } from "./statusline.facts.ts";
import { FALLBACK, renderStatusLine, type StatusLineStyle } from "./statusline.render.ts";

// `claude-manager statusline`, the command Claude Code runs. A non-zero exit or no output blanks the line and a slow run
// holds up the next one (docs, 2026-11-30), so every failure ends in one plain line and exit code 0, within a hard limit.

const MAX_STDIN_BYTES = 1024 * 1024;
const STDIN_LIMIT_MS = 400;
/** Reading takes a few ms; this only cuts off a disk that hangs. */
const FACTS_LIMIT_MS = 250;

const after = <T>(ms: number, value: T) => new Promise<T>((r) => setTimeout(() => r(value), ms));

/** Stdin as text; null when it is a terminal, too big or late. */
async function stdin(): Promise<string | null> {
  if (process.stdin.isTTY) return null;
  const chunks: Uint8Array[] = [];
  let size = 0;
  const read = async () => {
    for await (const c of Bun.stdin.stream()) {
      size += c.length;
      if (size > MAX_STDIN_BYTES) return null;
      chunks.push(c);
    }
    return Buffer.concat(chunks).toString("utf8");
  };
  return Promise.race([read(), after(STDIN_LIMIT_MS, null)]);
}

async function lines(): Promise<string[]> {
  const text = await stdin();
  const input: unknown = text === null ? null : JSON.parse(text);
  if (!input || typeof input !== "object" || Array.isArray(input)) return [FALLBACK];
  // Past the limit nothing is known about privacy either, so the project stays out.
  const late = { facts: { privacy: true }, style: "standard" as StatusLineStyle };
  const { facts, style } = await Promise.race([readFacts(input).catch(() => late), after(FACTS_LIMIT_MS, late)]);
  const plain = !!process.env.NO_COLOR || process.env.TERM === "dumb";
  return renderStatusLine(input, facts, { style, columns: Number(process.env.COLUMNS) || undefined, color: !plain, links: process.env.TERM !== "dumb" });
}

/** Prints the status line and ends the process: a hung read must not keep it open. */
export async function runStatusLine(): Promise<never> {
  const out = await lines().catch(() => [FALLBACK]);
  try {
    writeSync(1, `${out.join("\n")}\n`);
  } catch {
    // Claude Code cancelled this run and closed the pipe: nobody is left to tell.
  }
  process.exit(0);
}
