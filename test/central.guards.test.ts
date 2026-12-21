import { afterEach, describe, expect, test } from "bun:test";
import { mkdirSync, realpathSync } from "node:fs";
import { join } from "node:path";
import { crossProjectCheck } from "../src/host/central.guard.ts";
import { CENTRAL_HINT } from "../src/host/central.rules.ts";
import { centralVerbs } from "../src/host/central.ts";
import { buildHandlers, Subscribers } from "../src/host/host.dispatch.ts";
import type { HostState, ManagerRecord } from "../src/host/host.types.ts";
import type { ManagerRegistry } from "../src/host/manager.registry.ts";
import { markActor } from "../src/server/access.guard.ts";
import type { ApiModule } from "../src/server/api.routes.ts";
import { makeBrainModule } from "../src/server/brain.api.ts";
import { makeModeModule } from "../src/server/managers.mode.api.ts";
import { makeSwitchModule } from "../src/server/managers.switch.api.ts";
import { makeSmartModule } from "../src/server/smart.api.ts";
import { makeWorkersModule } from "../src/server/workers.api.ts";
import type { WriteSession } from "../src/server/write.guard.ts";
import { setup, T0 } from "./manager.registry.fixture.ts";
import { termSetup } from "./manager.terminal.fixture.ts";
import { useTempHome } from "./test.home.ts";

// T-857: the Central guard on every write route that targets another manager, and the Central record's lifecycle.

const home = useTempHome();
const regs: ManagerRegistry[] = [];
afterEach(async () => void (await Promise.all(regs.splice(0).map((r) => r.stopAll()))));

const PORT = 5759;
const BASE = `http://127.0.0.1:${PORT}`;
const TOKEN = "t".repeat(64); // test-only token
const RW: WriteSession = { readOnly: false, token: TOKEN };
// test-only ids: MINE and MINE2 share project "k", THEIRS is project "o", CENTRAL is Central
const [MINE, MINE2, THEIRS, CENTRAL] = ["aaaaaaaa-0000-4000-8000-000000000001", "aaaaaaaa-0000-4000-8000-000000000002", "aaaaaaaa-0000-4000-8000-000000000003", "aaaaaaaa-0000-4000-8000-00000000000c"];

const rec = (id: string, projectKey: string, o: Partial<ManagerRecord> = {}): ManagerRecord => ({
  id, cwd: `/w/${projectKey}`, projectKey, brainKey: projectKey, agent: "manager", mode: "chat", pinned: false, status: "waiting", transcriptPath: null,
  createdAt: new Date(T0).toISOString(), lastEventAt: null, pid: null, exit: null, restarts: [], ...o,
});
const team = (central = true) => [rec(MINE, "k"), rec(MINE2, "k"), rec(THEIRS, "o"), ...(central ? [rec(CENTRAL, "central", { central: true })] : [])];

/** A host stand-in: `list` answers the records, every other verb is recorded and answered with `{}`. */
function fakeHost(list = team()) {
  const sent: string[] = [];
  const call = async (req: { verb: string; args?: unknown }): Promise<never> => {
    if (req.verb === "list") return { managers: list } as never;
    sent.push(req.verb);
    return { ok: true } as never;
  };
  return { sent, call };
}

const post = (mod: ApiModule, path: string, body: unknown, agent?: string | null) => {
  const r = new Request(`${BASE}${path}`, { method: "POST", headers: { origin: BASE, "x-cm-token": TOKEN, "content-type": "application/json" }, body: JSON.stringify(body) });
  if (agent !== undefined) markActor(r, `manager:${agent ?? "unknown"}`, { agent: true, id: agent, by: `manager:${agent ?? "unknown"}` });
  return mod.write(r, undefined as never, path, RW, PORT) as Promise<Response>;
};

const ROUTES: { name: string; mod: (h: ReturnType<typeof fakeHost>) => ApiModule; path: (id: string) => string; body: unknown; verb: string }[] = [
  { name: "workers stop", mod: (h) => makeWorkersModule(h.call), path: (id) => `/api/managers/${id}/workers/t1/stop`, body: {}, verb: "workers.control" },
  { name: "workers stop-all", mod: (h) => makeWorkersModule(h.call), path: (id) => `/api/managers/${id}/workers/stop-all`, body: { confirm: true }, verb: "workers.control" },
  { name: "mode", mod: (h) => makeModeModule(h.call), path: (id) => `/api/managers/${id}/mode`, body: { mode: "terminal" }, verb: "mode" },
  { name: "division", mod: (h) => makeSwitchModule(h.call), path: (id) => `/api/managers/${id}/division`, body: { division: "frontend" }, verb: "switch" },
  { name: "model", mod: (h) => makeSmartModule({ call: h.call, now: () => new Date(T0) }), path: (id) => `/api/managers/${id}/model`, body: { model: "opus" }, verb: "model" },
  { name: "checkpoint", mod: (h) => makeBrainModule(h.call), path: (id) => `/api/managers/${id}/checkpoint`, body: {}, verb: "checkpoint" },
];

