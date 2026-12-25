import { mkdirSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { appDir } from "../app.paths.ts";
import { atomicWrite } from "../server/workspace.atomic.ts";
import { beat, emptyState, hear, type WindowsState } from "./windows.rules.ts";

// A small JSON file, not the database: the hooks that tell managers read it, and they open no sqlite.

export const windowsPath = () => join(appDir(), "windows", "gaps.json");

/** null = no window has ever been recorded. Throws on a file that can't be read. */
export function readWindows(): WindowsState | null {
  try {
    const raw = JSON.parse(readFileSync(windowsPath(), "utf8")) as WindowsState;
    if (raw?.version !== 1) throw new Error("unknown format");
    return raw;
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === "ENOENT") return null;
    throw err;
  }
}

export function writeJson(path: string, value: unknown): void {
  mkdirSync(dirname(path), { recursive: true, mode: 0o700 });
  atomicWrite(path, Buffer.from(`${JSON.stringify(value)}\n`), { mode: 0o600 });
}

export interface RecorderDeps { now?: () => number; log?: (line: string) => void }

/**
 * The dashboard's side. Frames are only noted in memory; the file is written on a hello (`at once`) and on each tick,
 * so the socket path stays cheap. It never throws: a failure is one log line until a write works again.
 */
export function createWindowRecorder({ now = Date.now, log = console.warn }: RecorderDeps = {}) {
  const pending = new Map<string, number>();
  let failed = false;
  const flush = () => {
    try {
      let state: WindowsState | null = null;
      try {
        state = readWindows();
      } catch (err) {
        log(`dashboard: windows/gaps.json unreadable (${(err as Error).name}); starting it over`);
      }
      if (!state && !pending.size) return;
      state ??= emptyState();
      for (const [kind, at] of [...pending].sort((a, b) => a[1] - b[1])) hear(state, kind, at);
      pending.clear();
      beat(state, now());
      writeJson(windowsPath(), state);
      failed = false;
    } catch (err) {
      if (!failed) log(`dashboard: record connected windows: ${(err as Error).message}`);
      failed = true;
    }
  };
  return {
    heard(kind: string | null | undefined, atOnce = false): void {
      if (!kind) return;
      pending.set(kind, now());
      if (atOnce) flush();
    },
    flush,
  };
}
