import { afterEach, expect, test } from "bun:test";
import { markActor } from "../src/server/access.guard.ts";
import { setPrivacy } from "../src/server/privacy.state.ts";
import { makeSinceModule } from "../src/server/since.api.ts";
import type { WriteSession } from "../src/server/write.guard.ts";
import { useTempHome } from "./test.home.ts";

const home = useTempHome();
afterEach(() => setPrivacy(false));
const PORT = 5759; // test-only
const BASE = `http://127.0.0.1:${PORT}`;
const TOKEN = "t".repeat(64); // test-only token
const RW: WriteSession = { readOnly: false, token: TOKEN };
const db = undefined as never; // the module never touches the database

function mod(reply: unknown = null) {
  const sent: unknown[] = [];
  const m = makeSinceModule(async (r) => (sent.push(r), reply));
  const get = async (path: string, agent = false) => { const req = new Request(`${BASE}${path}`); if (agent) markActor(req, "manager:m1"); return m.read(db, new URL(req.url), req, RW)!; };
  const post = (body: unknown, o: { agent?: boolean; session?: WriteSession; token?: string } = {}) => {
    const req = new Request(`${BASE}/api/since/seen`, { method: "POST", headers: { origin: BASE, "content-type": "application/json", "x-cm-token": o.token ?? TOKEN }, body: JSON.stringify(body) });
    if (o.agent) markActor(req, "manager:m1");
    return m.write(req, db, "/api/since/seen", o.session ?? RW, PORT);
  };
  return { sent, get, post };
}

test("an agent is refused everywhere, as on /api/needs, and nothing reaches the host", async () => {
  const { sent, get, post } = mod();
  expect([(await get("/api/since", true)).status, (await get("/api/since/now?chat=m1", true)).status, (await post({ from: 1 }, { agent: true })).status]).toEqual([403, 403, 403]);
  expect(sent).toEqual([]);
});

test("the write checks of every route: token, a read-only page, a wrong body", async () => {
  const { sent, post } = mod({ closed: true });
  expect([(await post({ from: 1 }, { token: "" })).status, (await post({ from: 1 }, { session: { readOnly: true, token: null } })).status, (await post({ from: "x" })).status]).toEqual([403, 403, 400]);
  expect(sent).toEqual([]);
  expect(await (await post({ from: 5 })).json()).toEqual({ closed: true });
  expect(sent).toEqual([{ verb: "since.seen", args: { from: 5 } }]);
});

test("reads pass on what the host says; privacy mode masks paths in it", async () => {
  const { sent, get } = mod({ clashes: [{ file: "/Users/someone/x/a.ts", taskIds: ["a", "b"] }], slow: [] });
  expect(await (await get("/api/since/now?chat=m1")).text()).toContain("/Users/someone/x/a.ts");
  setPrivacy(true);
  expect(await (await get("/api/since/now?chat=m1")).text()).not.toContain("someone");
  expect(await (await get("/api/since")).text()).not.toContain("someone");
  expect((await get("/api/since/else")).status).toBe(404);
  expect(sent.at(-1)).toEqual({ verb: "since.get", args: {} });
  expect(home.home).toBeTruthy();
});
