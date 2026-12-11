import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { appDir } from "../src/app.paths.ts";
import { installFakes } from "./secrets.fake.ts";

// test-only: a fake vault, a config pointing at a local server, and a fake feedback server on a random port.
export interface Fake { posts: { auth: string | null; body: Record<string, unknown> }[]; status: number; inbox: unknown[]; patches: { id: string; body: unknown }[]; hits: number; stop(): void; url: string }

export function startFakeServer(): Fake {
  const f: Fake = { posts: [], status: 200, inbox: [], patches: [], hits: 0, url: "", stop: () => void 0 };
  const server = Bun.serve({
    port: 0,
    hostname: "127.0.0.1",
    async fetch(req) {
      f.hits++;
      const u = new URL(req.url);
      const auth = req.headers.get("authorization");
      if (req.method === "POST" && u.pathname === "/v1/feedback") {
        f.posts.push({ auth, body: (await req.json()) as Record<string, unknown> });
        return f.status === 200 ? Response.json({ id: "srv-1", duplicate: false }) : new Response("no", { status: f.status });
      }
      if (auth !== "Bearer admin-secret-token") return new Response("no", { status: 401 });
      if (req.method === "GET" && u.pathname === "/v1/feedback") return Response.json({ items: f.inbox.filter((i) => !u.searchParams.get("status") || (i as { status: string }).status === u.searchParams.get("status")) });
      if (req.method === "PATCH") {
        f.patches.push({ id: u.pathname.split("/").pop()!, body: await req.json() });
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
