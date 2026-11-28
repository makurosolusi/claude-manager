import { describe, expect, test } from "bun:test";
import { HostCallError, HostDownError } from "../src/host/host.client.ts";
import type { HostCall } from "../src/host/host.types.ts";
import { API_MODULES } from "../src/server/api.routes.ts";
import { makeModeModule } from "../src/server/managers.mode.api.ts";
import type { WriteSession } from "../src/server/write.guard.ts";
import { useTempHome } from "./test.home.ts";

useTempHome();
const PORT = 5758;
const BASE = `http://127.0.0.1:${PORT}`;
const TOKEN = "t".repeat(64); // test-only token
const RW: WriteSession = { readOnly: false, token: TOKEN };
const RO: WriteSession = { readOnly: true, token: null };
const MID = "aaaaaaaa-0000-4000-8000-000000000001"; // test-only
const PATH = `/api/managers/${MID}/mode`;
const db = undefined as never; // the module never touches the database
const RECORD = { id: MID, mode: "terminal" }; // test-only partial record

function fakeHost(reply: () => unknown = () => RECORD) {
  const sent: HostCall[] = [];
  const mod = makeModeModule(async (req) => {
    sent.push(req);
    const out = reply();
    if (out instanceof Error) throw out;
    return out;
  });
  return { sent, mod };
}
type Mod = ReturnType<typeof fakeHost>["mod"];

const post = (mod: Mod, body: unknown, over: { path?: string; headers?: Record<string, string>; session?: WriteSession } = {}) =>
  mod.write(
    new Request(`${BASE}${over.path ?? PATH}`, {
      method: "POST",
      headers: { origin: BASE, "x-cm-token": TOKEN, "content-type": "application/json", ...over.headers },
      body: JSON.stringify(body),
    }),
    db, over.path ?? PATH, over.session ?? RW, PORT,
  );

describe("POST /api/managers/:id/mode", () => {
  test("200 with the host record; proxies the mode verb as loopback", async () => {
    const { sent, mod } = fakeHost();
    const res = await post(mod, { mode: "terminal" });
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual(RECORD);
    expect(sent).toEqual([{ verb: "mode", args: { managerId: MID, mode: "terminal", by: "loopback" } }]);
  });

  test("force passes through to the host; a host 409 reaches the UI so it can offer \"Switch anyway\"", async () => {
    const { sent, mod } = fakeHost();
    await post(mod, { mode: "chat", force: true });
    await post(mod, { mode: "chat" });
    expect(sent.map((s) => s.args)).toEqual([
      { managerId: MID, mode: "chat", by: "loopback", force: true },
      { managerId: MID, mode: "chat", by: "loopback" },
    ]);
    expect((await post(mod, { mode: "chat", force: "yes" })).status).toBe(400);
    const busy = await post(fakeHost(() => new HostCallError("a worker is running", 409)).mod, { mode: "chat" });
    expect([busy.status, await busy.json()]).toEqual([409, { error: "a worker is running" }]);
  });

  test("400 for a bad mode or a bad id; the host is never called", async () => {
    const { sent, mod } = fakeHost();
    for (const body of [{ mode: "tty" }, {}, { mode: 1 }, []]) expect((await post(mod, body)).status).toBe(400);
    expect((await post(mod, { mode: "chat" }, { path: "/api/managers/not-a-uuid/mode" })).status).toBe(400);
    expect(sent).toEqual([]);
  });

  test("host 404 and 409 pass through; host down is 503 + start-host", async () => {
    expect((await post(fakeHost(() => new HostCallError("no such manager", 404)).mod, { mode: "chat" })).status).toBe(404);
    const cap = await post(fakeHost(() => new HostCallError("at the cap", 409)).mod, { mode: "chat" });
    expect([cap.status, await cap.json()]).toEqual([409, { error: "at the cap" }]);
    const down = await post(fakeHost(() => new HostDownError("claude-manager host is not running")).mod, { mode: "chat" });
    expect(down.status).toBe(503);
    expect(await down.json()).toMatchObject({ action: "start-host" });
  });

  test("write guard: read-only, missing token and a foreign origin are 403", async () => {
    const { sent, mod } = fakeHost();
    expect((await post(mod, { mode: "chat" }, { session: RO })).status).toBe(403);
    expect((await post(mod, { mode: "chat" }, { headers: { "x-cm-token": "" } })).status).toBe(403);
    expect((await post(mod, { mode: "chat" }, { headers: { origin: "http://evil.example" } })).status).toBe(403);
    expect((await post(mod, { mode: "chat" }, { headers: { "sec-fetch-site": "cross-site" } })).status).toBe(403);
    expect(sent).toEqual([]);
  });

  test("routing: a POST write route, registered before the managers module", () => {
    const { mod } = fakeHost();
    expect(mod.isWrite("POST", PATH)).toBe(true);
    expect(mod.isWrite("GET", PATH)).toBe(false);
    expect(mod.matches(`/api/managers/${MID}`)).toBe(false);
    expect(API_MODULES.find((m) => m.matches(PATH))?.isWrite("POST", PATH)).toBe(true);
  });
});
