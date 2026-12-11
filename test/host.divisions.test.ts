import { describe, expect, test } from "bun:test";
import { addDivision } from "../src/divisions/divisions.service.ts";
import { loadConfig, saveConfig } from "../src/config/config.store.ts";
import { divisionManagerAgents } from "../src/config/config.divisions.ts";
import { buildHandlers, Subscribers } from "../src/host/host.dispatch.ts";
import { mainSessionRows } from "../src/host/host.grants.ts";
import type { HandlerContext } from "../src/host/host.socket.ts";
import type { ManagerRegistry } from "../src/host/manager.registry.ts";
import { outsideSessions } from "../src/managers/outside.sessions.ts";
import { useTempHome } from "./test.home.ts";

useTempHome();
const CTX = { conn: {}, push: () => {}, onClose: () => {} } as HandlerContext;

async function withFrontend() {
  const config = addDivision(await loadConfig(), { id: "frontend", template: "frontend" }).config;
  await saveConfig(config);
  return config;
}

describe("division managers as main sessions", () => {
  test("mainSessionRows lists every <id>-manager so a manager cannot grant its own division row", async () => {
    const config = await withFrontend();
    expect(divisionManagerAgents(config)).toEqual(["frontend-manager"]);
    expect(await mainSessionRows(config)).toEqual(["main", "manager", "frontend-manager"]);
    expect(await mainSessionRows()).toEqual(["main", "manager"]);
  });

  test("a live terminal session running <id>-manager is listed as a manager, a plain agent is not", () => {
    const live = (id: string, main_agent: string) => ({ id, cwd: "/w", title: null, last_ts: new Date().toISOString(), main_agent, model: null, context_used: 0, max_context: 0 }) as never;
    const kinds = outsideSessions([live("a", "frontend-manager"), live("b", "frontend-helper")], null, [], Date.now(), ["frontend-manager"]);
    expect(Object.fromEntries(kinds.map((k) => [k.sessionId, k.kind]))).toEqual({ a: "manager", b: "session" });
  });
});

describe("host start verb", () => {
  const started: Record<string, unknown>[] = [];
  const registry = { start: async (o: Record<string, unknown>) => (started.push(o), { id: "m1" }), takeRoomNote: () => null } as unknown as ManagerRegistry;
  const handlers = (loadConfig?: () => Promise<never>) => buildHandlers({ registry, approvals: {} as never, subscribers: new Subscribers(), restore: () => "noop", health: () => [], crashNote: () => null, agents: async () => null, ...(loadConfig ? { loadConfig } : {}) });

  test("the start result carries the make-room note when the registry suspended a manager", async () => {
    const reg = { start: async () => ({ id: "m1" }), takeRoomNote: () => "suspended m0 to make room" } as unknown as ManagerRegistry;
    const h = buildHandlers({ registry: reg, approvals: {} as never, subscribers: new Subscribers(), restore: () => "noop", health: () => [], crashNote: () => null, agents: async () => null });
    expect(await h.start!({ cwd: "/w" }, CTX)).toMatchObject({ id: "m1", note: "suspended m0 to make room" });
  });

  test("division resolves to the division manager agent", async () => {
    const config = await withFrontend();
    started.length = 0;
    await handlers(async () => config as never).start!({ cwd: "/w", division: "frontend" }, CTX);
    expect(started.at(-1)).toMatchObject({ cwd: "/w", agent: "frontend-manager" });
    await handlers(async () => config as never).start!({ cwd: "/w", division: "default" }, CTX);
    expect(started.at(-1)!.agent).toBeUndefined();
  });

  test("an unknown division, a division with an agent, or a host without config is refused", async () => {
    const config = await withFrontend();
    const h = handlers(async () => config as never);
    await expect(h.start!({ cwd: "/w", division: "ghost" }, CTX)).rejects.toThrow('unknown division "ghost". Divisions: default, frontend');
    await expect(h.start!({ cwd: "/w", division: "frontend", agent: "coder" }, CTX)).rejects.toThrow("cannot be combined");
    await expect(handlers().start!({ cwd: "/w", division: "frontend" }, CTX)).rejects.toThrow("cannot resolve divisions");
  });

  test("without a division the agent passes through unchanged", async () => {
    started.length = 0;
    await handlers().start!({ cwd: "/w", agent: "coder" }, CTX);
    expect(started.at(-1)).toMatchObject({ agent: "coder" });
  });
});
