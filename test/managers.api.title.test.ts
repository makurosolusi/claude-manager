import { afterEach, describe, expect, test } from "bun:test";
import { loadConfig, saveConfig } from "../src/config/config.store.ts";
import type { ManagerRecord } from "../src/host/host.types.ts";
import { Approvals } from "../src/host/approvals.ts";
import { buildHandlers, Subscribers } from "../src/host/host.dispatch.ts";
import { TITLE_RANK } from "../src/server/chat.title.ts";
import { HANDLERS, ID, call, h, record, req, useManagersApi } from "./managers.api.fixture.ts";
import { projectIn, regs, setup } from "./manager.registry.fixture.ts";
import { useTempHome } from "./test.home.ts";

// GET /api/managers against a real registry behind the host socket: the title the list resolves is saved on the record,
// so the opened chat (GET /api/managers/:id) shows the same one, and a refresh never loses it.
const home = useTempHome();
useManagersApi();
afterEach(async () => {
  await Promise.all(regs.splice(0).map((r) => r.stopAll()));
});

// test-only: one suspended chat and its session in the analytics DB
const faked = { list: HANDLERS.list, status: HANDLERS.status, title: HANDLERS.title };
afterEach(() => {
  Object.assign(HANDLERS, faked);
});
/** The fake host answers list, status and title from a real registry. */
function realHost(over: Partial<ManagerRecord> = {}) {
  const saved = { state: "" };
  const s = setup({ state: { version: 1, managers: [record({ cwd: projectIn(home.home), status: "suspended", ...over })], pins: {} }, save: (st) => void (saved.state = JSON.stringify(st)) });
  const real = buildHandlers({ registry: s.reg, approvals: new Approvals({ timeoutMin: 0 }), subscribers: new Subscribers(), restore: () => "noop", health: () => [], crashNote: () => null, agents: async () => [] });
  Object.assign(HANDLERS, { list: real.list, status: real.status, title: real.title });
  return { ...s, saved };
}
const seed = (title: string | null, prompt: string) => {
  h.db.run("INSERT INTO sessions (id, project_cwd, title, first_ts, last_ts) VALUES (?, '/tmp/p', ?, '2026-11-28T10:00:00Z', '2026-11-28T10:05:00Z')", [ID, title]);
  h.db.run("INSERT INTO prompts (uuid, session_id, ts, text) VALUES ('u1', ?, '2026-11-28T10:00:01Z', ?)", [ID, prompt]);
};
const listed = async () => ((await call(req("GET", "/api/managers"))).body.managers as { id: string; title?: string }[]).find((m) => m.id === ID)!;
const opened = async () => ((await call(req("GET", `/api/managers/${ID}`))).body.manager as { title?: string });

describe("chat title through the managers API", () => {
  test("the list and the opened chat agree, and the host record keeps the title", async () => {
    const s = realHost();
    seed(null, "fix the invoice export");
    expect((await listed()).title).toBe("fix the invoice export");
    expect((await opened()).title).toBe("fix the invoice export");
    expect(s.reg.list()[0]).toMatchObject({ title: "fix the invoice export", titleRank: TITLE_RANK.prompt });
  });

  test("a refresh after the DB lost its facts keeps the title; Claude's title later upgrades it", async () => {
    const s = realHost();
    seed(null, "fix the invoice export");
    await listed();
    h.db.run("DELETE FROM prompts");
    expect((await listed()).title).toBe("fix the invoice export");
    h.db.run("UPDATE sessions SET title = 'Invoice export bug'");
    expect((await listed()).title).toBe("Invoice export bug");
    expect((await opened()).title).toBe("Invoice export bug");
    expect(s.reg.list()[0]!.titleRank).toBe(TITLE_RANK.sessionName);
  });

  test("\"Keep prompt text\" off: no prompt title in the list or the state file, and a saved one is cleared", async () => {
    await saveConfig({ ...(await loadConfig()), storePromptText: false });
    const s = realHost({ title: "secret customer payroll", titleRank: TITLE_RANK.prompt });
    seed(null, "secret customer payroll");
    const fallback = s.reg.list()[0]!.cwd.split("/").at(-1)!;
    expect((await listed()).title).toStartWith(`${fallback} · `);
    expect((await opened()).title).toStartWith(`${fallback} · `);
    expect(s.reg.list()[0]!.titleRank).toBe(TITLE_RANK.fallback);
    expect(s.saved.state).toContain('"titleRank":4');
    expect(s.saved.state).not.toContain("secret");
  });
});
