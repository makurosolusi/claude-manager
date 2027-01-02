import { afterEach, describe, expect, spyOn, test } from "bun:test";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { CliError } from "../src/cli.error.ts";
import type { UiEvent } from "../src/host/chat.events.ts";
import type { hostCall, hostSubscribe } from "../src/host/host.client.ts";
import { markActor } from "../src/server/access.guard.ts";
import { createAtOnceStore } from "../src/server/at.once.store.ts";
import { atOnce, atOnceSpeaks, hostDeps, makeAtOnce, type WireDeps } from "../src/server/at.once.wire.ts";
import { routeIdAction } from "../src/server/managers.id.api.ts";
import { stageImage } from "../src/server/workspace.upload.ts";
import type { AtOnceItem } from "../src/voice/at.once.types.ts";
import { call, calls, HANDLERS, ID, LAN, LAN_SESSION, OTHER, PORT, rec, record, req, useManagersApi, UUID } from "./managers.api.fixture.ts";
import { useTempHome } from "./test.home.ts";

// "Answer at once", the wiring (docs/plans/answer-at-once-build-t2801.md, W2b): which requests reach it, and what it asks of the host.

const home = useTempHome();
useManagersApi();

const undo: (() => void)[] = [];
afterEach(() => void undo.splice(0).forEach((fn) => fn()));
const SECOND = "7d2e0a62-3333-4444-8555-666677778888";
const messages = `/api/managers/${ID}/messages`;
/** What is told after the answer has been told. */
const told = () => new Promise((r) => setTimeout(r, 5));

/** Watches the dashboard's own controller; nothing behind it runs. */
function watch() {
  const sent = spyOn(atOnce, "sent").mockImplementation(() => {});
  const takenBack = spyOn(atOnce, "takenBack").mockImplementation(() => {});
  undo.push(() => sent.mockRestore(), () => takenBack.mockRestore());
  return { sent, takenBack };
}
function handler(name: keyof typeof HANDLERS, fn: unknown) {
  const was = HANDLERS[name];
  (HANDLERS as Record<string, unknown>)[name] = fn;
  undo.push(() => void (was ? ((HANDLERS as Record<string, unknown>)[name] = was) : delete HANDLERS[name]));
}
const quietLog = () => {
  const err = spyOn(console, "error").mockImplementation(() => {});
  undo.push(() => err.mockRestore());
  return err;
};

