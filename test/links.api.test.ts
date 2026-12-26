import { Database } from "bun:sqlite";
import { afterAll, beforeAll, beforeEach, describe, expect, test } from "bun:test";
import { mkdir, mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { markActor } from "../src/server/access.guard.ts";
import { API_MODULES } from "../src/server/api.routes.ts";
import { makeLinksModule } from "../src/server/links.api.ts";
import { TOKEN_HEADER } from "../src/server/write.guard.ts";

const SESSION = "11111111-2222-3333-4444-555555555555";
const ENV = ["CLAUDE_CONFIG_DIR", "CLAUDE_MANAGER_HOME"] as const;
const before = ENV.map((k) => process.env[k]);
let dir: string;
const reads: string[] = [];
const mod = makeLinksModule(async (address) => {
  reads.push(address);
  return { site: "Read site", title: "Read title", description: "Read words" };
});

beforeAll(async () => {
  dir = await mkdtemp(join(tmpdir(), "cm-links-api-"));
  process.env.CLAUDE_CONFIG_DIR = join(dir, "claude");
  process.env.CLAUDE_MANAGER_HOME = join(dir, "home");
  await mkdir(join(dir, "claude", "projects", "p"), { recursive: true });
  await mkdir(join(dir, "home"), { recursive: true });
  const links = [{ title: "Found &amp; <b>shown</b>", url: "https://www.found.example/a" }];
  await Bun.write(join(dir, "claude", "projects", "p", `${SESSION}.jsonl`), [
    { type: "assistant", message: { content: [{ type: "tool_use", id: "s", name: "WebSearch", input: { query: "q" } }] } },
    { type: "user", message: { content: [{ type: "tool_result", tool_use_id: "s", content: "" }] }, toolUseResult: { query: "q", results: [{ tool_use_id: "srv", content: links }] } },
  ].map((e) => `${JSON.stringify(e)}\n`).join(""));
});
afterAll(async () => {
  ENV.forEach((k, i) => (before[i] === undefined ? delete process.env[k] : (process.env[k] = before[i])));
  await rm(dir, { recursive: true, force: true });
});
beforeEach(async () => {
  reads.length = 0;
  await rm(join(dir, "home", "config.json"), { force: true });
});

async function get(query: Record<string, string>, opts: { token?: string; readOnly?: boolean; actor?: string } = {}) {
  const url = new URL(`http://127.0.0.1:1/api/links/card?${new URLSearchParams(query)}`);
  const req = new Request(url, { headers: { [TOKEN_HEADER]: opts.token ?? "tok" } });
  if (opts.actor) markActor(req, opts.actor);
  const res = await mod.read(new Database(":memory:"), url, req, { token: "tok", readOnly: opts.readOnly ?? false })!;
  return { status: res.status, body: (await res.json()) as Record<string, unknown> };
}
const card = (url: string, more: Record<string, string> = {}) => get({ session: SESSION, url, ...more });

describe("GET /api/links/card", () => {
  test("is routed", () => expect(API_MODULES.some((m) => m.matches("/api/links/card"))).toBe(true));

  test("reads a looked-up address", async () => {
    const { body } = await card("https://www.found.example/a#x");
    // The page claims a site name; `host` still says where the link really goes.
    expect(body).toEqual({ url: "https://www.found.example/a#x", host: "www.found.example", site: "Read site", title: "Read title", description: "Read words", from: "page" });
    expect(reads).toEqual(["https://www.found.example/a"]);
  });

  test("an address not looked up is never read", async () => {
    for (const url of ["https://www.found.example/a?d=secret", "https://www.found.example/b"]) {
      expect((await card(url)).body).toEqual({ url, host: "www.found.example", site: "found.example", from: "address" });
    }
    expect(reads).toEqual([]);
  });

  test("page=0 and linkPreviews off answer from the transcript with no read", async () => {
    const searched = { url: "https://www.found.example/a", host: "www.found.example", site: "found.example",title: "Found & shown", from: "search" };
    expect((await card("https://www.found.example/a", { page: "0" })).body).toEqual(searched);
    await Bun.write(join(dir, "home", "config.json"), JSON.stringify({ linkPreviews: false }));
    expect((await card("https://www.found.example/a")).body).toEqual(searched);
    expect(reads).toEqual([]);
  });

  test("refuses an agent, a bad token and a read-only dashboard; unknown session is 404", async () => {
    const query = { session: SESSION, url: "https://www.found.example/a" };
    expect((await get(query, { actor: "manager:m1" })).status).toBe(403);
    expect((await get(query, { token: "wrong" })).status).toBe(403);
    expect((await get(query, { readOnly: true })).status).toBe(403);
    expect((await get({ ...query, session: "00000000-0000-0000-0000-000000000000" })).status).toBe(404);
    expect((await get({ ...query, session: "../x" })).status).toBe(404);
    expect((await get({ ...query, url: "file:///etc/hosts" })).status).toBe(400);
    expect(reads).toEqual([]);
  });
});
