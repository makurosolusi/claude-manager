import { afterAll, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { hostCallOnce } from "../src/host/host.once.ts";

const dir = mkdtempSync(join(tmpdir(), "once-"));
afterAll(() => rmSync(dir, { recursive: true, force: true }));

test.skipIf(process.platform === "win32").each(["null", "7", '"ok"', "[]"])("a reply of %s rejects the call as a broken answer", async (reply) => {
  const path = join(dir, `${crypto.randomUUID().slice(0, 8)}.sock`);
  const server = Bun.listen({ unix: path, socket: { data: (s) => void s.write(`${reply}\n`) } });
  try {
    await expect(hostCallOnce({ verb: "ping", args: {} }, { timeoutMs: 2_000, path })).rejects.toThrow("host sent a broken answer: not an object");
  } finally {
    server.stop(true);
  }
});
