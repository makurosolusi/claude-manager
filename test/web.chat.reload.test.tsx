// T-1774: after a reload the open chat is drawn from the rows the tab kept, claims nothing about now, and then takes over what is new.
import { afterEach, describe, expect, test } from "bun:test";
import { flushSync } from "react-dom";
import type { ManagerRecord } from "../src/host/host.types.ts";
import { finishedRows, heldStart, useHoldChat } from "../src/web/components/manager.session.held.ts";
import { useWorkspaceSend } from "../src/web/lib/workspace.send.ts";
import { emptyView, type ChatView } from "../src/web/components/manager.session.model.tsx";
import { heldKey, peek } from "../src/web/lib/api.store.ts";
import { fill } from "../src/web/lib/first.draw.ts";
import type { HeldChat } from "../src/web/lib/view.tab.allow.ts";
import { ID, all, approval, draw, frame, installCatchUp, lose, root, rows, server, session, settle, snapshot } from "./web.chat.catchup.helpers.tsx";

installCatchUp();
afterEach(() => fill([]));

const row = { id: ID, cwd: "/work", label: "Shop", agent: "claude", mode: "chat", status: "working", pid: 7, createdAt: "2026-12-01T00:00:00.000Z", restarts: [], transcriptPath: "/t", workers: 2 };
const user = (n: number) => ({ id: `u${n}`, role: "user" as const, text: `turn ${n}`, toolIds: [] });

/** The store as a reload leaves it, with the first read of the chat held back; the result lets it answer. */
function reloaded(from: number, to: number): () => void {
  const okAt = Date.now() - 1_000;
  fill([
    { url: `cm:chat:${ID}`, path: `chat:${ID}`, data: { rows: Array.from({ length: to - from + 1 }, (_, i) => user(from + i)) }, okAt },
    { url: "/api/managers", path: "/api/managers", data: { managers: [row], others: [], max: 5 }, okAt },
  ]);
  const gate = Promise.withResolvers<void>();
  server.gate = gate.promise;
  return gate.resolve;
}
async function answered(go: () => void): Promise<void> {
  go();
  await settle();
  frame({ type: "ready" });
  snapshot();
  await settle();
}

describe("a chat opened from the kept copy", () => {
  test("its first draw has the kept rows and claims nothing about now", () => {
    reloaded(1, 3);
    server.approvals = [approval("a1")];
    draw("visible");
    expect(session.load.state).toBe("ready");
    expect(rows()).toEqual(all(1, 3));
    expect(session.fresh).toBe(false);
    expect(session.view.chat.turn).toBe("idle");
    expect(session.approvals).toEqual([]);
    expect(session.manager).toMatchObject({ status: "waiting", pid: null });
  });

  test("a message queued when the tab was kept is offered neither again nor as running, until the read says it still waits", async () => {
    const queued = { uuid: "q1", text: "later please" };
    const kept = { ...row, line: [queued], waitsBefore: 2, waiting: [queued], unread: { uuids: ["q1"] } };
    fill([
      { url: `cm:chat:${ID}`, path: `chat:${ID}`, data: { rows: [user(1)] }, okAt: Date.now() },
      { url: "/api/managers", path: "/api/managers", data: { managers: [kept], others: [], max: 5 }, okAt: Date.now() },
    ]);
    const manager = heldStart(ID)!.manager;
    for (const field of ["line", "waitsBefore", "waiting", "unread"] as const) expect(manager[field]).toBeUndefined();

    let sends: ReturnType<typeof useWorkspaceSend>;
    const Probe = ({ rec }: { rec: ManagerRecord }) => { sends = useWorkspaceSend(ID, undefined, rec); return null; };
    flushSync(() => root.render(<Probe rec={manager} />));
    expect(sends!.pending).toEqual([]);
    flushSync(() => root.render(<Probe rec={{ ...manager, waiting: [queued] }} />));
    await settle();
    expect(sends!.pending.map((p) => p.text)).toEqual(["later please"]);
  });

  test("the answer joins the kept rows: nothing twice, nothing missing, and now the approval is there", async () => {
    const go = reloaded(1, 3);
    server.turns = 6;
    server.ring = [6];
    server.approvals = [approval("a1")];
    draw("visible");
    await answered(go);
    expect(rows()).toEqual(all(1, 6));
    expect(session.fresh).toBe(true);
    expect(session.view.kept).toBeUndefined();
    expect(session.view.gap).toBeUndefined();
    expect(session.approvals.map((a) => a.id)).toEqual(["a1"]);
  });

  test("the same content again leaves the rows as they were", async () => {
    const go = reloaded(1, 3);
    draw("visible");
    await answered(go);
    expect(rows()).toEqual(all(1, 3));
  });

  test("a link lost before the first answer keeps the rows, and the answer still lands", async () => {
    const go = reloaded(1, 3);
    draw("visible");
    lose();
    expect(rows()).toEqual(all(1, 3));
    await answered(go);
    expect(session.fresh).toBe(true);
    expect(rows()).toEqual(all(1, 3));
  });

  test("without a kept chat it waits for the answer as before", () => {
    draw("visible");
    expect(session.load.state).toBe("loading");
  });
});

describe("holding a chat", () => {
  const view = (patch: Partial<ChatView>, messages: object[], turn = "idle"): ChatView => {
    const v = emptyView();
    return { ...v, ...patch, chat: { ...v.chat, messages, turn } as ChatView["chat"] };
  };
  function Holder({ v }: { v: ChatView }) {
    useHoldChat(ID, v, []);
    return null;
  }
  const held = () => (peek(heldKey(`chat:${ID}`))?.data as HeldChat | undefined)?.rows.map((m) => m.id);

  test("leaves out an answer still being written, keeps a finished one", () => {
    const messages = [user(1), { id: "a1", role: "assistant", text: "Do", toolIds: [] }];
    expect(finishedRows(view({}, messages, "running"), []).map((m) => m.id)).toEqual(["u1"]);
    expect(finishedRows(view({}, messages), []).map((m) => m.id)).toEqual(["u1", "a1"]);
  });

  test("is done when he leaves it, but never from a chat that is itself only kept", () => {
    flushSync(() => root.render(<Holder v={view({ kept: true }, [user(1)])} />));
    flushSync(() => root.render(null));
    expect(held()).toBeUndefined();
    flushSync(() => root.render(<Holder v={view({}, [user(1), user(2)])} />));
    flushSync(() => root.render(null));
    expect(held()).toEqual(["u1", "u2"]);
  });
});
