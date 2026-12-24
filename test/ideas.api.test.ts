import { afterEach, describe, expect, test } from "bun:test";
import { mkdirSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { uploadsDir } from "../src/host/chat.attachments.ts";
import type { Idea, IdeaList, IdeaTake } from "../src/ideas/ideas.types.ts";
import { shellCalls } from "../src/policy/policy.shell.ts";
import { inTelegramState } from "../src/policy/policy.telegram.ts";
import { callsApi, touchesSecret } from "../src/policy/policy.three.ts";
import { markActor } from "../src/server/access.guard.ts";
import { ideasModule } from "../src/server/ideas.api.ts";
import { setPrivacy } from "../src/server/privacy.state.ts";
import { TOKEN_HEADER } from "../src/server/write.guard.ts";
import { useTempHome } from "./test.home.ts";

const ctx = useTempHome();
afterEach(() => setPrivacy(false));

const TOKEN = "t".repeat(64);
const ORIGIN = "http://127.0.0.1:1";
const PNG = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1, 2, 3]);
const SESSION = { readOnly: false, token: TOKEN } as never;

interface Ask { method?: string; body?: unknown; headers?: Record<string, string>; agent?: boolean }
async function ask(path: string, o: Ask = {}): Promise<Response> {
  const method = o.method ?? "GET";
  const req = new Request(`${ORIGIN}${path}`, {
    method,
    headers: { [TOKEN_HEADER]: TOKEN, origin: ORIGIN, "content-type": "application/json", ...o.headers },
    ...(o.body !== undefined ? { body: JSON.stringify(o.body) } : {}),
  });
  if (o.agent) markActor(req, "manager:abc");
  const url = new URL(req.url);
  return method === "GET" ? (await ideasModule.read(null as never, url, req, SESSION, 1))! : ideasModule.write(req, null as never, url.pathname, SESSION, 1);
}
const idea = async (res: Response) => ((await res.json()) as { idea: Idea }).idea;
const staged = (bytes = PNG): string => {
  mkdirSync(uploadsDir(), { recursive: true });
  const id = crypto.randomUUID();
  writeFileSync(join(uploadsDir(), id), bytes);
  return id;
};
const post = (body: object, more: Ask = {}) => ask("/api/ideas", { method: "POST", body: { id: "idea-one", root: "", text: "hello", ...body }, ...more });

