import { afterEach, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { createServer, type Server, type Socket } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { type ClientDeps, connectHelper, FRAME_MAX,type Helper, type HelperEvent } from "../src/desktop/desktop.client.ts";
import { posixOnly } from "./test.platform.ts";

const posix = posixOnly("unix socket");
let server: Server | undefined;
let dir = "";
let helper: Helper | undefined;

afterEach(async () => {
  helper?.close();
  await new Promise((done) => (server ? server.close(done) : done(undefined)));
  if (dir) rmSync(dir, { recursive: true, force: true });
  server = helper = undefined;
  dir = "";
});

const frame = (body: unknown) => {
  const bytes = Buffer.from(typeof body === "string" ? body : JSON.stringify(body));
  const head = Buffer.alloc(4);
  head.writeUInt32BE(bytes.length);
  return Buffer.concat([head, bytes]);
};

/** A fake helper on a real socket; `onRequest` gets each parsed request. */
async function start(onRequest: (req: any, socket: Socket) => void, timeouts?: ClientDeps["timeouts"]) {
  dir = mkdtempSync(join(tmpdir(), "cm-d-"));
  const path = join(dir, "h.sock");
  server = createServer((socket) => {
    let buffer = Buffer.alloc(0);
    socket.on("data", (chunk: Buffer) => {
      buffer = Buffer.concat([buffer, chunk]);
      while (buffer.length >= 4 && buffer.length >= 4 + buffer.readUInt32BE(0)) {
        const length = buffer.readUInt32BE(0);
        const req = JSON.parse(buffer.toString("utf8", 4, 4 + length));
        buffer = buffer.subarray(4 + length);
        onRequest(req, socket);
      }
    });
  });
  await new Promise<void>((done) => server!.listen(path, done));
  const events: HelperEvent[] = [];
  helper = await connectHelper((e) => events.push(e), { path, timeouts });
  return { helper, events };
}

posix.test("a reply split over three chunks, then two replies in one chunk", async () => {
  const held: any[] = [];
  const { helper } = await start((req, socket) => {
    if (req.m === "hello") {
      const bytes = frame({ id: req.id, ok: true, version: "v1" });
      socket.write(bytes.subarray(0, 2));
      setTimeout(() => socket.write(bytes.subarray(2, 9)), 5);
      setTimeout(() => socket.write(bytes.subarray(9)), 10);
      return;
    }
    held.push(req);
    if (held.length === 2) socket.write(Buffer.concat(held.map((r) => frame({ id: r.id, ok: true, m: r.m }))));
  });
  expect(await helper.call("hello")).toEqual({ version: "v1" });
  expect(await Promise.all([helper.call("grants"), helper.call("frame")])).toEqual([{ m: "grants" }, { m: "frame" }]);
});

posix.test("a refusal carries its code, message and typed count; events are passed on", async () => {
  const { helper, events } = await start((req, socket) => {
    socket.write(frame({ ev: "screen", locked: true }));
    socket.write(frame({ id: req.id, ok: false, code: "paused", message: "owner moved", typed: 3 }));
  });
  await expect(helper.call("act")).rejects.toMatchObject({ code: "paused", message: "owner moved", typed: 3 });
  expect(events).toEqual([{ ev: "screen", locked: true }]);
});

posix.test("card and card-close go out at once, and each gets its own reply in any order", async () => {
  const held: any[] = [];
  const { helper } = await start((req, socket) => {
    held.push(req);
    if (held.length === 2) for (const r of [...held].reverse()) socket.write(frame({ id: r.id, ok: true, m: r.m }));
  });
  const replies = await Promise.all([helper.call("card", { ask: "q1", kind: "ask" }), helper.call("card-close", { ask: "q1" })]);
  expect(replies).toEqual([{ m: "card" }, { m: "card-close" }]);
  expect(held.map((r) => r.ask)).toEqual(["q1", "q1"]);
  expect(held[0].id).not.toBe(held[1].id);
});

posix.test("a card answer reaches onEvent unchanged", async () => {
  const { helper, events } = await start((req, socket) => {
    socket.write(frame({ ev: "card", ask: "q1", yes: true }));
    socket.write(frame({ id: req.id, ok: true }));
  });
  await helper.call("card", { ask: "q1" });
  expect(events).toEqual([{ ev: "card", ask: "q1", yes: true }]);
});

posix.test("a caller's own id or m never replaces the request's", async () => {
  let got: any;
  const { helper } = await start((req, socket) => {
    got = req;
    socket.write(frame({ id: req.id, ok: true }));
  });
  await helper.call("card", { id: "mine", m: "quit" });
  expect(got).toEqual({ id: "1", m: "card" });
});

posix.test("no reply in time fails that call only, and a late reply is ignored", async () => {
  let late: (() => void) | undefined;
  const { helper } = await start((req, socket) => {
    if (req.m === "probe") late = () => socket.write(frame({ id: req.id, ok: true }));
    else socket.write(frame({ id: req.id, ok: true }));
  }, { probe: 30 });
  await expect(helper.call("probe")).rejects.toMatchObject({ code: "helper", message: "the Desktop helper did not answer probe within 30 ms" });
  late!();
  expect(await helper.call("grants")).toEqual({});
});

const oversized = Buffer.alloc(4);
oversized.writeUInt32BE(FRAME_MAX + 1);
const breaks: [string, (socket: Socket) => void, string][] = [
  ["a frame over 8 MB", (s) => s.write(oversized), "over the"],
  ["broken JSON", (s) => s.write(frame("{nope")), "broken JSON"],
  ["a dropped connection", (s) => s.end(), "closed the connection"],
];
for (const [name, act, why] of breaks) {
  posix.test(`${name} fails every open call and reports gone once`, async () => {
    let asked = 0;
    const { helper, events } = await start((_req, socket) => void (++asked === 2 && act(socket)));
    const results = await Promise.allSettled([helper.call("see"), helper.call("frame")]);
    for (const r of results) expect((r as PromiseRejectedResult).reason).toMatchObject({ code: "helper", message: expect.stringContaining(why) });
    expect(events).toEqual([{ ev: "gone" }]);
    await expect(helper.call("hello")).rejects.toMatchObject({ code: "helper" });
  });
}

posix.test("close rejects open calls without a gone event; a request over the limit is refused", async () => {
  const { helper, events } = await start(() => {});
  await expect(helper.call("act", { text: "x".repeat(FRAME_MAX) })).rejects.toMatchObject({ code: "bad-input" });
  const open = helper.call("see");
  helper.close();
  await expect(open).rejects.toMatchObject({ code: "helper" });
  expect(events).toEqual([]);
});

posix.test("no helper listening rejects instead of hanging", async () => {
  await expect(connectHelper(() => {}, { path: join(tmpdir(), "cm-no-such.sock") })).rejects.toMatchObject({ code: "helper" });
});
