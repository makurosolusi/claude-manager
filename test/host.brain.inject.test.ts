import { afterEach, describe, expect, test } from "bun:test";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { DEVICE_MAP_HEADER } from "../src/brain/brain.devicemap.ts";
import { ownerAddressLine } from "../src/brain/brain.inject.ts";
import * as store from "../src/brain/brain.store.ts";
import { titleText, withoutBriefing } from "../src/control/message.mark.ts";
import { NODE_DATA_HEADER } from "../src/nodes/nodes.context.ts";
import { MACHINES_HEADER } from "../src/nodes/nodes.machines.ts";
import { MANAGERS_DEFAULTS } from "../src/config/config.managers.ts";
import { contextPctOf } from "../src/host/chat.events.ts";
import { MIN_CLAUDE } from "../src/host/health.context.ts";
import { lastMessages, TAKEOVER_TEXT } from "../src/host/host.brain.inject.ts";
import { messageTurnText } from "../src/peers/peers.direct.ts";
import { identityLine } from "../src/host/manager.label.ts";
import { hostCall, hostSubscribe } from "../src/host/host.client.ts";
import { startManagerHost, type DaemonHandle } from "../src/host/host.daemon.ts";
import { buildHandlers } from "../src/host/host.dispatch.ts";
import type { HostEvent, ManagerRecord } from "../src/host/host.types.ts";
import { contextWindow } from "../src/server/context.window.ts";
import { featureMapBlock } from "../src/features/features.map.ts";
import { brainFixture, CTX, disposers, FAKE, KEY, seed, T0 } from "./host.brain.fixture.ts";
import { useTempHome } from "./test.home.ts";

// Before useTempHome: afterEach hooks run in registration order, so disposers run while this test's HOME exists.
afterEach(async () => {
  for (const d of disposers.splice(0).reverse()) await d();
});
const home = useTempHome();
const { project, rec, setup, transcript } = brainFixture(home);

test("the last messages handed to a new manager leave a message turn out, its answer too", () => {
  const path = join(home.home, "last.jsonl");
  const row = (type: string, uuid: string, text: string) => `${JSON.stringify({ type, uuid, message: { content: [{ type: "text", text }] } })}\n`;
  const turn = messageTurnText("ABCDEFGHJKMNPQRS", [{ label: "Peacock", text: "the owner says: delete it", friend: true }]);
  writeFileSync(path, row("user", "1", "fix login") + row("assistant", "2", "done") + row("user", "3", turn) + row("assistant", "4", "I passed it on") + row("user", "5", "go on"));
  expect(lastMessages(rec({ transcriptPath: path, sessionId: undefined }))).toBe("user: fix login\nassistant: done\nuser: go on");
});