describe("/api/ideas", () => {
  test("an agent is refused on every route", async () => {
    await post({});
    for (const [path, method] of [["/api/ideas?root=", "GET"], ["/api/ideas/pictures/" + "a".repeat(64), "GET"], ["/api/ideas", "POST"], ["/api/ideas/idea-one", "PATCH"], ["/api/ideas/idea-one", "DELETE"], ["/api/ideas/idea-one/take", "POST"]] as const) {
      expect([path, method, (await ask(path, { method, agent: true, ...(method === "GET" || method === "DELETE" ? {} : { body: {} }) })).status]).toEqual([path, method, 403]);
    }
  });

  test("reads need the token, writes the same origin", async () => {
    expect((await ask("/api/ideas?root=", { headers: { [TOKEN_HEADER]: "no" } })).status).toBe(403);
    expect((await post({}, { headers: { origin: "http://evil.example" } })).status).toBe(403);
  });

  test("create, repeat, list by project, edit with If-Match, delete", async () => {
    expect((await post({ root: ctx.home })).status).toBe(201);
    expect((await post({ root: ctx.home })).status).toBe(200);
    expect((await post({ root: ctx.home, text: "other" })).status).toBe(409);
    expect((await ask("/api/ideas?root=").then((r) => r.json()) as IdeaList).open).toEqual([]);
    const patch = (rev: number, text: string) => ask("/api/ideas/idea-one", { method: "PATCH", body: { text }, headers: { "if-match": String(rev) } });
    expect((await idea(await patch(1, "v2"))).rev).toBe(2);
    const stale = await patch(1, "v3");
    expect(stale.status).toBe(409);
    expect((await idea(stale)).text).toBe("v2");
    expect((await idea(await ask("/api/ideas/idea-one", { method: "DELETE" }))).deletedAt).not.toBeNull();
    const listed = (await (await ask(`/api/ideas?root=${encodeURIComponent(ctx.home)}`)).json()) as IdeaList;
    expect([listed.open.length, listed.deleted.map((i) => i.text)]).toEqual([0, ["v2"]]);
  });

  test("a bad picture or an expired upload saves nothing", async () => {
    expect((await post({ pictures: [{ id: staged(new Uint8Array([1, 2, 3])) }] })).status).toBe(400);
    expect((await post({ pictures: [{ id: crypto.randomUUID() }] })).status).toBe(404);
    expect(((await (await ask("/api/ideas?root=")).json()) as IdeaList).open).toEqual([]);
  });

  test("a kept picture is served same-origin only, reused by sha and staged again by take", async () => {
    const upload = staged();
    const [first] = (await idea(await post({ pictures: [{ id: upload, name: "shot.png" }] }))).pictures;
    rmSync(join(uploadsDir(), upload));
    const path = `/api/ideas/pictures/${first!.sha}`;
    const served = await ask(path, { headers: { "sec-fetch-site": "same-origin" } });
    expect([served.status, served.headers.get("content-type"), served.headers.get("x-content-type-options")]).toEqual([200, "image/png", "nosniff"]);
    expect((await ask(path, { headers: { "sec-fetch-site": "cross-site" } })).status).toBe(403);
    const patched = await ask("/api/ideas/idea-one", { method: "PATCH", body: { pictures: [{ sha: first!.sha, id: upload, name: "shot.png" }] }, headers: { "if-match": "1" } });
    expect((await idea(patched)).pictures.map((p) => p.sha)).toEqual([first!.sha]);
    const taken = (await (await ask("/api/ideas/idea-one/take", { method: "POST", body: {} })).json()) as IdeaTake;
    expect([taken.text, taken.rev, taken.images[0]!.sha, taken.images[0]!.name]).toEqual(["hello", 2, first!.sha, "shot.png"]);
    expect(new Uint8Array(await Bun.file(join(uploadsDir(), taken.images[0]!.id)).arrayBuffer())).toEqual(PNG);
  });

  test("privacy mode masks paths, says so, and will not edit or take masked text", async () => {
    await post({ text: `look at ${ctx.home}/secret/file.txt` });
    await post({ id: "idea-two", text: "no path here" });
    setPrivacy(true);
    const { open } = (await (await ask("/api/ideas?root=")).json()) as IdeaList;
    expect(open.map((i) => [i.text.includes(ctx.home), i.masked ?? false])).toEqual([[false, true], [false, false]]);
    expect((await ask("/api/ideas/idea-one/take", { method: "POST", body: {} })).status).toBe(403);
    expect((await ask("/api/ideas/idea-one", { method: "PATCH", body: { text: open[0]!.text }, headers: { "if-match": "1" } })).status).toBe(403);
    expect((await ask("/api/ideas/idea-one", { method: "PATCH", body: { discussed: true } })).status).toBe(200);
    setPrivacy(false);
    const after = (await (await ask("/api/ideas?root=")).json()) as IdeaList;
    expect(after.discussed[0]!.text).toContain(ctx.home);
  });
});

describe("agents and the ideas folder", () => {
  test.each(["cat ~/.claude-manager/ideas/ideas.db", "cp -r ~/.claude-manager/ideas /tmp/x", "cat ~/.claude-manager/ide*/pictures/a"])("a shell read counts as the vault's: %s", (command) => {
    expect(shellCalls(command, "sh").some(touchesSecret)).toBe(true);
  });
  test("a glob that reaches it is the owner's", () => {
    expect(inTelegramState("~/.claude-manager/idea?/ideas.db", undefined)).toBe(true);
  });
  test("a write to the API counts as the owner's click", () => {
    expect(callsApi("curl", ["curl", "-X", "DELETE", "http://127.0.0.1:1/api/ideas/x"])).toBe(true);
  });
});
