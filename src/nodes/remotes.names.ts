import { chmodSync, mkdirSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { CliError } from "../cli.error.ts";
import { nodesDir } from "./nodes.paths.ts";

// On a remote: the <label>.localhost names its dashboard answers to through a tunnel. A laptop registers its label with
// `nodes label <label>` over ssh (owner only), so only names the owner chose are accepted, never any *.localhost.

/** Most labels kept; the newest win, so a laptop that renames its remotes a lot cannot grow the file. */
export const MAX_HOST_LABELS = 16;
/** One DNS label: a-z0-9-, 1-63 chars, no '-' at either end (lowercase only; Host matching lowercases first). */
export const HOST_LABEL_RE = /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/;

/** Path of the label list. */
export const hostLabelsFile = () => join(nodesDir(), "host-labels.json");

/** Parsed file keyed by its mtime and size, so the guard re-reads it only after a write (by any process). */
let cache: { key: string; labels: ReadonlySet<string> } | null = null;

/** The registered labels; a missing file is none. Reads the file only when its mtime or size changed. An unreadable file counts as none and is logged. */
export function hostLabels(): ReadonlySet<string> {
  const path = hostLabelsFile();
  let key: string;
  try {
    const st = statSync(path);
    key = `${st.mtimeMs}:${st.size}`;
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code !== "ENOENT") console.error(`nodes: cannot stat ${path}, no .localhost names accepted: ${(err as Error).message}`);
    return new Set();
  }
  if (cache?.key === key) return cache.labels;
  let labels = new Set<string>();
  try {
    const list = (JSON.parse(readFileSync(path, "utf8")) as { labels?: unknown }).labels;
    if (Array.isArray(list)) labels = new Set(list.filter((l): l is string => typeof l === "string" && HOST_LABEL_RE.test(l)));
  } catch (err) {
    console.error(`nodes: ignoring ${path}, no .localhost names accepted: ${(err as Error).message}`);
  }
  cache = { key, labels };
  return labels;
}

/** Registers `label` (moved to newest when already known); keeps the newest MAX_HOST_LABELS. Returns the list. */
export function addHostLabel(label: string): string[] {
  if (!HOST_LABEL_RE.test(label)) throw new CliError(`invalid label ${JSON.stringify(label.slice(0, 70))}: expected a-z 0-9 - (1-63, no leading or trailing -)`);
  const labels = [...[...hostLabels()].filter((l) => l !== label), label].slice(-MAX_HOST_LABELS);
  const path = hostLabelsFile();
  const tmp = `${path}.${process.pid}.${Bun.randomUUIDv7()}.tmp`;
  mkdirSync(nodesDir(), { recursive: true, mode: 0o700 });
  try {
    writeFileSync(tmp, `${JSON.stringify({ labels })}\n`, { mode: 0o600 });
    chmodSync(tmp, 0o600);
    renameSync(tmp, path);
  } catch (err) {
    rmSync(tmp, { force: true });
    throw new CliError(`write ${path}: ${(err as Error).message}`, 1, "server");
  }
  cache = null;
  return labels;
}