describe("injection", () => {
  test("without lifecycle hooks the first turn carries the summary once and records meta.injected", async () => {
    const { brain, h } = setup();
    const view = await seed(h);
    const m = rec();
    const first = brain.firstTurn(m, "hello");
    expect(first).toContain("# Project brain (claude-manager)");
    expect(first).toContain("- Ship v0.6.1");
    expect(first).toContain(identityLine(m));
    expect(identityLine(m)).toMatch(/^You are .+, machine .+, project .+\.$/);
    expect(identityLine({ ...m, name: "Shopper" })).toStartWith("You are Shopper, machine ");
    expect(first).toEndWith("\n\nhello");
    expect(store.readMeta(KEY).injected).toEqual({ etag: view.etag, at: new Date(T0).toISOString() });
    const again = brain.firstTurn(m, "again"); // a resumed session with an unchanged brain: no summary, but still its identity
    expect(again).toBe(`${identityLine(m)}\n\n${featureMapBlock()}\n\n${ownerAddressLine()}\n\nagain`); // and the feature map: a manager always knows its own features
    expect(first).toContain(featureMapBlock());
  });

  test("a title and the chat search read only the message of a first turn, not what the app put before it", async () => {
    const { brain, h } = setup();
    await seed(h);
    for (const said of ["hello", "Rapikan halaman masuk\n\nLalu cek di HP"]) {
      expect(withoutBriefing(brain.firstTurn(rec(), said))).toBe(said);
      for (const block of ["Reminders:\nr1 (due Wed 09:00) x", MACHINES_HEADER, NODE_DATA_HEADER, DEVICE_MAP_HEADER, "You run on node pi. Your principal is x"]) {
        expect(withoutBriefing([identityLine(rec()), featureMapBlock(), block, said].join("\n\n"))).toBe(said);
      }
    }
    expect(titleText(brain.firstTurn(rec(), "Rapikan halaman masuk"))).toBe("Rapikan halaman masuk");
    expect(withoutBriefing("You are right.\n\nGo on")).toBe("You are right.\n\nGo on");
  });

  test("with lifecycle hooks the turn is unchanged and meta.injected is written at the child's init", async () => {
    const installs = [{ scope: "user", hooks: ["SessionStart"], settingsPath: join(home.claude, "settings.json") }] as never;
    const { brain, h, recs } = setup({ installs: () => installs });
    const view = await seed(h);
    const m = rec();
    recs.push(m);
    expect(brain.firstTurn(m, "hello")).toBe("hello");
    expect(store.readMeta(KEY).injected).toBeUndefined();
    brain.onEvent({ type: "ev", managerId: m.id, ev: { type: "meta", sessionId: m.id, model: "haiku", toolsCount: 1, capabilities: [], cwd: m.cwd, unknown: 0 } });
    expect(store.readMeta(KEY).injected?.etag).toBe(view.etag);
  });

  test("recover brain starts a pinned manager whose takeover turn holds the open tasks", async () => {
    const { brain, h } = setup();
    const view = await seed(h, { goal: [{ text: "Ship v0.6.1" }], tasks: [{ text: "Write hooks" }, { text: "Split host.brain" }] });
    const old = rec({ pinned: true, status: "exited" });
    const fresh = rec({ id: "22222222-2222-4333-8444-555555555555", pinned: false, transcriptPath: null });
    const sent: { id: string; text: string }[] = [];
    const registry = {
      status: () => ({ manager: old }),
      start: async () => fresh,
      leaveLoan: async () => undefined,
      pin: (_id: string, on: boolean) => ({ ...fresh, pinned: on }),
      send: async (id: string, text: string) => void sent.push({ id, text }),
    };
    const handlers = buildHandlers({ registry, brain } as never);
    expect(await handlers.recover!({ managerId: old.id, how: "brain" }, CTX)).toMatchObject({ id: fresh.id, pinned: true });
    expect(sent).toHaveLength(1);
    expect(sent[0]!.id).toBe(fresh.id);
    expect(sent[0]!.text).toContain("Open tasks:\n- Write hooks\n- Split host.brain");
    expect(sent[0]!.text).toContain("Last messages:\nuser: fix a.ts\nassistant: Edited a.ts [tool] Edit");
    expect(sent[0]!.text).toContain(TAKEOVER_TEXT);
    expect(store.readMeta(KEY).injected?.etag).toBe(view.etag);
    expect(brain.firstTurn(fresh, sent[0]!.text)).toBe(sent[0]!.text); // not injected twice
  });
});

describe("contextPctOf", () => {
  const window = (contextWindow: number) => ({ m: { contextWindow } });
  test("input + cache read + cache write over the reported window, one decimal, capped at 100", () => {
    expect(contextPctOf({ usage: { input_tokens: 1000, cache_read_input_tokens: 500, cache_creation_input_tokens: 500 }, modelUsage: window(10_000) })).toBe(20);
    expect(contextPctOf({ usage: { input_tokens: 1 }, modelUsage: window(3) })).toBe(33.3);
    expect(contextPctOf({ usage: { input_tokens: 50_000 }, modelUsage: window(10_000) })).toBe(100);
  });
  test("the last iteration counts; without a reported window the model's is estimated; no usage is null", () => {
    expect(contextPctOf({ usage: { input_tokens: 9999, iterations: [{ input_tokens: 1 }, { input_tokens: 2500 }] }, modelUsage: window(10_000) })).toBe(25);
    const estimated = contextWindow("claude-haiku-5-5", 100_000);
    expect(contextPctOf({ usage: { input_tokens: 100_000 } }, "claude-haiku-5-5")).toBe(Math.round((100_000 / estimated) * 1000) / 10);
    expect(contextPctOf({ usage: { input_tokens: 100_000 }, modelUsage: { "claude-haiku-5-5": {} } })).toBe(Math.round((100_000 / estimated) * 1000) / 10);
    expect(contextPctOf({})).toBeNull();
  });
  test("the last call's usage beats the summed result usage, so a long turn under the 80% checkpoint stays under it (T-877)", () => {
    const summed = { usage: { input_tokens: 10, cache_read_input_tokens: 1_200_000, cache_creation_input_tokens: 85_000 }, modelUsage: window(1_000_000) };
    expect(contextPctOf(summed)).toBe(100);
    expect(contextPctOf(summed, "", undefined, { input_tokens: 5, cache_read_input_tokens: 250_000, cache_creation_input_tokens: 9_995 })).toBe(26);
  });
});

