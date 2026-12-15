import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { appDir } from "../src/app.paths.ts";
import { installFakes } from "./secrets.fake.ts";

// test-only: a fake vault, a config pointing at a local server, and a fake feedback server on a random port.
export interface Fake {
  posts: { auth: string | null; body: Record<string, unknown> }[]; status: number; inbox: unknown[]; patches: { id: string; body: unknown }[]; hits: number; stop(): void; url: string;
  /** Retry-After header sent with a 429. */
  retryAfter?: string;
  /** Device tokens the Test probe (POST `{}`) accepts, like the real server: known device 400, admin 403, else 401. */
  devices: string[];
  /** Names enrolled with POST /v1/devices (each gets a token added to `devices`); `enrollStatus` answers instead (404 = an old server). */
  enrolled: string[];
  enrollStatus?: number;
}
export const FAKE_ADMIN = "admin-secret-token"; // test-only

export function startFakeServer(): Fake {
  const f: Fake = { posts: [], status: 200, inbox: [], patches: [], hits: 0, url: "", stop: () => void 0, devices: [], enrolled: [] };
  const server = Bun.serve({
    port: 0,
    hostname: "127.0.0.1",
    async fetch(req) {
      f.hits++;
      const u = new URL(req.url);
      const auth = req.headers.get("authorization");
      if (req.method === "GET" && u.pathname === "/health") return Response.json({ ok: true });
      if (req.method === "POST" && u.pathname === "/v1/feedback") {
        const body = (await req.json()) as Record<string, unknown>;
        if (!Object.keys(body).length) return new Response("probe", { status: auth === `Bearer ${FAKE_ADMIN}` ? 403 : f.devices.some((d) => auth === `Bearer ${d}`) ? 400 : 401 });
        f.posts.push({ auth, body });
        if (f.status === 200) return Response.json({ id: "srv-1", duplicate: false });
        return new Response("no", { status: f.status, headers: f.status === 429 && f.retryAfter ? { "retry-after": f.retryAfter } : {} });
      }
      if (auth !== `Bearer ${FAKE_ADMIN}`) return new Response("no", { status: 401 });
      if (req.method === "POST" && u.pathname === "/v1/devices") {
        if (f.enrollStatus) return Response.json({ error: `fake server answered ${f.enrollStatus}` }, { status: f.enrollStatus });
        const { name } = (await req.json()) as { name: string };
        const token = `enrolled-${name}-${f.enrolled.length}-0123456789abcdef`; // test-only, like the real server's one-time answer
        f.enrolled.push(name);
        f.devices.push(token);
        return Response.json({ name, token });
      }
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
