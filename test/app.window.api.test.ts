import { describe, expect, test } from "bun:test";
import type { AppWay } from "../src/commands/open.app.ts";
import { markActor } from "../src/server/access.guard.ts";
import { makeAppWindowModule } from "../src/server/app.window.api.ts";
import { BASE, PORT, RO, RW, TOKEN } from "./claude.fixture.ts";
import { useTempHome } from "./test.home.ts";

useTempHome();

const ARGV = ["open", "-na", "/Applications/Google Chrome.app", "--args", `--app=http://127.0.0.1:${PORT}/`];
const WINDOW: AppWay = { way: "window", argv: ARGV };

function rig(way: AppWay = WINDOW, start: (argv: string[]) => void = () => {}) {
  const asked: string[] = [];
  const ran: string[][] = [];
  const mod = makeAppWindowModule(async (url) => { asked.push(url); return way; }, (argv) => { ran.push(argv); start(argv); });
  return { asked, ran, mod };
}

const post = async (mod: ReturnType<typeof rig>["mod"], over: { headers?: Record<string, string>; session?: typeof RW; agent?: boolean; body?: unknown } = {}) => {
  const req = new Request(`${BASE}/api/app-window`, { method: "POST", headers: { origin: BASE, "x-cm-token": TOKEN, "content-type": "application/json", ...over.headers }, body: JSON.stringify(over.body ?? {}) });
  if (over.agent) markActor(req, "manager:abcdef123456");
  return mod.write(req, undefined as never, "/api/app-window", over.session ?? RW, PORT);
};

describe("POST /api/app-window", () => {
  test("starts the dashboard's own address, whatever the request says", async () => {
    const { asked, ran, mod } = rig();
    const res = await post(mod, { body: { url: "http://evil.test/" } });
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ ok: true, way: "window" });
    expect(asked).toEqual([`http://127.0.0.1:${PORT}/`]);
    expect(ran).toEqual([ARGV]);
  });

  test("not the owner's page on this computer: an agent, a proxy in front, wrong origin, no token, read-only", async () => {
    const { ran, mod } = rig();
    expect((await post(mod, { agent: true })).status).toBe(403);
    expect((await post(mod, { headers: { "x-forwarded-for": "203.0.113.9" } })).status).toBe(403);
    expect((await post(mod, { headers: { origin: "http://evil.test" } })).status).toBe(403);
    expect((await post(mod, { headers: { "x-cm-token": "" } })).status).toBe(403);
    expect((await post(mod, { session: RO })).status).toBe(403);
    expect(ran).toEqual([]);
  });

  test("no browser that can do it: 501, nothing runs", async () => {
    const { ran, mod } = rig({ way: "browser", why: "No Chrome here." });
    const res = await post(mod);
    expect(res.status).toBe(501);
    expect(((await res.json()) as { error: string }).error).toContain("No Chrome here.");
    expect(ran).toEqual([]);
  });

  test("a program that cannot start: 502 with its name and the cause", async () => {
    const { mod } = rig(WINDOW, () => { throw new Error("ENOENT"); });
    const res = await post(mod);
    expect(res.status).toBe(502);
    expect(((await res.json()) as { error: string }).error).toContain("with open: ENOENT");
  });
});