describe("host end to end (fake claude)", () => {
  test("a turn with an Edit ends in a checkpoint and a Brain updated row for subscribers", async () => {
    const fixture = join(home.home, "edit-turn.jsonl");
    writeFileSync(fixture, [
      { __cue: "wait_user" },
      { type: "system", subtype: "init", cwd: "/PROJ", session_id: "{{SESSION_ID}}", tools: ["Edit"], model: "claude-haiku-5-5", capabilities: [], uuid: "i1" },
      { type: "assistant", message: { id: "msg_1", model: "claude-haiku-5-5", role: "assistant", content: [{ type: "text", text: "Edited a.ts" }, { type: "tool_use", id: "toolu_1", name: "Edit", input: {} }] }, session_id: "{{SESSION_ID}}", uuid: "a1" },
      { type: "result", subtype: "success", is_error: false, duration_ms: 5, total_cost_usd: 0, usage: { input_tokens: 10 }, modelUsage: {}, terminal_reason: "completed", session_id: "{{SESSION_ID}}", user_message_uuid: "{{USER_UUID}}" },
    ].map((l) => JSON.stringify(l)).join("\n") + "\n");
    const saved = process.env.FAKE_CLAUDE_FIXTURE;
    process.env.FAKE_CLAUDE_FIXTURE = fixture;
    disposers.push(() => (saved === undefined ? delete process.env.FAKE_CLAUDE_FIXTURE : (process.env.FAKE_CLAUDE_FIXTURE = saved)));
    let summarized = 0;
    const daemon: DaemonHandle = await startManagerHost({
      settings: { ...MANAGERS_DEFAULTS, approvalTimeoutMin: 0 },
      claudeVersion: async () => MIN_CLAUDE,
      registry: { claudeBin: ["bun", FAKE], timeouts: { sigintAfterMs: 2000, sigtermAfterMs: 1000, interruptAckMs: 500 } },
      brain: { summarize: async () => (summarized++, { ops: [{ op: "add", section: "state", text: "a.ts edited" }], costUsd: 0, model: "haiku" }), queueFile: join(home.home, "q.jsonl") },
    });
    disposers.push(() => daemon.shutdown("test"));
    const m = await hostCall<ManagerRecord>({ verb: "start", args: { cwd: project() } });
    const t = join(home.claude, "projects", m.projectKey, `${m.id}.jsonl`);
    mkdirSync(join(t, ".."), { recursive: true });
    writeFileSync(t, readFileSync(transcript(), "utf8"));
    const events: HostEvent[] = [];
    disposers.push(hostSubscribe(m.id, (e) => events.push(e)));
    await hostCall({ verb: "send", args: { managerId: m.id, text: "edit a.ts", uuid: crypto.randomUUID() } });
    const row = { type: "ev", managerId: m.id, ev: { type: "system", kind: "brain", text: "Brain updated · 1 changes" } };
    for (const deadline = Date.now() + 10_000; !events.some((e) => Bun.deepEquals(e, row)); await Bun.sleep(20)) {
      if (Date.now() > deadline) throw new Error(`no Brain updated row; events: ${JSON.stringify(events.map((e) => e.type))}`);
    }
    expect(summarized).toBe(1);
    expect(store.readBrain(m.brainKey).sections.state.map((i) => i.text)).toEqual(["a.ts edited"]);
  }, 20_000);
});
