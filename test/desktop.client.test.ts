import { afterEach, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { createServer, type Server, type Socket } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { type ClientDeps, connectHelper, FRAME_MAX, type Helper, type HelperEvent, realPeerPid } from "../src/desktop/desktop.client.ts";
import { posixOnly } from "./test.platform.ts";
import { DESKTOP_NAME } from "../src/desktop/desktop.name.ts";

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

const OUR_LEAF = "ab".repeat(20);
const HELPER_PID = 4242;
const ran = (code: number, out = "", err = "") => ({ code, out, err });
const RULE = `-R=identifier "com.makuro.claude-manager.desktop" and certificate leaf = H"${OUR_LEAF}"`;

/** codesign: this program is signed with OUR_LEAF, and `ours` are the pids of the real helper. */
function codesign(ours: number[] = [HELPER_PID], own = `designated => identifier "com.makuro.claude-manager" and certificate leaf = H"${OUR_LEAF}"\n`) {
  const cmds: string[][] = [];
  const run: ClientDeps["run"] = async (cmd) => {
    cmds.push(cmd);
    if (cmd[1] === "-d") return ran(0, own, "Executable=/x/claude-manager\n");
    return ours.some((pid) => cmd.join(" ") === ["/usr/bin/codesign", "-v", RULE, pid].join(" ")) ? ran(0) : ran(3, "", `${cmd.at(-1)}: code failed to satisfy specified code requirement(s)`);
  };
  return { run, cmds };
}

/** A fake helper on a real socket, already proven; `onRequest` gets each parsed request after `hello`. */
async function start(onRequest: (req: any, socket: Socket) => void, timeouts?: ClientDeps["timeouts"]) {
  const got = await startUnproven((req, socket) => (req.m === "hello" ? void socket.write(frame({ id: req.id, ok: true })) : onRequest(req, socket)), { timeouts });
  await got.helper.call("hello");
  return got;
}

/** The same before its `hello`. */
async function startUnproven(onRequest: (req: any, socket: Socket) => void, deps: ClientDeps = {}) {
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
  helper = await connectHelper((e) => events.push(e), { path, peerPid: () => HELPER_PID, run: codesign().run, ...deps });
  return { helper, events, path };
}

posix.test("a reply split over three chunks, then two replies in one chunk", async () => {
  const held: any[] = [];
  const { helper } = await startUnproven((req, socket) => {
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
  expect(got).toEqual({ id: "2", m: "card" });
});

posix.test("no reply in time fails that call only, and a late reply is ignored", async () => {
  let late: (() => void) | undefined;
  const { helper } = await start((req, socket) => {
    if (req.m === "probe") late = () => socket.write(frame({ id: req.id, ok: true }));
    else socket.write(frame({ id: req.id, ok: true }));
  }, { probe: 30 });
  await expect(helper.call("probe")).rejects.toMatchObject({ code: "helper", message: `the ${DESKTOP_NAME} helper did not answer probe within 30 ms` });
  late!();
  expect(await helper.call("grants")).toEqual({});
});

posix.test("a find without an answer fails at its limit and sends cancel once; an act that began says so", async () => {
  const seen: string[] = [];
  const { helper } = await start((req) => void seen.push(req.m), { cancel: 20 });
  const found = await helper.call("find", {}, 30).catch((e) => e);
  expect(found).toMatchObject({ code: "helper", message: `the ${DESKTOP_NAME} helper did not answer find within 30 ms` });
  expect([found.began, found.answered]).toEqual([undefined, undefined]);
  await Bun.sleep(60); // cancel reaches its own limit too, and sends none
  expect(seen).toEqual(["find", "cancel"]);
  await expect(helper.call("act", {}, 30)).rejects.toMatchObject({ code: "helper", began: true });
  await Bun.sleep(60);
  expect(seen).toEqual(["find", "cancel", "act", "cancel"]);
});

posix.test("a picture without an answer fails at its limit and sends no cancel, which would end the agent's action", async () => {
  const seen: string[] = [];
  const { helper } = await start((req) => void seen.push(req.m), { cancel: 20 });
  await expect(helper.call("frame", {}, 30)).rejects.toMatchObject({ code: "helper" });
  await Bun.sleep(30);
  expect(seen).toEqual(["frame"]);
});

posix.test("a reading of the badges without an answer sends no cancel, which would end the agent's work; see does", async () => {
  const seen: string[] = [];
  const { helper } = await start((req) => void seen.push(req.m), { cancel: 20 });
  await expect(helper.call("badges", {}, 30)).rejects.toMatchObject({ code: "helper" });
  await Bun.sleep(30);
  expect(seen).toEqual(["badges"]);
  await expect(helper.call("see", {}, 30)).rejects.toMatchObject({ code: "helper" });
  await Bun.sleep(30);
  expect(seen).toEqual(["badges", "see", "cancel"]);
});

posix.test("a refusal carries near (at most 8), began and partly; wrong shapes are dropped", async () => {
  const good = { kind: "button", name: "Save" };
  const replies = [
    { near: [{ ...good, extra: 1 }, null, "x", { kind: 1, name: "a" }, ...Array(9).fill(good)], began: true, partly: true },
    { near: "Save", began: "yes", partly: 1 },
  ];
  const { helper } = await start((req, socket) => void socket.write(frame({ id: req.id, ok: false, code: "ambiguous", message: "two", ...replies.shift() })));
  const first = await helper.call("find").catch((e) => e);
  expect(first).toMatchObject({ code: "ambiguous", near: Array(8).fill(good), began: true, partly: true, answered: true });
  const second = await helper.call("find").catch((e) => e);
  expect([second.near, second.began, second.partly, second.answered]).toEqual([undefined, undefined, undefined, true]);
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

// ---- who is at the other end ----

const greets = (more: unknown[] = []) => (req: any, socket: Socket) =>
  void socket.write(Buffer.concat([frame({ ev: "card", ask: "q0", yes: true }), frame({ id: req.id, ok: true, version: "v1" }), ...more.map(frame)]));

const strangers: [string, () => ClientDeps, string][] = [
  ["a program with another signature", () => ({ run: codesign([]).run }), "is not our helper"],
  ["a socket that does not tell its process", () => ({ peerPid: () => null }), "the process at the other end is unknown"],
  ["a connection without its file descriptor", () => ({ peerPid: () => realPeerPid({ _handle: {} } as unknown as Socket) }), "is unknown"],
  ["our own program without a certificate", () => ({ run: codesign([HELPER_PID], 'designated => cdhash H"0123"\n').run }), "this program is not signed"],
  ["a codesign that cannot start", () => ({ run: async () => { throw new Error("cannot run codesign"); } }), "cannot run codesign"],
  ["a check that never ended", () => { const c = codesign(); return { run: async (cmd) => ({ ...(await c.run!(cmd)), ...(cmd[1] === "-v" ? { killed: true } : {}) }) }; }, "took too long"],
  ["a process that changed during the check", () => { let n = 0; return { peerPid: () => (n++ ? 666 : HELPER_PID) }; }, "changed during the check"],
];
for (const [name, deps, why] of strangers) {
  posix.test(`${name}: hello fails, the connection is closed, and of its events only Esc counts`, async () => {
    let gone = () => {};
    const closed = new Promise<void>((done) => (gone = done));
    const { helper, events } = await startUnproven((req, socket) => {
      socket.on("close", gone);
      greets([{ ev: "stop" }])(req, socket);
    }, deps());
    await expect(helper.call("hello")).rejects.toMatchObject({ code: "helper", message: expect.stringContaining(why) });
    await closed;
    await expect(helper.call("see")).rejects.toMatchObject({ code: "helper" });
    expect(events).toEqual([{ ev: "stop" }]); // not the card's Yes
  });
}

for (const stopped of [true, false]) {
  posix.test(`hello says stopped: ${stopped}, then the proof fails: ${stopped ? "Esc still counts" : "nothing is told"}`, async () => {
    const { helper, events } = await startUnproven((req, socket) => void socket.write(frame({ id: req.id, ok: true, version: "v1", stopped })), { run: codesign([]).run });
    await expect(helper.call("hello")).rejects.toMatchObject({ code: "helper" });
    await expect(helper.call("resume")).rejects.toMatchObject({ code: "helper" });
    expect(events).toEqual(stopped ? [{ ev: "stop" }] : []);
  });
}

posix.test("before the proof only hello goes out, and hello waits for the proof", async () => {
  let pass = () => {};
  const checking = new Promise<void>((done) => (pass = done));
  const { run } = codesign();
  const seen: string[] = [];
  const { helper, events } = await startUnproven((req, socket) => (seen.push(req.m), greets([{ ev: "owner" }])(req, socket)), {
    run: async (cmd) => (cmd[1] === "-v" && (await checking), run!(cmd)),
  });
  await expect(helper.call("act")).rejects.toMatchObject({ code: "helper", message: expect.stringContaining("not proven") });
  let done = false;
  const hello = helper.call("hello").then((r) => ((done = true), r));
  await Bun.sleep(30);
  await expect(helper.call("see")).rejects.toMatchObject({ code: "helper" });
  expect(done).toBe(false);
  pass();
  expect(await hello).toEqual({ version: "v1" });
  expect(seen).toEqual(["hello"]);
  expect(events).toEqual([]);
});

posix.test("Esc during the proof is not lost: hello says stopped", async () => {
  const { helper, events } = await startUnproven(greets([{ ev: "stop" }]));
  expect(await helper.call("hello")).toEqual({ version: "v1", stopped: true });
  expect(events).toEqual([]);
});

posix.test("another process answers later: closed as gone, and the Yes it sent does not count", async () => {
  let pid = HELPER_PID;
  const { helper, events } = await startUnproven((req, socket) => {
    if (req.m === "hello") return void socket.write(frame({ id: req.id, ok: true }));
    pid = 666;
    socket.write(Buffer.concat([frame({ ev: "card", ask: "q1", yes: true }), frame({ id: req.id, ok: true })]));
  }, { peerPid: () => pid });
  await helper.call("hello");
  await expect(helper.call("card", { ask: "q1" })).rejects.toMatchObject({ code: "helper", message: expect.stringContaining("another program") });
  expect(events).toEqual([{ ev: "gone" }]);
});

for (const [name, now, before] of [
  ["the helper exited", null, []],
  ["another process answers", 666, []],
  ["the helper exited, a Yes came before it", null, [{ ev: "card", ask: "q1", yes: true }]],
] as const) {
  posix.test(`a last Stop counts although ${name}; the reply beside it does not`, async () => {
    let pid: number | null = HELPER_PID;
    const { helper, events } = await startUnproven((req, socket) => {
      if (req.m === "hello") return void socket.write(frame({ id: req.id, ok: true }));
      pid = now;
      socket.write(Buffer.concat([...before, { ev: "stop" }, { id: req.id, ok: true }, { ev: "stop" }].map(frame)));
    }, { peerPid: () => pid });
    await helper.call("hello");
    await expect(helper.call("act")).rejects.toMatchObject({ code: "helper", message: expect.stringContaining("another program") });
    expect(events).toEqual([{ ev: "stop" }, { ev: "gone" }]);
  });
}

posix.test("before the proof ends a Stop from another process is dropped with its connection", async () => {
  let pid = HELPER_PID;
  let other: Socket | undefined;
  const { run } = codesign();
  const { helper, events } = await startUnproven((req, socket) => {
    other = socket;
    socket.write(frame({ id: req.id, ok: true }));
  }, {
    peerPid: () => pid,
    run: async (cmd) => {
      if (cmd[1] === "-v") {
        pid = 666;
        const closed = new Promise((done) => other!.on("close", done));
        other!.write(frame({ ev: "stop" }));
        await closed;
      }
      return run!(cmd);
    },
  });
  await expect(helper.call("hello")).rejects.toMatchObject({ code: "helper" });
  expect(events).toEqual([{ ev: "gone" }]);
});

posix.test("our own certificate is read once,the helper is checked on every connection", async () => {
  const { run, cmds } = codesign();
  const deps: ClientDeps = { run, peerPid: () => HELPER_PID };
  const { helper, path } = await startUnproven(greets(), deps);
  const second = await connectHelper(() => {}, { ...deps, path });
  await Promise.all([helper.call("hello"), second.call("hello")]);
  second.close();
  expect(cmds.filter((c) => c[1] === "-d")).toEqual([["/usr/bin/codesign", "-d", "-r-", String(process.pid)]]);
  expect(cmds.filter((c) => c[1] === "-v")).toHaveLength(2);
});

test.skipIf(process.platform !== "darwin")("macOS names the process at the other end, up to its last message", async () => {
  dir = mkdtempSync(join(tmpdir(), "cm-d-"));
  const path = join(dir, "h.sock");
  // Answers hello, then on the next request sends a Stop and ends at once.
  const other = Bun.spawn([process.execPath, "-e", `
    const frame = (b) => { const s = Buffer.from(JSON.stringify(b)); const h = Buffer.alloc(4); h.writeUInt32BE(s.length); return Buffer.concat([h, s]); };
    require("node:net").createServer((s) => s.on("data", (d) => {
      const req = JSON.parse(d.subarray(4).toString());
      if (req.m === "hello") s.write(frame({ id: req.id, ok: true, pid: process.pid }));
      else s.write(frame({ ev: "stop" }), () => process.exit(0));
    })).listen(process.argv[1], () => console.log("ready"));
  `, path], { stdout: "pipe", stderr: "inherit" });
  try {
    await other.stdout.getReader().read();
    const { run, cmds } = codesign([other.pid]);
    const events: HelperEvent[] = [];
    helper = await connectHelper((e) => events.push(e), { path, run }); // the real peerPid
    expect(await helper.call<{ pid: number }>("hello")).toEqual({ pid: other.pid });
    expect(cmds.at(-1)!.at(-1)).toBe(String(other.pid));
    await expect(helper.call("quit")).rejects.toMatchObject({ code: "helper" });
    expect(events).toEqual([{ ev: "stop" }, { ev: "gone" }]);
  } finally {
    other.kill();
    await other.exited;
  }
});

posix.test("no helper listening rejects instead of hanging", async () => {
  await expect(connectHelper(() => {}, { path: join(tmpdir(), "cm-no-such.sock") })).rejects.toMatchObject({ code: "helper" });
});
