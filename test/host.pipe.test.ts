import { afterAll, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { connectPipe, listenPipe, type HostSock } from "../src/host/host.pipe.ts";
import { lineReader, socketWriter } from "../src/host/host.socket.io.ts";
import { sockIn } from "./test.platform.ts";

// The Windows host transport (node:net). On Unix node:net listens on a unix socket path with the same API, so the
// adapter's framing, backpressure and close behaviour run everywhere; Windows CI runs it on a real named pipe.
const root = mkdtempSync(join(tmpdir(), "hp-"));
afterAll(() => rmSync(root, { recursive: true, force: true }));

test("echoes NDJSON both ways, drains a large reply, and stop closes the client", async () => {
  const path = sockIn(root, "p.sock");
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
  });
  await server.ready;
  const got: { echo: string; pad: string }[] = [];
  let closed = false;
  const read = lineReader((l) => got.push(JSON.parse(l)), 16 * 1024 * 1024);
  const client: HostSock<undefined> = await connectPipe(path, { data: (_s, d) => void read(d), close: () => void (closed = true) });
  expect(client.write(Buffer.from('"hi"\n'))).toBe(5);
  for (let i = 0; i < 300 && got.length === 0; i++) await Bun.sleep(10);
  expect(got.map((g) => [g.echo, g.pad.length])).toEqual([['"hi"', 4 * 1024 * 1024]]);
  server.stop();
  for (let i = 0; i < 300 && !closed; i++) await Bun.sleep(10);
  expect(closed).toBe(true);
});

test("connecting to a missing pipe rejects with the cause; a name already listened on fails `ready`", async () => {
  await expect(connectPipe(sockIn(root, "none.sock"), {})).rejects.toMatchObject({ code: expect.stringMatching(/ENOENT|ECONNREFUSED/) });
  const path = sockIn(root, "twice.sock");
  const first = listenPipe(path, {});
  await first.ready;
  try {
    await expect(listenPipe(path, {}).ready).rejects.toThrow(/listen on host pipe .*EADDRINUSE/);
  } finally {
    first.stop();
  }
});

test("a server without an open handler still gets data and can answer", async () => {
  const path = sockIn(root, "noopen.sock");
  const server = listenPipe<undefined>(path, { data: (s, chunk) => void s.write(chunk) });
  await server.ready;
  const got: string[] = [];
  const client = await connectPipe(path, { data: (_s, d) => void got.push(Buffer.from(d).toString()) });
  client.write(Buffer.from("ping\n"));
  for (let i = 0; i < 300 && got.join("") !== "ping\n"; i++) await Bun.sleep(10);
  expect(got.join("")).toBe("ping\n");
  client.end();
  await server.stop();
});
