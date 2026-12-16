import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { appDir } from "../src/app.paths.ts";
import { installFakes } from "./secrets.fake.ts";

// test-only: a fake vault, a config pointing at a local server, and a fake feedback server on a random port.
export interface Fake {
  posts: { auth: string | null; body: Record<string, unknown> }[]; status: number; inbox: unknown[]; hits: number; stop(): void; url: string;
  /** Retry-After header sent with a 429 or a 503. */
  retryAfter?: string;
  /** Inbox actions received: id, verb (claim|release|resolve), body, and the Bearer used. */
  actions: { id: string; verb: string; body: unknown; auth: string | null }[];
  /** Inbox queries received (`status`, `project`). */
  queries: URLSearchParams[];
  /** Item ids that answer 409 "taken by <name>" on claim. */
  taken: Record<string, string>;
}
export const FAKE_READER = "reader-secret-token-0123"; // test-only
export const FAKE_ADMIN = "admin-secret-token-0123"; // test-only

export function startFakeServer(): Fake {
  const f: Fake = { posts: [], status: 200, inbox: [], hits: 0, url: "", stop: () => void 0, actions: [], queries: [], taken: {} };
  const server = Bun.serve({
    port: 0,
    hostname: "127.0.0.1",
    async fetch(req) {
      f.hits++;
      const u = new URL(req.url);
      const auth = req.headers.get("authorization");
      if (req.method === "GET" && u.pathname === "/health") return Response.json({ ok: true });
      // Anyone may submit: the Bearer (a legacy device token) is only recorded.
      if (req.method === "POST" && u.pathname === "/v1/feedback") {
        f.posts.push({ auth, body: (await req.json()) as Record<string, unknown> });
        if (f.status === 200) return Response.json({ id: 1, duplicate: false });
        return new Response("no", { status: f.status, headers: (f.status === 429 || f.status === 503) && f.retryAfter ? { "retry-after": f.retryAfter } : {} });
      }
      if (auth !== `Bearer ${FAKE_READER}` && auth !== `Bearer ${FAKE_ADMIN}`) return Response.json({ error: "unauthorized" }, { status: 401 });
      if (req.method === "GET" && u.pathname === "/v1/me") return Response.json({ name: "t", projects: ["*"], owns: [], admin: auth === `Bearer ${FAKE_ADMIN}` });
      if (req.method === "GET" && u.pathname === "/v1/inbox") {
        f.queries.push(u.searchParams);
        const status = u.searchParams.get("status");
        return Response.json({ items: f.inbox.filter((i) => !status || (i as { status: string }).status === status), nextBefore: null });
      }
      const m = /^\/v1\/inbox\/(\d+)\/(claim|release|resolve)$/.exec(u.pathname);
      if (req.method === "POST" && m) {
        f.actions.push({ id: m[1]!, verb: m[2]!, body: await req.json(), auth });
        if (m[2] === "claim" && f.taken[m[1]!]) return Response.json({ error: `taken by ${f.taken[m[1]!]}`, code: "taken", claimedBy: f.taken[m[1]!] }, { status: 409 });
        return Response.json({ ok: true });
      }
      return new Response("not found", { status: 404 });
    },
  });
  f.url = `http://127.0.0.1:${server.port}`;
  f.stop = () => void server.stop(true);
  return f;
}

/** Call inside a test (after useTempHome's beforeEach): vault holding `secrets`, config pointing at `url`. */
export function setupFeedbackEnv(url: string, secrets: Record<string, string>): { restore: () => void } {
  const fakes = installFakes(mkdtempSync(join(tmpdir(), "cm-fb-fakes-")));
  const index: Record<string, { created: string }> = {};
  for (const [name, value] of Object.entries(secrets)) {
    writeFileSync(join(fakes.store, name), value);
    index[name] = { created: "2026-12-11" };
  }
  mkdirSync(appDir(), { recursive: true });
  writeFileSync(join(appDir(), "secrets.json"), JSON.stringify(index));
  writeFileSync(join(appDir(), "config.json"), JSON.stringify({ feedbackUrl: url }));
  return { restore: fakes.restore };
}
