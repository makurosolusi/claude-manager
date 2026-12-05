// TEMPORARY repro (fix/bun-arm64-crash): the "over the socket" pattern of host.term.verbs.test.ts, 20 times per run.
// REPRO_NESTED=1 waits for the hung-up call with `await expect(p).rejects` (bun:test spins a nested event loop for it);
// otherwise with a plain `await p.catch()`. Same traffic either way.
import { expect, test } from "bun:test";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { hostCall } from "../src/host/host.client.ts";
import { serveHost } from "../src/host/host.socket.ts";
import type { PermissionDecision } from "../src/host/host.types.ts";
import { sockIn } from "./test.platform.ts";

const nested = process.env.REPRO_NESTED === "1";

test(`hung-up calls, nested=${nested}`, async () => {
  const root = mkdtempSync(join(tmpdir(), "nest-"));
  const servers: { stop(): void | Promise<void> }[] = [];
  for (let i = 0; i < 20; i++) {
    const pending = new Map<string, (d: PermissionDecision) => void>();
    let resolved = false;
    const path = sockIn(root, `n${i}.sock`);
    const server = serveHost({
      path,
      log: () => {},
      handlers: {
        "approval.request": (_a, ctx) =>
          new Promise<PermissionDecision>((resolve) => {
            pending.set("a", resolve);
            ctx.onClose(() => ((resolved = true), resolve({ behavior: "deny", message: "closed" })));
          }),
      },
    });
    servers.push(server);
    const args = { sessionId: "t1", toolName: "Bash", input: {} };
    const call = hostCall({ verb: "approval.request", args }, { path });
    while (!pending.has("a")) await Bun.sleep(5);
    pending.get("a")!({ behavior: "deny", message: "denied by owner" });
    expect(await call).toEqual({ behavior: "deny", message: "denied by owner" });
    pending.clear();
    resolved = false;
    const gaveUp = hostCall({ verb: "approval.request", args }, { path, timeoutMs: 100 });
    if (nested) await expect(gaveUp).rejects.toThrow("did not answer");
    else expect(String(await gaveUp.catch((e: unknown) => e))).toContain("did not answer");
    for (const end = Date.now() + 2000; !resolved && Date.now() < end; ) await Bun.sleep(5);
    expect(resolved).toBe(true);
  }
  await Promise.all(servers.map((s) => s.stop()));
}, 120_000);
