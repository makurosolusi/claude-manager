import { beforeEach, expect, test } from "bun:test";
import { mkdirSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
import { localDate } from "../src/config/config.smart.ts";
import { checkAccess, markActor, type Access } from "../src/server/access.guard.ts";
import { API_MODULES } from "../src/server/api.routes.ts";
import { tokenSaverModule } from "../src/server/token.saver.api.ts";
import type { WriteSession } from "../src/server/write.guard.ts";
import { findingsPath, readFindings, saverOn, type Finding } from "../src/supervise/token.state.ts";
import { useTempHome } from "./test.home.ts";

useTempHome();
const PORT = 5759; // test-only
const HERE = `http://127.0.0.1:${PORT}`;
const LAN = "192.168.1.5"; // test-only: this computer as a phone sees it
const TOKEN = "t".repeat(64); // test-only token
const ACCESS: Access = { bind: "0.0.0.0", port: PORT, hosts: [`127.0.0.1:${PORT}`, `${LAN}:${PORT}`], origins: [HERE, `http://${LAN}:${PORT}`], proxyHosts: [] };
const RW: WriteSession = { readOnly: false, token: TOKEN, access: ACCESS };
const db = undefined as never; // the module never touches the database
type Who = "owner" | "agent" | "phone";
const today = () => localDate(new Date());

const finding = (over: Partial<Finding> = {}): Finding => ({
  project: "/work/app", day: today(), at: new Date().toISOString(), cause: "context", done: "x", told: true,
  numbers: { hourUsd: 31, usualUsd: 10, busyHours: 20, contextTokens: 0, rewrites: 0, rewrittenShare: 0, expensiveShare: 0, helpers: 0 }, ...over,
});
const keep = (...list: Finding[]) => {
  mkdirSync(dirname(findingsPath()), { recursive: true });
  writeFileSync(findingsPath(), JSON.stringify(list));
};
beforeEach(() => keep());

/** The request as it passed the access gate; a phone is paired, so the gate lets it in. */
function from(who: Who, path: string, init: RequestInit = {}): Request {
  const base = who === "phone" ? `http://${LAN}:${PORT}` : HERE;
  const req = new Request(`${base}${path}`, { ...init, headers: { host: base.slice("http://".length), origin: base, "content-type": "application/json", "x-cm-token": TOKEN } });
  expect(checkAccess(req, who === "phone" ? "192.168.1.20" : "127.0.0.1", ACCESS, () => true)).toBeUndefined();
  if (who === "agent") markActor(req, "manager:m1");
  return req;
}
const get = async (project: string, who: Who = "owner") => {
  const req = from(who, `/api/habits/saver?project=${encodeURIComponent(project)}`);
  return (await tokenSaverModule.read(db, new URL(req.url), req, RW, PORT))!;
};
const saver = async (project = "/work/app") => ((await (await get(project)).json()) as { saver: unknown }).saver;
const undo = (body: unknown, who: Who = "owner", session = RW) =>
  tokenSaverModule.write(from(who, "/api/habits/saver/undo", { method: "POST", body: JSON.stringify(body) }), db, "/api/habits/saver/undo", session, PORT);

test("its paths are answered by it, not by the suggestion's module", () => {
  for (const p of ["/api/habits/saver", "/api/habits/saver/undo"]) expect(API_MODULES.find((m) => m.matches(p))?.write).toBe(tokenSaverModule.write);
});

test("today's newest finding of the open project, without money or paths", async () => {
  expect(await saver()).toBeNull();
  keep(
    finding({ at: "2026-01-01T01:00:00.000Z" }),
    finding({ at: "2026-01-01T02:00:00.000Z", cause: "helpers" }),
    finding({ at: "2026-01-01T03:00:00.000Z", project: "/work/other", cause: "expensive" }),
    finding({ at: "2026-01-01T04:00:00.000Z", day: "2000-01-01", cause: "rewritten" }),
  );
  expect(await saver()).toEqual({ day: today(), cause: "helpers", times: 3 });
  expect(await saver("/work/app/.claude/worktrees/x")).toEqual({ day: today(), cause: "helpers", times: 3 });
  expect(await saver("/work/app-two")).toBeNull();
});

test("no number of times when it was not three times the usual", async () => {
  keep(finding({ numbers: { ...finding().numbers, usualUsd: null } }));
  expect(await saver()).toMatchObject({ times: null });
  keep(finding({ numbers: { ...finding().numbers, usualUsd: 20 } }));
  expect(await saver()).toMatchObject({ times: null });
});

test("Undo ends the saving of that project for the day, also for a finding that comes later", async () => {
  keep(finding(), finding({ project: "/work/other" }));
  expect((await undo({ project: "/work/app", day: today() })).status).toBe(200);
  expect(saverOn("/work/app", Date.now())).toBe(false);
  expect(saverOn("/work/other", Date.now())).toBe(true);
  expect(await saver()).toBeNull();
  keep(...readFindings(), finding({ cause: "helpers" }));
  expect(saverOn("/work/app", Date.now())).toBe(false);
  expect(await saver()).toBeNull();
});

test("agents and paired phones get nothing and undo nothing", async () => {
  keep(finding());
  expect((await get("/work/app", "agent")).status).toBe(403);
  expect((await undo({ project: "/work/app", day: today() }, "agent")).status).toBe(403);
  expect(await (await get("/work/app", "phone")).json()).toEqual({ saver: null });
  expect((await undo({ project: "/work/app", day: today() }, "phone")).status).toBe(403);
  expect((await undo({ project: "/work/app", day: today() }, "owner", { ...RW, readOnly: true, token: null })).status).toBe(403);
  expect((await undo({ project: "/work/app" })).status).toBe(400);
  expect(saverOn("/work/app", Date.now())).toBe(true);
});
