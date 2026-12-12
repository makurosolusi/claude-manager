import { describe, expect, test } from "bun:test";
import type { BoardSummary } from "../src/board/board.types.ts";
import type { ManagerRecord } from "../src/host/host.types.ts";
import { managerTurns, nodeManagers } from "../src/nodes/nodes.managers.ts";
import { liveStatus, type NodeRow } from "../src/nodes/nodes.service.ts";
import type { RunSsh } from "../src/nodes/nodes.ssh.ts";

const SUMMARY: BoardSummary = { line: 'coder: running "bun test" 12/45m · 3/8 · 2 debt', step: "T-3 Add login", done: 3, total: 8, stalled: false, debt: 2, card: "open" };
const ROW: NodeRow = { name: "n1", alias: "n1", instanceId: null, cursor: 0, state: "ok", lastSeenAt: null, nodeVersion: null, protocol: null, lastError: null };
const rec = (id: string, board?: BoardSummary) => ({ id, name: id, status: "waiting", lastTurnOk: true, lastError: null, ...(board ? { board } : {}) }) as unknown as ManagerRecord & { board?: BoardSummary };
const sshWith = (status: object): RunSsh => async () => ({ code: 0, stdout: JSON.stringify({ protocol: 1, ...status }), stderr: "", timedOut: false, authFailed: false });

describe("nodes.managers: board passthrough", () => {
  test("the host's board summary rides on each manager turn; a manager without one has no field", () => {
    const turns = managerTurns([rec("m1", SUMMARY), rec("m2")]);
    expect(turns[0]?.board).toEqual(SUMMARY);
    expect(turns[1]).not.toHaveProperty("board");
  });

  test("nodeManagers returns them from the list verb", async () => {
    const turns = await nodeManagers(async () => [rec("m1", SUMMARY)]);
    expect(turns?.[0]).toMatchObject({ id: "m1", board: SUMMARY });
  });
});

describe("liveStatus: managers with board summaries", () => {
  test("a node that reports boards gives managers with cleaned summaries", async () => {
    const live = await liveStatus({ ssh: sshWith({ managers: [{ id: "m1", name: "alpha", status: "waiting", board: { ...SUMMARY, line: "\u001b[31mDone\u001b[0m\n· 1 debt" } }, { id: "m2", name: null, status: "working" }] }) }, ROW);
    expect(live.managers).toEqual([
      { id: "m1", name: "alpha", board: { ...SUMMARY, line: "Done · 1 debt" } },
      { id: "m2", name: null },
    ]);
  });

  test("an old node (managers without boards, or none) has no managers field", async () => {
    expect(await liveStatus({ ssh: sshWith({ managers: [{ id: "m1", name: "a", status: "waiting" }] }) }, ROW)).not.toHaveProperty("managers");
    expect(await liveStatus({ ssh: sshWith({}) }, ROW)).not.toHaveProperty("managers");
    expect(await liveStatus({ ssh: sshWith({ managers: "junk" }) }, ROW)).not.toHaveProperty("managers");
  });

  test("a malformed summary is dropped, an unknown card state becomes null, an over-long line is cut", async () => {
    const live = await liveStatus({ ssh: sshWith({ managers: [{ id: "m1", board: { ...SUMMARY, card: "bogus", line: "x".repeat(500) } }, { id: "m2", board: { line: 5 } }, { id: "m3", board: SUMMARY }] }) }, ROW);
    const byId = Object.fromEntries((live.managers ?? []).map((m) => [m.id, m]));
    expect(byId.m1?.board?.card).toBeNull();
    expect(byId.m1?.board?.line.length).toBeLessThanOrEqual(120);
    expect(byId.m2).not.toHaveProperty("board");
    expect(byId.m3?.board).toEqual(SUMMARY);
  });
});