describe("cross-project guard on the other manager write routes", () => {
  for (const r of ROUTES) {
    test(`${r.name}: another project, Central and an unknown agent are refused; own project, Central itself and the owner pass`, async () => {
      const h = fakeHost();
      const mod = r.mod(h);
      for (const [target, agent] of [[THEIRS, MINE], [CENTRAL, MINE], [MINE, null], [MINE, "worker-x"]] as const) {
        const res = await post(mod, r.path(target), r.body, agent);
        expect(res.status).toBe(403);
        expect(await res.json()).toEqual({ error: CENTRAL_HINT });
      }
      expect(h.sent).toEqual([]);
      expect((await post(mod, r.path(MINE2), r.body, MINE)).status).toBe(200);
      expect((await post(mod, r.path(THEIRS), r.body, CENTRAL)).status).toBe(200);
      expect((await post(mod, r.path(THEIRS), r.body)).status).toBe(200); // the owner's page
      expect(h.sent).toEqual([r.verb, r.verb, r.verb]);
    });
  }

  test("with no Central nothing is refused, and the owner's request never reads the host's list", async () => {
    const h = fakeHost(team(false));
    expect((await post(makeModeModule(h.call), `/api/managers/${THEIRS}/mode`, { mode: "chat" }, null)).status).toBe(200);
    let listed = 0;
    const owner = makeModeModule(async (req) => (req.verb === "list" ? (listed++, { managers: team() }) : {}));
    expect((await post(owner, `/api/managers/${THEIRS}/mode`, { mode: "chat" })).status).toBe(200);
    expect(listed).toBe(0);
  });

  test("brain writes: another project's brain is refused, its own (by brain key) passes", async () => {
    const h = fakeHost([...team(), rec(MINE, "k", { brainKey: "k-wt" })].slice(1));
    const mod = makeBrainModule(h.call);
    const res = await post(mod, "/api/brain/o/items/n1", { action: "pin" }, MINE);
    expect(res.status).toBe(403);
    expect((await post(mod, "/api/brain/elsewhere/items/n1", { action: "pin" }, MINE)).status).toBe(403);
    expect((await post(mod, "/api/brain/k-wt/items/n1", { action: "pin" }, MINE)).status).toBe(200);
    expect(h.sent).toEqual(["brain.item"]);
  });

  test("crossProjectCheck: an unresolvable target is refused for agents only while a Central exists", async () => {
    const agent = { agent: true, id: MINE, by: `manager:${MINE}` };
    expect(await crossProjectCheck(agent, () => null, async () => team())).toBe(CENTRAL_HINT);
    expect(await crossProjectCheck({ ...agent, id: CENTRAL }, () => null, async () => team())).toBeNull();
    expect(await crossProjectCheck(agent, () => null, async () => team(false))).toBeNull();
    expect(await crossProjectCheck({ agent: false, id: null, by: "cli" }, () => null, async () => team())).toBeNull();
  });
});

describe("Central's record", () => {
  test("recover new and brain on Central keep the flag; the old record loses it, so there is still exactly one Central", async () => {
    mkdirSync(join(home.home, "central"), { recursive: true });
    const s = termSetup(regs, home.home);
    const cwd = realpathSync(join(home.home, "central"));
    const c = await s.reg.markCentral((await s.reg.start({ cwd, agent: "central" })).id);
    const handlers = buildHandlers({ registry: s.reg, approvals: {} as never, subscribers: new Subscribers(), restore: () => "noop", health: () => [], crashNote: () => null, agents: async () => null });
    const ctx = { conn: {}, push: () => undefined, onClose: () => undefined };
    const fresh = (await handlers.recover!({ managerId: c.id, how: "new" }, ctx)) as ManagerRecord;
    expect(fresh).toMatchObject({ central: true, pinned: true });
    expect(s.reg.list().filter((m) => m.central).map((m) => m.id)).toEqual([fresh.id]);
    const again = (await handlers.recover!({ managerId: fresh.id, how: "brain" }, ctx)) as ManagerRecord;
    expect(s.reg.list().filter((m) => m.central).map((m) => m.id)).toEqual([again.id]);
  });

  test("a done report to an idle Central waits as the saved pending note: it survives a host restart, no turn is started", async () => {
    let saved: HostState | undefined;
    const c = rec(CENTRAL, "central", { central: true, status: "suspended" });
    const s = setup({ state: { version: 1, managers: [c, rec(MINE, "k")], pins: {} }, save: (st) => void (saved = structuredClone(st)) });
    const v = centralVerbs({ reg: s.reg, paused: () => false, db: null, folders: () => [], log: () => undefined, notes: () => [] });
    expect(await v["central.report"]({ managerId: MINE, kind: "done", title: "checkout fixed" })).toEqual({ delivered: "note" });
    expect(s.cmds).toEqual([]);
    const reloaded = setup({ state: saved }).reg.list().find((m) => m.id === CENTRAL)!;
    expect(reloaded.note).toContain("done: checkout fixed");
    expect(reloaded.exit).toBeNull();
  });
});
