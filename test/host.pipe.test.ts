import { afterAll, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { connect } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { IDENTITY_FAILED } from "../src/host/host.key.ts";
import { connectPipe, listenPipe, type HostSock } from "../src/host/host.pipe.ts";
import { lineReader, socketWriter } from "../src/host/host.socket.io.ts";
import { sockIn } from "./test.platform.ts";

// The Windows host transport (node:net) and its key challenge. On Unix node:net listens on a unix socket path with the
// same API, so framing, backpressure, close and the handshake run everywhere; Windows CI runs them on a real named pipe.
const root = mkdtempSync(join(tmpdir(), "hp-"));
afterAll(() => rmSync(root, { recursive: true, force: true }));
const KEY = Buffer.alloc(32, 7); // test-only
const OTHER = Buffer.alloc(32, 9); // test-only: an impostor's key
const until = async (ok: () => boolean) => {
  for (let i = 0; i < 300 && !ok(); i++) await Bun.sleep(10);
};

/** An echo server: each line comes back once, padded so the reply needs drains. */
async function echoServer(path: string, key = KEY, rejected: string[] = []) {
  type C = { writer: ReturnType<typeof socketWriter> };
  const server = listenPipe<C>(path, {
    open(s) {
      s.data = { writer: socketWriter(s) };
    },
    data(s, chunk) {
      lineReader((line) => s.data.writer.send({ echo: line, pad: "x".repeat(4 * 1024 * 1024) }))(chunk);
    },
    drain(s) {
      s.data.writer.flush();
    },
  }, { key, onReject: (why) => void rejected.push(why) });
  await server.ready;
  return server;
}

test("after the challenge: NDJSON both ways, a large reply drains, and stop closes the client", async () => {
  const path = sockIn(root, "p.sock");
  const server = await echoServer(path);
  const got: { echo: string; pad: string }[] = [];
  let closed = false;
  const read = lineReader((l) => got.push(JSON.parse(l)), 16 * 1024 * 1024);
  const client: HostSock<undefined> = await connectPipe(path, { data: (_s, d) => void read(d), close: () => void (closed = true) }, KEY);
  expect(client.write(Buffer.from('"hi"\n'))).toBe(5);
  await until(() => got.length > 0);
  expect(got.map((g) => [g.echo, g.pad.length])).toEqual([['"hi"', 4 * 1024 * 1024]]);
  await server.stop();
  await until(() => closed);
  expect(closed).toBe(true);
});

test("an impostor that doesn't know the key is refused by the client, which sends it nothing", async () => {
  const path = sockIn(root, "impostor.sock");
  const seen: string[] = [];
  const server = listenPipe(path, { data: (_s, d) => void seen.push(Buffer.from(d).toString()) }, { key: OTHER });
  await server.ready;
  try {
    await expect(connectPipe(path, {}, KEY)).rejects.toThrow(IDENTITY_FAILED);
    expect(seen).toEqual([]); // the impostor never got past its own challenge either, so no request reached it
  } finally {
    await server.stop();
  }
});

test("a client without the key is dropped before any request reaches a handler", async () => {
  const path = sockIn(root, "guard.sock");
  const rejected: string[] = [];
  let handled = 0;
  const server = listenPipe(path, { open: () => void handled++, data: () => void handled++ }, { key: KEY, onReject: (why) => void rejected.push(why) });
  await server.ready;
  try {
    // A raw client that skips the challenge and sends a request at once.
    const raw = connect(path);
    let closed = false;
    raw.on("close", () => void (closed = true)).on("error", () => {});
    raw.write('{"id":"1","verb":"ping","args":{}}\n');
    await until(() => closed);
    expect(closed).toBe(true);
    // A client with another key can't verify the host's answer, so it hangs up before sending anything.
    await expect(connectPipe(path, {}, OTHER)).rejects.toThrow(IDENTITY_FAILED);
    await until(() => rejected.length >= 1);
    expect(handled).toBe(0);
    expect(rejected[0]).toStartWith("host pipe: refused a connection: the client sent no identity challenge");
  } finally {
    await server.stop();
  }
});

test("connecting to a missing pipe rejects with the cause; a name already listened on fails `ready`", async () => {
  await expect(connectPipe(sockIn(root, "none.sock"), {}, KEY)).rejects.toMatchObject({ code: expect.stringMatching(/ENOENT|ECONNREFUSED/) });
  const path = sockIn(root, "twice.sock");
  const first = listenPipe(path, {}, { key: KEY });
  await first.ready;
  try {
    await expect(listenPipe(path, {}, { key: KEY }).ready).rejects.toThrow(/listen on host pipe .*EADDRINUSE/);
  } finally {
    await first.stop();
  }
});

test("a server without an open handler still gets data and can answer", async () => {
  const path = sockIn(root, "noopen.sock");
  const server = listenPipe<undefined>(path, { data: (s, chunk) => void s.write(chunk) }, { key: KEY });
  await server.ready;
  const got: string[] = [];
  const client = await connectPipe(path, { data: (_s, d) => void got.push(Buffer.from(d).toString()) }, KEY);
  client.write(Buffer.from("ping\n"));
  await until(() => got.join("") === "ping\n");
  expect(got.join("")).toBe("ping\n");
  client.end();
  await server.stop();
});
