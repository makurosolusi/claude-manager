import { statSync } from "node:fs";
import { isAbsolute, relative } from "node:path";
import { stripAnsi } from "../host/pty.process.ts";
import { confine } from "./workspace.path.ts";

// What a shell's output tells the page: a server port, an error that names a file, a failed test. Pure rules, no LLM.

export type ShellHint =
  | { kind: "port"; port: number; url: string }
  | { kind: "error"; text: string; file: string; line: number; col?: number }
  | { kind: "test-fail"; text: string }
  /** An agent (`by`, its call name) ran `text` (cut for display) in its own shell, prefilled it as a suggestion, or pressed ctrl-c, through the MCP terminal tools. */
  | { kind: "agent-input"; by: string; text: string; verb?: "ran" | "suggests" | "interrupted" };

/** The same hint text inside this window is reported once. */
export const HINT_DEDUP_MS = 30_000;
const MAX_TEXT = 300;
const MAX_PENDING = 4096; // a line longer than this is not a log line worth reading
const MAX_SEEN = 200;

const URL_RE = /\bhttps?:\/\/(?:localhost|127\.0\.0\.1|0\.0\.0\.0|\[::1?\]):(\d{2,5})(?:\/[^\s"'<>)\]]*)?/i;
const FILE_RE = /((?:\/?[\w.@+-]+\/)*[\w.@+-]+\.(?:tsx?|jsx?|mjs|cjs|mts|cts|py|rs|go|vue|svelte|css|scss|json|html|rb|php)):(\d+)(?::(\d+))?/;
const TEST_FAIL_RE = /^\s*(?:\(fail\)|FAIL\b|✗|✕|×)|\b[1-9]\d* (?:failed|fail)\b/;
const MAX_PORT = 65535;
const SGR_RE = /\x1b\[[0-9;]*m/g; // stripAnsi turns other CSI into a space; colours must vanish so Vite's bold port stays in its URL

const STAT_TTL_MS = 5000;
const MAX_STATS = 500;
const stats = new Map<string, { at: number; rel: string | null }>();

/** `file` as a path relative to `root` when it is an existing regular file inside it, else null; answers are cached for 5 s so a noisy log does not stat per line. */
function projectFile(root: string, file: string): string | null {
  const key = `${root}\0${file}`;
  const hit = stats.get(key);
  if (hit && Date.now() - hit.at < STAT_TTL_MS) return hit.rel;
  const rel = lookup(root, file);
  if (stats.size >= MAX_STATS) stats.delete(stats.keys().next().value!);
  stats.set(key, { at: Date.now(), rel });
  return rel;
}

function lookup(root: string, file: string): string | null {
  try {
    const rel = isAbsolute(file) ? relative(root, file) : file.replace(/^\.\//, "");
    if (!rel || rel.startsWith("..")) return null;
    return statSync(confine(root, rel, false)).isFile() ? rel : null;
  } catch {
    return null; // missing, unreadable or outside the root: it is just not a hint
  }
}

/** The hint of one output line (ANSI already stripped), or null. */
export function hintOfLine(line: string, root: string): ShellHint | null {
  const text = line.trim().slice(0, MAX_TEXT);
  if (!text) return null;
  const url = URL_RE.exec(text);
  const port = url ? Number(url[1]) : 0;
  if (url && port > 0 && port <= MAX_PORT) return { kind: "port", port, url: url[0].replace("0.0.0.0", "localhost").replace(/\[::1?\]/, "localhost") };
  const at = FILE_RE.exec(text);
  const file = at ? projectFile(root, at[1]!) : null;
  if (at && file) return { kind: "error", text, file, line: Number(at[2]), ...(at[3] ? { col: Number(at[3]) } : {}) };
  return TEST_FAIL_RE.test(text) ? { kind: "test-fail", text } : null;
}

/** Feeds raw output chunks, returns the new hints; keeps the partial last line and a 30 s dedup of identical text. */
export function createHintScanner(root: string, now: () => number = Date.now) {
  const decoder = new TextDecoder();
  const seen = new Map<string, number>();
  let pending = "";
  return {
    feed(chunk: Uint8Array): ShellHint[] {
      const lines = stripAnsi((pending + decoder.decode(chunk, { stream: true })).replace(SGR_RE, "")).split(/\r\n|\n|\r/);
      pending = (lines.pop() ?? "").slice(-MAX_PENDING);
      const out: ShellHint[] = [];
      for (const line of lines) {
        const hint = hintOfLine(line, root);
        if (!hint) continue;
        const key = hint.kind === "port" ? `port:${hint.port}` : hint.text;
        const t = now();
        if (t - (seen.get(key) ?? -Infinity) < HINT_DEDUP_MS) continue;
        if (seen.size >= MAX_SEEN) seen.delete(seen.keys().next().value!);
        seen.set(key, t);
        out.push(hint);
      }
      return out;
    },
  };
}