describe("what he sends reaches it", () => {
  test("his message, once, with its words, uuid and time; the answer is the host's as before and does not wait", async () => {
    handler("tasks.capture", rec("tasks.capture", {}));
    const { sent } = watch();
    const from = Date.now();
    const answer = call(req("POST", messages, { text: "cek login", uuid: UUID })).then((r) => (expect(sent).not.toHaveBeenCalled(), r));
    expect(await answer).toEqual({ status: 202, body: { accepted: true } });
    await told();
    expect(sent.mock.calls).toEqual([[{ managerId: ID, uuid: UUID, text: "cek login", at: expect.any(Number) }]]);
    const { at } = sent.mock.calls[0]![0];
    expect(at >= from && at <= Date.now()).toBe(true);
  });

  test("a message with a picture: its words only; with no words at all the route refuses it as before, and nothing is told", async () => {
    handler("tasks.capture", rec("tasks.capture", {}));
    const { sent } = watch();
    const attachments = [stageImage(new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0]))];
    expect((await call(req("POST", messages, { text: "", uuid: UUID, attachments }))).status).toBe(400);
    await told();
    expect(sent).not.toHaveBeenCalled();
    expect((await call(req("POST", messages, { text: "lihat ini", uuid: UUID, attachments }))).status).toBe(202);
    await told();
    expect(sent.mock.calls.map(([m]) => Object.keys(m).sort())).toEqual([["at", "managerId", "text", "uuid"]]);
    expect(sent.mock.calls[0]![0].text).toBe("lihat ini");
  });

  test("not an agent's, not an answer on a question card, not a refused or broken send, not the app's own words", async () => {
    handler("tasks.capture", rec("tasks.capture", {}));
    quietLog();
    const { sent } = watch();
    const agent = req("POST", messages, { text: "halo", uuid: UUID });
    markActor(agent, "manager:x", { agent: true, id: "x", by: "manager:x" });
    expect((await call(agent)).status).toBe(202);
    expect((await call(req("POST", messages, { text: "ya", uuid: UUID, question: true }))).status).toBe(202);
    expect((await call(req("POST", messages, { text: "halo", uuid: "no" }))).status).toBe(400);
    await routeIdAction(messages, { text: "a report", uuid: UUID }, "loopback", true); // as feedback.api.run.ts
    handler("send", () => { throw new CliError("busy", 1, "conflict"); });
    expect((await call(req("POST", messages, { text: "halo", uuid: UUID }))).status).toBe(409);
    await told();
    expect(sent).not.toHaveBeenCalled();
  });

  test("when it throws, the request still answers 202 and the log has none of his words", async () => {
    handler("tasks.capture", rec("tasks.capture", {}));
    const err = quietLog();
    watch().sent.mockImplementation((m) => { throw new TypeError(`bad: ${m.text}`); });
    expect((await call(req("POST", messages, { text: "rahasia saya", uuid: UUID }))).status).toBe(202);
    await told();
    const lines = err.mock.calls.map(([l]) => String(l));
    expect(lines).toEqual([expect.stringContaining("TypeError")]);
    expect(lines.join()).not.toContain("rahasia");
  });

  test("a message he took back is told; one the host would not give back is not", async () => {
    const { takenBack } = watch();
    for (const back of [false, true]) {
      handler("takeBack", rec("takeBack", { takenBack: back }));
      expect(await call(req("POST", `/api/managers/${ID}/take-back`, { uuid: UUID }))).toEqual({ status: 200, body: { takenBack: back } });
      await told();
      expect(takenBack.mock.calls).toEqual(back ? [[ID, UUID]] : []);
    }
  });

  test("GET at-once: his sentences; an unknown chat answers as its other reads do", async () => {
    const item: AtOnceItem = { id: "a", after: UUID, text: "Saya cek dulu.", at: "2027-01-02T10:00:00.000Z", kind: "neutral" };
    const items = spyOn(atOnce, "items").mockReturnValue([item]);
    undo.push(() => items.mockRestore());
    expect(await call(req("GET", `/api/managers/${ID}/at-once`))).toEqual({ status: 200, body: { items: [item] } });
    expect(await call(req("GET", `/api/managers/${OTHER}/at-once`))).toEqual(await call(req("GET", `/api/managers/${OTHER}`)));
  });

  test("GET at-once from another device that is not paired is refused as the chat's other reads are", async () => {
    const ask = (sub: string) => call(new Request(`http://${LAN}:${PORT}/api/managers/${ID}${sub}`, { headers: { host: `${LAN}:${PORT}` } }), LAN_SESSION, "192.168.1.30");
    const [chat, mine] = [await ask(""), await ask("/at-once")];
    expect(mine.status).toBe(401);
    expect(mine).toEqual(chat);
  });
});

describe("makeAtOnce", () => {
  function rig() {
    const timers: (() => void)[] = [];
    let open = 0;
    const deps: WireDeps = {
      now: () => 1_000_000, after: (_ms, fn) => (timers.push(fn), () => {}), enabled: () => true, lang: () => "id",
      subscribe: () => (open++, () => void open--), state: async () => null, board: () => null, settled: async () => false, name: async () => null,
      store: createAtOnceStore({ file: join(home.app, "at-once.json"), log: () => {} }), say: async () => true, alert: () => {}, log: () => {},
    };
    /** The time of the neutral sentence comes, after the quick path said it did not take his words. */
    const neutral = async () => (await told(), timers.splice(0).forEach((fn) => fn()), await told());
    return { it: makeAtOnce(deps), neutral, open: () => open };
  }

  test("a sentence is kept and told with the whole list; released, nobody is told; taken back, it is gone", async () => {
    const { it, neutral } = rig();
    const heard: [string, number][] = [];
    const off = it.on((id, items) => void heard.push([id, items.length]));
    it.sent({ managerId: ID, uuid: UUID, text: "cek login", at: 1_000_000 });
    await neutral();
    it.sent({ managerId: ID, uuid: SECOND, text: "cek logout", at: 1_000_000 });
    await neutral();
    expect(heard).toEqual([[ID, 1], [ID, 2]]);
    expect(it.items(ID).map((i) => i.after)).toEqual([UUID, SECOND]);
    off();
    it.takenBack(ID, UUID);
    expect(heard).toHaveLength(2);
    expect(it.items(ID).map((i) => i.after)).toEqual([SECOND]);
  });

  test("an empty text does not trip it", async () => {
    const { it, neutral } = rig();
    it.sent({ managerId: ID, uuid: UUID, text: "", at: 1_000_000 });
    await neutral();
    expect(it.items(ID).map((i) => i.after)).toEqual([UUID]);
  });

  test("stop lets go of the chats; before any use it does nothing", () => {
    const { it, open } = rig();
    it.stop();
    it.sent({ managerId: ID, uuid: UUID, text: "cek login", at: 1_000_000 });
    expect(open()).toBe(1);
    it.stop();
    expect(open()).toBe(0);
  });
});

