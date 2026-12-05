import { json, type FakeMarket } from "./market.fixture.ts";

// A stateful author API on top of fakeMarket(): /v1/me, lint, create, versions, read-back and packs, as agent-market
// answers them (src/publish/publish.api.ts, src/packs/packs.write.api.ts). Routes of a new agent are added on create,
// since the fake keys by exact "<METHOD> <path>". test-only.

export const HANDLE = "ana";
export const TOKEN = "amk_test_0123456789abcdef"; // test-only

export interface AuthorVersion { version: string; agentMd: string; review: "pending" | "approved" | "rejected" | null }
export interface AuthorState {
  agents: Map<string, AuthorVersion[]>;
  packs: { body: Record<string, unknown> }[];
  /** Queue the next N versions for review (202). */
  reviewNext: number;
  /** Answer the next N writes with 429. */
  limitNext: number;
  /** Adds an agent that already exists on the market (made by hand there). */
  seed: (slug: string, versions: AuthorVersion[]) => void;
}

const fail = (status: number, code: string, message: string, headers: Record<string, string> = {}) => json({ error: { code, message } }, { status, headers });
const bodyOf = (init?: RequestInit) => JSON.parse(String(init?.body ?? "{}")) as Record<string, unknown>;
const authed = (init?: RequestInit) => new Headers(init?.headers).get("authorization") === `Bearer ${TOKEN}`;

/** `handle` may be mixed case: agent-market compares handles without case, so the routes answer the lowercased path too. */
export function authorMarket(fake: FakeMarket, handle: string = HANDLE): AuthorState {
  const s: AuthorState = { agents: new Map(), packs: [], reviewNext: 0, limitNext: 0, seed: (slug, versions) => (s.agents.set(slug, versions), addRoutes(slug)) };
  const limited = () => (s.limitNext > 0 ? (s.limitNext--, fail(429, "rate_limited", "Rate limit", { "Retry-After": "180" })) : null);
  const guard = (fn: (url: URL, init?: RequestInit) => Response) => (url: URL, init?: RequestInit) => (authed(init) ? fn(url, init) : fail(401, "unauthorized", "Sign in"));

  function addRoutes(slug: string) {
    const both = (key: (h: string) => string, fn: Parameters<typeof guard>[0]) => { for (const h of new Set([handle, handle.toLowerCase()])) fake.override[key(h)] = guard(fn); };
    both((h) => `POST /v1/agents/${h}/${slug}/versions`, (_u, init) => {
      const hit = limited();
      if (hit) return hit;
      const b = bodyOf(init);
      const versions = s.agents.get(slug)!;
      if (versions.some((v) => v.version === b.version)) return fail(409, "version_exists", `version ${b.version} already exists; versions are immutable`);
      const queued = s.reviewNext > 0 && s.reviewNext-- > 0;
      versions.push({ version: String(b.version), agentMd: String(b.agentMd), review: queued ? "pending" : null });
      return json({ id: `${handle}/${slug}`, version: b.version, sha256: "0".repeat(64), status: queued ? "review" : "listed", reasons: [], quality: 50, warnings: [] }, { status: queued ? 202 : 201 });
    });
    both((h) => `GET /v1/me/agents/${h}/${slug}`, () => {
      const newest = s.agents.get(slug)!.at(-1);
      if (!newest) return fail(404, "not_found", `${handle}/${slug} has no version yet`);
      return json({ agent: { id: `${handle}/${slug}`, latestVersion: newest.version }, agentMd: newest.agentMd, review: newest.review, status: newest.review === "pending" ? "review" : "listed" });
    });
  }

  fake.override["GET /v1/me"] = guard(() => json({ id: 7, handle, email: "ana@example.com" }));
  fake.override["POST /v1/publish/lint"] = guard((_u, init) => {
    const md = String(bodyOf(init).agentMd);
    const issues = /^tools: /m.test(md) ? [] : [{ code: "missing_tools", message: "tools must be present and non-empty (least privilege)", field: "tools" }];
    return json({ ok: !issues.length, error: issues[0] ?? null, issues, scan: { verdict: "pass", findings: [] }, reviewReasons: [], quality: 60, tools: [] });
  });
  fake.override["POST /v1/agents"] = guard((_u, init) => {
    const hit = limited();
    if (hit) return hit;
    const slug = String(bodyOf(init).slug);
    if (s.agents.has(slug)) return fail(409, "slug_taken", `you already have an agent "${slug}"`);
    s.agents.set(slug, []);
    addRoutes(slug);
    return json({ id: `${handle}/${slug}`, status: "draft" }, { status: 201 });
  });
  fake.override["POST /v1/packs"] = guard((_u, init) => {
    const hit = limited();
    if (hit) return hit;
    const b = bodyOf(init);
    if (s.packs.some((p) => p.body.slug === b.slug && p.body.version === b.version)) return fail(409, "version_exists", "version exists");
    s.packs.push({ body: b });
    return json({ id: `${handle}/${b.slug}`, version: b.version, status: "listed", warnings: [] }, { status: 201 });
  });
  return s;
}
