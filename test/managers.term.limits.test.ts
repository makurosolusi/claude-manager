import { afterEach, describe, expect, test } from "bun:test";
import type { ServerWebSocket } from "bun";
import { CliError } from "../src/cli.error.ts";
import { saveConfig } from "../src/config/config.store.ts";
import type { HostEvent } from "../src/host/host.types.ts";
import { MAX_COLS, MAX_INPUT_QUEUE, MAX_ROWS, MAX_TIN_BYTES } from "../src/server/managers.term.ts";
import { createManagersHub, type WsData } from "../src/server/managers.ws.ts";
import { b64, cleanups, client, fakeHost, ID, phone, start, TOKEN, until } from "./managers.term.fixture.ts";
import { useTempHome } from "./test.home.ts";

useTempHome();
afterEach(() => {
  for (const fn of cleanups.splice(0).reverse()) fn();
});

describe("terminal frames on /api/managers/ws", () => {
  test("pty.keyboard from the chat and the terminal stream reaches a socket once per change", async () => {
    const host = fakeHost();
    cleanups.push(host.stop);
    const port = start();
    const c = await client(port);
    c.send({ type: "sub", id: ID });
    c.send({ type: "tsub", id: ID });
    await c.wait("snapshot");
    await c.wait("pty.snapshot");
    const chatOnly = await client(port);
    chatOnly.send({ type: "sub", id: ID });
    await chatOnly.wait("snapshot");
    await until(() => host.st.chat.length === 1 && host.st.term.length === 1);
    c.send({ type: "tkey", id: ID, take: true });
    await c.wait("pty.keyboard");
    host.keyboard({ type: "pty.keyboard", managerId: ID, holder: c.you }); // a repeat on both streams
    host.keyboard({ type: "pty.keyboard", managerId: ID, holder: null });
    await c.wait("pty.keyboard", 2);
    await chatOnly.wait("pty.keyboard", 2);
    await Bun.sleep(80);
    const want = [
      { type: "pty.keyboard", managerId: ID, holder: c.you },
      { type: "pty.keyboard", managerId: ID, holder: null },
    ];
    expect(c.frames.filter((f) => f.type === "pty.keyboard")).toEqual(want);
    expect(chatOnly.frames.filter((f) => f.type === "pty.keyboard")).toEqual(want);
  });

  test("two loopback tabs: B takes, A sees it lost the keyboard and its input is refused; B closing releases as B", async () => {
    let holder: unknown = null;
    const host = fakeHost({
      "term.input": (args) => {
        if (args.by !== holder) throw new CliError(`keyboard held by ${holder}`, 1, "conflict");
        return { accepted: true };
      },
    });
    cleanups.push(host.stop);
    const port = start();
    const a = await client(port);
    const b = await client(port);
    for (const c of [a, b]) c.send({ type: "tsub", id: ID });
    await a.wait("pty.snapshot");
    await b.wait("pty.snapshot");
    a.send({ type: "tkey", id: ID, take: true });
    await b.wait("pty.keyboard");
    b.send({ type: "tkey", id: ID, take: true });
    const seen = await a.wait("pty.keyboard", 2);
    holder = b.you;
    expect(seen.map((f) => f.holder)).toEqual([a.you, b.you]); // A's holder !== A's you: lost
    a.send({ type: "tin", id: ID, data: b64("x") });
    expect((await a.wait("terror"))[0]).toMatchObject({ id: ID, status: 409, error: `keyboard held by ${b.you}` });
    const releases = () => host.st.calls.filter((c) => c.verb === "term.keyboard" && c.args.take === false);
    b.ws.close(); // per socket: released although A, another loopback viewer, is still subscribed
    await until(() => releases().length === 1);
    expect(releases()[0]).toEqual({ verb: "term.keyboard", args: { managerId: ID, take: false, by: b.you } });
    a.ws.close(); // A never held it: nothing more
    await Bun.sleep(150);
    expect(releases()).toHaveLength(1);
  });

  test("a phone socket holding the keyboard closing releases it as its own <deviceId>#<tag>", async () => {
    const host = fakeHost();
    cleanups.push(host.stop);
    const port = start({ lan: true });
    await saveConfig({ terminalInput: "paired" } as never);
    const dev = await phone(port);
    const c = await client(port, { cookie: dev.cookie });
    c.send({ type: "tsub", id: ID });
    await c.wait("pty.snapshot");
    c.send({ type: "tkey", id: ID, take: true });
    await c.wait("pty.keyboard");
    c.ws.close();
    await until(() => host.st.calls.some((x) => x.verb === "term.keyboard" && x.args.take === false && x.args.by === c.you));
  });

  test("bounds: tin over 64 KiB decoded and out-of-range resizes are 400; the limits themselves pass", async () => {
    const host = fakeHost();
    cleanups.push(host.stop);
    const port = start();
    const c = await client(port);
    c.send({ type: "tin", id: ID, data: Buffer.alloc(MAX_TIN_BYTES + 1).toString("base64") });
    c.send({ type: "tresize", id: ID, cols: MAX_COLS + 1, rows: 24 });
    c.send({ type: "tresize", id: ID, cols: 80, rows: MAX_ROWS + 1 });
    const errs = await c.wait("terror", 3);
    expect(errs.map((f) => f.status)).toEqual([400, 400, 400]);
    expect(host.st.calls).toEqual([]);
    c.send({ type: "tin", id: ID, data: Buffer.alloc(MAX_TIN_BYTES).toString("base64") });
    c.send({ type: "tresize", id: ID, cols: MAX_COLS, rows: MAX_ROWS });
    await until(() => host.st.calls.length === 2);
    expect(c.frames.filter((f) => f.type === "terror")).toHaveLength(3);
  });

  test("input queue depth: frames past the cap are dropped with 429 and the rest still run in order", async () => {
    let release!: () => void;
    const gate = new Promise<void>((r) => (release = r));
    const seen: unknown[] = [];
    const port = start({ hub: { call: async (req) => (seen.push(req), await gate, { accepted: true }) } });
    const c = await client(port);
    const extra = 6;
    for (let i = 0; i < MAX_INPUT_QUEUE + extra; i++) c.send({ type: "tin", id: ID, data: b64(String(i)) });
    const dropped = await c.wait("terror", extra);
    expect(dropped.map((f) => f.status)).toEqual(Array(extra).fill(429));
    release();
    await until(() => seen.length === MAX_INPUT_QUEUE);
    c.send({ type: "tin", id: ID, data: b64("again") }); // the queue drained, so input works again
    await until(() => seen.length === MAX_INPUT_QUEUE + 1);
  });

  test("pty frames count toward the 1 MiB send buffer: over it closes with 4408", () => {
    let push!: (ev: HostEvent) => void;
    const stream = ((_req: unknown, o: { onEvent(ev: HostEvent): void }) => ((push = o.onEvent), () => {})) as never;
    const hub = createManagersHub({ readOnly: false, token: TOKEN }, 5757, { stream });
    cleanups.push(() => hub.stop());
    let buffered = 0;
    const closes: number[] = [];
    const fake = {
      data: { deviceId: null, by: "loopback", keyboard: "loopback#test", hello: false, subs: new Set(), tsubs: new Set(), holders: new Map(), helloTimer: null },
      readyState: 1,
      send: (s: string) => ((buffered += s.length), 0),
      getBufferedAmount: () => buffered,
      close: (code: number) => (closes.push(code), (fake.readyState = 3)),
    };
    const ws = fake as unknown as ServerWebSocket<WsData>;
    hub.websocket.open!(ws);
    hub.websocket.message!(ws, JSON.stringify({ type: "hello", token: TOKEN }));
    hub.websocket.message!(ws, JSON.stringify({ type: "tsub", id: ID }));
    push({ type: "pty.snapshot", managerId: ID, data: "", cols: 80, rows: 24, keyboard: null });
    expect(closes).toEqual([]);
    push({ type: "pty", managerId: ID, data: "A".repeat(1024 * 1024) });
    expect(closes).toEqual([4408]);
    hub.websocket.close!(ws, 4408, "");
  });
});
