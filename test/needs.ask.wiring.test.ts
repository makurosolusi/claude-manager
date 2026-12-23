import { afterEach, expect, test } from "bun:test";
import { existsSync, mkdirSync, realpathSync } from "node:fs";
import { join } from "node:path";
import { MANAGERS_DEFAULTS } from "../src/config/config.managers.ts";
import { MIN_CLAUDE } from "../src/host/health.context.ts";
import { hostCall } from "../src/host/host.client.ts";
import { startManagerHost, type DaemonHandle } from "../src/host/host.daemon.ts";
import type { ManagerRecord } from "../src/host/host.types.ts";
import type { NeedAsk, NeedsView, OwnerQuestion } from "../src/needs/needs.types.ts";
import { ordersDir } from "../src/policy/policy.orders.ts";
import { useTempHome } from "./test.home.ts";

// The real host with a stand-in `claude` child that echoes each message and answers it.

// A message with "hold" in it is answered only when the file FAKE_GO exists.
const CHILD = `
  const { existsSync } = require("node:fs");
  const out = (m) => console.log(JSON.stringify(m));
  for await (const line of console) {
    const m = JSON.parse(line);
    if (m.type !== "user") continue;
    const text = JSON.stringify(m.message.content);
    const init = (id) => out({ type: "system", subtype: "init", cwd: "/p", session_id: id, model: "m", tools: [], permissionMode: "default" });
    init("11111111-2222-4333-8444-555555555555");
    out({ type: "user", uuid: m.uuid, isReplay: true, message: m.message });
    init("99999999-2222-4333-8444-555555555555"); // lines are taken in order: once the host shows this session, it has the echo too
    while (text.includes("hold") && !existsSync(process.env.FAKE_GO)) await Bun.sleep(20);
    out({ type: "assistant", message: { id: "a", content: [{ type: "text", text: "It needs your colour. Shall I push to main?" }] } });
    out({ type: "result", subtype: "success", is_error: false, user_message_uuid: m.uuid });
  }`;

let daemon: DaemonHandle | undefined;
afterEach(async () => {
  await daemon?.shutdown("test");
  daemon = undefined;
});
const home = useTempHome();

async function until<T>(get: () => T | undefined | false | Promise<T | undefined | false>, what: string): Promise<T> {
  for (const deadline = Date.now() + 15_000; ; await Bun.sleep(20)) {
    const v = await get();
    if (v !== undefined && v !== false) return v;
    if (Date.now() > deadline) throw new Error(`no ${what}`);
  }
}

test("his question reaches the chat as a turn, the answer comes back in needs.list, and the reply files no question, request or order", async () => {
  const go = join(home.home, "go");
  daemon = await startManagerHost({
    settings: { ...MANAGERS_DEFAULTS, approvalTimeoutMin: 0 }, claudeVersion: async () => MIN_CLAUDE,
    registry: { claudeBin: ["bun", "-e", CHILD, "--"], env: { PATH: process.env.PATH ?? "",FAKE_GO: go, HOME: home.home } },
  });
  const dir = join(home.home, "proj");
  mkdirSync(dir, { recursive: true });
  const m = await hostCall<ManagerRecord>({ verb: "start", args: { cwd: realpathSync(dir) } });
  const { question } = await hostCall<{ question: OwnerQuestion }>({ verb: "questions.ask", args: { managerId: m.id, question: "Which colour?", because: "only-you-know", tried: "looked" } });
  const key = `question:${question.id}`;
  const needs = () => hostCall<NeedsView>({ verb: "needs.list", args: {} });
  const { ask } = await hostCall<{ ask: NeedAsk }>({ verb: "needs.ask", args: { key, text: "hold on: push now?", by: "owner:loopback" } });
  expect(ask.state).toBe("sent");
  await until(async () => (await hostCall<{ managers: ManagerRecord[] }>({ verb: "list", args: {} })).managers.some((r) => r.sessionId?.startsWith("99999999")), "the turn");
  // The closing hook of that turn: its prose is no second question.
  await hostCall({ verb: "board.close", args: { managerId: m.id, asks: [{ text: "Shall I push to main?" }] } });
  Bun.write(go, "");
  const view = await until(async () => {
    const v = await needs();
    return v.items[0]?.asks?.[0]?.state === "answered" && v;
  }, "the answer");
  expect(view.items).toHaveLength(1);
  expect(view.items[0]).toMatchObject({ key, asks: [{ answer: "It needs your colour. Shall I push to main?" }] });
  expect(existsSync(ordersDir())).toBe(false);
  expect((await hostCall<{ items: unknown[] }>({ verb: "tasks.list", args: {} } as never)).items).toEqual([]);
}, 30_000);
