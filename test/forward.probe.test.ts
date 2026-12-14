import { afterEach, expect, test } from "bun:test";
import { createServer, type Server, type Socket } from "node:net";
import { probeForward } from "../src/nodes/forward.probe.ts";

// Real sockets on 127.0.0.1 and an ephemeral port: the probe's three outcomes (the plan's pinned table) with a short hold.
const HOLD = 60; // test-only: stands for the 800 ms hold
let servers: Server[] = [];
afterEach(() => { for (const s of servers) s.close(); servers = []; });

function serve(onConn: (s: Socket) => void): Promise<number> {
  return new Promise((resolve) => {
    const srv = createServer(onConn).listen(0, "127.0.0.1", () => resolve((srv.address() as { port: number }).port));
    servers.push(srv);
  });
}

test("a server that waits for the client keeps the socket open: listening", async () => {
  const port = await serve(() => {});
  const r = await probeForward(port, { holdMs: HOLD });
  expect(r).toMatchObject({ ok: true, listening: true });
});

test("data from the far end means listening", async () => {
  const port = await serve((s) => s.end("SSH-2.0-banner\r\n"));
  expect(await probeForward(port, { holdMs: 5_000 })).toMatchObject({ ok: true, listening: true });
});

test("closed at once with no data: not listening, and the tunnel itself is fine", async () => {
  const port = await serve((s) => s.destroy());
  const r = await probeForward(port, { holdMs: 5_000 });
  expect(r).toMatchObject({ ok: true, listening: false });
});

test("a refused local connection is a down tunnel, not a verdict on the far end", async () => {
  const port = await serve(() => {});
  servers.pop()!.close();
  await Bun.sleep(20);
  const r = await probeForward(port, { holdMs: HOLD });
  expect(r.ok).toBe(false);
  expect(r.ok === false && r.error).toContain("tunnel down");
});

test("the probe sends nothing to the user's app", async () => {
  const got: unknown[] = [];
  const port = await serve((s) => s.on("data", (d: Buffer) => got.push(d)));
  await probeForward(port, { holdMs: HOLD });
  await Bun.sleep(20);
  expect(got).toEqual([]);
});
