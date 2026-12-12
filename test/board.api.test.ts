import { describe, expect, test } from "bun:test";
import { HostCallError, HostDownError } from "../src/host/host.client.ts";
import { hostDownOk } from "../src/server/api.routes.ts";
import { type BoardHostCaller, makeBoardModule } from "../src/server/board.api.ts";
import { setPrivacy } from "../src/server/privacy.state.ts";
import type { WriteSession } from "../src/server/write.guard.ts";
import { useTempHome } from "./test.home.ts";

useTempHome();
const BASE = "http://127.0.0.1:5759";
const TOKEN = "t".repeat(64); // test-only token
const RW: WriteSession = { readOnly: false, token: TOKEN };
const MID = "aaaaaaaa-0000-4000-8000-000000000001"; // test-only
const db = undefined as never; // the module never touches the database

const mod = (reply: () => unknown) => {
  const sent: { verb: string; args: unknown }[] = [];
  const call: BoardHostCaller = async (req) => {
    sent.push(req);
    const out = reply();
    if (out instanceof Error) throw out;
    return out;
  };
  return { sent, m: makeBoardModule(call) };
};
const get = (m: ReturnType<typeof mod>["m"], path: string, h: Record<string, string> = { "x-cm-token": TOKEN }) =>
  Promise.resolve(m.read(db, new URL(`${BASE}${path}`), new Request(`${BASE}${path}`, { headers: h }), RW)!);

describe("GET /api/managers/:id/board", () => {
  test("matches only that path, is read-only, and sends the board verb with the manager id", async () => {
    const board = { managerId: MID, at: "x", now: [], steps: [], debt: [], card: null };
    const { sent, m } = mod(() => board);
    expect(m.matches(`/api/managers/${MID}/board`)).toBe(true);
    expect(m.matches(`/api/managers/${MID}/board/`)).toBe(true);
    expect(m.matches(`/api/managers/${MID}`)).toBe(false);
    expect(m.matches(`/api/managers/${MID}/workers`)).toBe(false);
    expect(m.isWrite("POST", `/api/managers/${MID}/board`)).toBe(false);
    const res = await get(m, `/api/managers/${MID}/board`);
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual(board);
    expect(sent).toEqual([{ verb: "board", args: { managerId: MID } }]);
  });

  test("403 without the token, 400 for an unsafe id, host status passes through, host down is 503", async () => {
    const { sent, m } = mod(() => new HostCallError("no manager x", 404));
    expect((await get(m, `/api/managers/${MID}/board`, {})).status).toBe(403);
    expect((await get(m, "/api/managers/..%2Fx/board")).status).toBe(400);
    expect(sent).toEqual([]);
    const missing = await get(m, `/api/managers/${MID}/board`);
    expect(missing.status).toBe(404);
    const down = await get(mod(() => new HostDownError("host is not running")).m, `/api/managers/${MID}/board`);
    expect(down.status).toBe(503);
    const wrapped = await Promise.resolve(hostDownOk(mod(() => new HostDownError("host is not running")).m).read(db, new URL(`${BASE}/api/managers/${MID}/board`), new Request(`${BASE}/api/managers/${MID}/board`, { headers: { "x-cm-token": TOKEN } }), RW));
    expect(wrapped!.status).toBe(200);
    expect(await wrapped!.json()).toMatchObject({ hostDown: true });
  });

  test("privacy mode masks the paths in the board", async () => {
    const home = process.env.HOME!;
    const board = { managerId: MID, at: "x", now: [{ kind: "shell", who: "shell", task: "", last: `cat ${home}/secret/file.txt`, stalled: false }], steps: [], debt: [], card: null };
    const { m } = mod(() => board);
    setPrivacy(true);
    try {
      const text = JSON.stringify(await (await get(m, `/api/managers/${MID}/board`)).json());
      expect(text).not.toContain(`${home}/secret`);
      expect(text).toContain("secret/file.txt"); // masked, not dropped
    } finally {
      setPrivacy(false);
    }
  });
});
