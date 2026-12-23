import { afterEach, expect, test } from "bun:test";
import { checkAccess, markActor, type Access } from "../src/server/access.guard.ts";
import { makeHabitsModule } from "../src/server/habits.api.ts";
import { setPrivacy } from "../src/server/privacy.state.ts";
import type { WriteSession } from "../src/server/write.guard.ts";
import { useTempHome } from "./test.home.ts";

useTempHome();
afterEach(() => setPrivacy(false));
const PORT = 5759; // test-only
const HERE = `http://127.0.0.1:${PORT}`;
const LAN = "192.168.1.5"; // test-only: this computer as a phone sees it
const TOKEN = "t".repeat(64); // test-only token
const ACCESS: Access = { bind: "0.0.0.0", port: PORT, hosts: [`127.0.0.1:${PORT}`, `${LAN}:${PORT}`], origins: [HERE, `http://${LAN}:${PORT}`], proxyHosts: [] };
const RW: WriteSession = { readOnly: false, token: TOKEN, access: ACCESS };
const db = undefined as never; // the module never touches the database
type Who = "owner" | "agent" | "phone";

function mod(reply: unknown) {
  const sent: unknown[] = [];
  const m = makeHabitsModule(async (r) => (sent.push(r), reply));
  /** The request as it passed the access gate; a phone is paired, so the gate lets it in. */
  const from = (who: Who, path: string, init: RequestInit = {}) => {
    const base = who === "phone" ? `http://${LAN}:${PORT}` : HERE;
    const req = new Request(`${base}${path}`, { ...init, headers: { host: base.slice("http://".length), origin: base, "content-type": "application/json", "x-cm-token": TOKEN } });
    expect(checkAccess(req, who === "phone" ? "192.168.1.20" : "127.0.0.1", ACCESS, () => true)).toBeUndefined();
    if (who === "agent") markActor(req, "manager:m1");
    return req;
  };
  return {
    sent,
    get: async (path: string, who: Who = "owner") => { const req = from(who, path); return (await m.read(db, new URL(req.url), req, RW, PORT))!; },
    post: (body: unknown, who: Who = "owner", session = RW) => m.write(from(who, "/api/habits/act", { method: "POST", body: JSON.stringify(body) }), db, "/api/habits/act", session, PORT),
  };
}
const SUGGESTION = { id: "hide:notes", kind: "hide", widget: "notes" };

test("an agent with the page token gets nothing and answers nothing", async () => {
  const { sent, get, post } = mod(SUGGESTION);
  expect([(await get("/api/habits", "agent")).status, (await get("/api/habits/rules?chat=m1", "agent")).status, (await post({ id: "hide:notes", act: "close" }, "agent")).status]).toEqual([403, 403, 403]);
  expect(sent).toEqual([]);
});

test("a paired phone is offered nothing and may not answer; it may read his rules", async () => {
  const { sent, get, post } = mod(SUGGESTION);
  expect(await (await get("/api/habits", "phone")).json()).toEqual({ suggestion: null });
  const refused = await post({ id: "hide:notes", act: "close" }, "phone");
  expect([refused.status, ((await refused.json()) as { code: string }).code]).toEqual([403, "local-only"]);
  expect(sent).toEqual([]);
  expect((await get("/api/habits/rules?chat=m1", "phone")).status).toBe(200);
});

test("his own page: the suggestion, its answer, the write checks", async () => {
  const { sent, get, post } = mod(SUGGESTION);
  expect(await (await get("/api/habits?unused=notes")).json()).toEqual({ suggestion: SUGGESTION });
  expect((await post({ id: "hide:notes", act: "close" })).status).toBe(200);
  expect(sent).toEqual([{ verb: "habits.get", args: { unused: "notes" } }, { verb: "habits.act", args: { id: "hide:notes", act: "close" } }]);
  expect((await post({}, "owner", { ...RW, readOnly: true, token: null })).status).toBe(403);
  expect((await get("/api/habits/else")).status).toBe(404);
});

test("privacy mode offers nothing: a masked folder would fill the form wrong", async () => {
  setPrivacy(true);
  const { sent, get } = mod(SUGGESTION);
  expect(await (await get("/api/habits")).json()).toEqual({ suggestion: null });
  expect(sent).toEqual([]);
});