describe("what it asks of the host", () => {
  const started = (commandUuid: string): UiEvent => ({ type: "lifecycle", commandUuid, state: "started" });
  const end = { type: "turn_end", subtype: "success", isError: false } as unknown as UiEvent;
  const user = (uuid: string) => ({ type: "user", uuid, text: "x" }) as unknown as UiEvent;
  const stateOf = (status: string, events: UiEvent[], more: object = {}) =>
    hostDeps(() => UUID, (async () => ({ manager: record({ status: status as never }), events, openCalls: [], approvals: [], workers: [], ...more })) as unknown as typeof hostCall).state(ID);

  test.each([
    ["the turn of another message runs", "working", [started(SECOND)], true],
    ["his own message began the turn", "working", [started(UUID), user(UUID)], false],
    ["only the turn before is there, and it is over", "working", [started(SECOND), end], false],
    ["nothing has come yet", "working", [], false],
    ["a long turn lost its start", "working", [user(SECOND)], true],
    ["his own long turn lost its start", "working", [user(UUID)], false],
    ["it waits for him", "waiting", [started(SECOND)], false],
  ] as const)("busy: %s", async (_name, status, events, busy) => {
    expect((await stateOf(status, [...events]))!.busy).toBe(busy);
  });

  test("asks: an open approval or question; helpers: those that run", async () => {
    expect(await stateOf("waiting", [], { workers: [{ status: "running" }, { status: "done" }] })).toEqual({ busy: false, asks: false, helpers: 1 });
    expect((await stateOf("working", [], { approvals: [{}] }))!.asks).toBe(true);
    expect((await stateOf("needs_you", []))!.asks).toBe(true);
  });

  test("the replay and the live events come one by one; a chat that ended, an error and a closed connection end it", () => {
    let push!: Parameters<typeof hostSubscribe>[1];
    let opts!: NonNullable<Parameters<typeof hostSubscribe>[2]>;
    const got: UiEvent[] = [];
    let gone = 0;
    const off = () => {};
    const subscribe = ((_id, onEvent, o) => ((push = onEvent), (opts = o!), off)) as typeof hostSubscribe;
    expect(hostDeps(() => undefined, undefined, subscribe).subscribe(ID, (e) => void got.push(e), () => void gone++)).toBe(off);
    expect(opts.quiet).toBe(true); // his phone still hears of the chat
    push({ type: "snapshot", managerId: ID, events: [started(UUID), user(UUID)] });
    push({ type: "ev", managerId: ID, ev: end });
    push({ type: "status", managerId: ID, status: "working", manager: record() } as never);
    expect(got).toEqual([started(UUID), user(UUID), end]);
    expect(gone).toBe(0);
    push({ type: "status", managerId: ID, status: "exited", manager: record() } as never);
    opts.onError!(new Error("x"));
    opts.onClose!();
    expect(gone).toBe(3);
  });

  test("say: the host's quick voice, only into silence", async () => {
    const asked: unknown[] = [];
    const say = (spoken: boolean) => hostDeps(() => undefined, (async (r: unknown) => (asked.push(r), { spoken })) as unknown as typeof hostCall).say(ID, "Saya cek dulu.", 5);
    expect([await say(true), await say(false)]).toEqual([true, false]);
    expect(asked[0]).toEqual({ verb: "voice.quick", args: { managerId: ID, text: "Saya cek dulu.", ownerAt: 5, ifSilent: true } });
    expect(calls).toEqual([]);
  });

  test("say without a send time: the request has no such field", async () => {
    const asked: { args: object }[] = [];
    const host = (async (r: { args: object }) => (asked.push(r), { spoken: true })) as unknown as typeof hostCall;
    await hostDeps(() => undefined, host).say(ID, "Masih saya kerjakan.");
    expect(Object.keys(asked[0]!.args)).toEqual(["managerId", "text", "ifSilent"]);
  });
});

test("it speaks only when switched on and his language is Indonesian or English; unset is English", () => {
  mkdirSync(home.app, { recursive: true });
  const speaks = (settings: object) => {
    writeFileSync(join(home.app, "config.json"), JSON.stringify(settings));
    return atOnceSpeaks();
  };
  expect([speaks({}), speaks({ ownerLanguage: "Indonesian" }), speaks({ ownerLanguage: "fr" }), speaks({ ownerLanguage: "id", answerAtOnce: false })])
    .toEqual([true, true, false, false]);
});
