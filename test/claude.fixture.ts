import type { Database } from "bun:sqlite";
import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { openDb } from "../src/db/db.schema.ts";
import type { ApiModule } from "../src/server/api.routes.ts";
import type { WriteSession } from "../src/server/write.guard.ts";

// Shared fixture for the claude.* tests: files in the temp home, a known project, and module calls. Test-only values.

export const PORT = 5761;
export const BASE = `http://127.0.0.1:${PORT}`;
export const TOKEN = "c".repeat(64); // test-only token
export const RW: WriteSession = { readOnly: false, token: TOKEN };
export const RO: WriteSession = { readOnly: true, token: null };

/** Writes `data` (JSON unless a string) to `path`, creating dirs. */
export function put(path: string, data: unknown): string {
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, typeof data === "string" ? data : `${JSON.stringify(data, null, 2)}\n`);
  return path;
}

/** A git project under the temp home, registered as a recent ingest cwd. */
export function makeProject(home: string, name = "proj"): { db: Database; cwd: string } {
  const cwd = join(home, "code", name);
  mkdirSync(join(cwd, ".git"), { recursive: true });
  const db = openDb();
  db.run("INSERT OR REPLACE INTO sessions (id, project_cwd, last_ts) VALUES (?, ?, ?)", [`s-${name}`, cwd, new Date().toISOString()]);
  return { db, cwd };
}

export const projectQuery = (cwd: string | null) => (cwd === null ? "" : `?project=${encodeURIComponent(cwd)}`);

/** GET through a module's read, as dashboard.api does. */
export async function get(mod: ApiModule, db: Database, path: string): Promise<Response> {
  const res = await mod.read(db, new URL(`${BASE}${path}`));
  if (!res) throw new Error(`module did not answer GET ${path}`);
  return res;
}

export interface WriteOver { headers?: Record<string, string>; session?: WriteSession }

/** A write with a valid Origin and token unless overridden. */
export function write(mod: ApiModule, db: Database, method: string, path: string, body?: unknown, over: WriteOver = {}): Promise<Response> {
  const url = new URL(`${BASE}${path}`);
  return mod.write(
    new Request(url, {
      method,
      headers: { origin: BASE, "x-cm-token": TOKEN, ...(body !== undefined ? { "content-type": "application/json" } : {}), ...over.headers },
      body: body === undefined ? undefined : JSON.stringify(body),
    }),
    db, url.pathname, over.session ?? RW, PORT,
  );
}
