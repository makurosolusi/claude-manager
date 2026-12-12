import { describe, expect, test } from "bun:test";
import type { BoardSummary } from "../src/board/board.types.ts";
import { buildHandlers, Subscribers } from "../src/host/host.dispatch.ts";
import type { HandlerContext } from "../src/host/host.socket.ts";
import { SHUTDOWN_SAFE_VERBS, HOST_VERBS, type ManagerRecord } from "../src/host/host.types.ts";
import type { ManagerRegistry } from "../src/host/manager.registry.ts";

const SUMMARY: BoardSummary = { line: "Done · 1 debt", step: null, done: 0, total: 0, stalled: false, debt: 1, card: "done-debt" };
const registry = { list: () => [{ id: "a" }, { id: "b" }], waitingOn: () => null } as unknown as ManagerRegistry;
const handlers = (board?: { summary(id: string): BoardSummary | undefined }) =>
  buildHandlers({ registry, approvals: {} as never, subscribers: new Subscribers(), restore: () => "noop", health: () => [], crashNote: () => null, agents: async () => null, ...(board ? { board } : {}) });

describe("list verb: board summary", () => {
  test("each row carries board from the summary source; a manager without one has none", async () => {
    const h = handlers({ summary: (id) => (id === "a" ? SUMMARY : undefined) });
    const { managers } = (await h.list!({}, {} as HandlerContext)) as unknown as { managers: Record<string, unknown>[] };
    expect(managers[0]).toMatchObject({ id: "a", board: SUMMARY });
    expect(managers[1]?.board).toBeUndefined();
  });

  test("without a board source the list is unchanged", async () => {
    const { managers } = (await handlers().list!({}, {} as HandlerContext)) as unknown as { managers: Record<string, unknown>[] };
    expect(managers.map((m) => m.board)).toEqual([undefined, undefined]);
  });

  test("board and board.close are host verbs; only board is shutdown-safe", () => {
    expect(HOST_VERBS).toContain("board");
    expect(HOST_VERBS).toContain("board.close");
    expect(SHUTDOWN_SAFE_VERBS.has("board")).toBe(true);
    expect(SHUTDOWN_SAFE_VERBS.has("board.close")).toBe(false);
  });
});
