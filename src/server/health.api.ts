import type { Database } from "bun:sqlite";
import pkg from "../../package.json" with { type: "json" };
import { pingHost } from "../host/host.client.ts";
import { openTasksDb } from "../tasks/tasks.db.ts";
import { type HealthCheck, type HealthCheckId, HEALTH_PATH } from "../update/update.health.ts";
import type { ApiModule } from "./api.routes.ts";
import { isLocal } from "./claude.auth.api.ts";
import { trim } from "./policy.api.ts";
import { sessionsResponse } from "./sessions.api.ts";

// GET /api/health: does this version really work (engine, data, page)? The update run asks it before and after the swap
// (update/update.health.ts). This computer only, and `why` is a fixed phrase: no path, name, id or content.

const CHECK_TIMEOUT_MS = 2_000;
const FORBIDDEN = 403;
const SCRIPT_SRC = /<script\b[^>]*?\ssrc=["']([^"']+)["']/i;

export interface HealthDeps {
  /** The running host's version, or null when it is down. */
  hostVersion: () => Promise<string | null>;
  /** Throws when the task database can't be opened. */
  openTasks: () => void;
  fetch: (url: URL, signal: AbortSignal) => Promise<Response>;
}

const REAL: HealthDeps = {
  hostVersion: async () => (await pingHost({ timeoutMs: CHECK_TIMEOUT_MS }))?.version ?? null,
  openTasks: () => openTasksDb().close(),
  fetch: (url, signal) => fetch(url, { signal, redirect: "manual" }),
};

/** One check: `run` returns what is wrong or null; a throw or more than 2 s is `failed`, the cause going to the log only. */
async function check(id: HealthCheckId, failed: string, run: () => Promise<string | null>): Promise<HealthCheck> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    const late = new Promise<string>((resolve) => void (timer = setTimeout(() => resolve(failed), CHECK_TIMEOUT_MS)));
    const why = await Promise.race([run(), late]);
    return why === null ? { id, ok: true } : { id, ok: false, why };
  } catch (err) {
    console.error(`dashboard: health check ${id} failed: ${err instanceof Error ? err.message : String(err)}`);
    return { id, ok: false, why: failed };
  } finally {
    clearTimeout(timer);
  }
}

/** The page's HTML and the first script it names are served and not empty. */
async function pageProblem(root: URL, d: HealthDeps): Promise<string | null> {
  const signal = AbortSignal.timeout(CHECK_TIMEOUT_MS);
  const served = async (url: URL) => {
    const res = await d.fetch(url, signal);
    return res.status === 200 ? await res.text() : "";
  };
  const src = SCRIPT_SRC.exec(await served(root))?.[1];
  if (!src) return "the page did not load";
  return (await served(new URL(src, root))) ? null : "the page's script did not load";
}

export function makeHealthModule(d: HealthDeps = REAL): ApiModule {
  return {
    matches: (p) => trim(p) === HEALTH_PATH,
    isWrite: () => false,
    read: (db: Database, url, req, _session, port) => {
      if (!isLocal(req, url, port)) return Response.json({ error: "Only the computer that runs claude-manager may ask", code: "local-only" }, { status: FORBIDDEN });
      return (async () => {
        const checks = await Promise.all([
          check("engine", "the engine did not answer", async () => {
            const version = await d.hostVersion();
            if (version === null) return "the engine did not answer";
            return version === pkg.version ? null : "the engine has another version";
          }),
          check("data", "the data could not be read", async () => {
            d.openTasks();
            sessionsResponse(db, new URL("/api/sessions?limit=1", url)); // the chat list, as the page asks for it
            return null;
          }),
          check("page", "the page did not load", () => pageProblem(new URL("/", url), d)),
        ]);
        return Response.json({ ok: checks.every((c) => c.ok), version: pkg.version, checks }, { headers: { "Cache-Control": "no-store" } });
      })();
    },
    write: async () => new Response("method not allowed", { status: 405 }),
  };
}

export const healthModule = makeHealthModule();
