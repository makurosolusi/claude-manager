// TEMPORARY repro (fix/bun-arm64-crash): the pattern of test/host.term.verbs.test.ts "over the socket", in a loop.
// `bun scripts/repro.pipe.ts <iterations> <variant>`; variant "hang" = client times out and hangs up mid-request,
// "answer" = every request is answered (control).
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { hostCall } from "../src/host/host.client.ts";
import { hostSockPath } from "../src/host/host.paths.ts";
import { serveHost } from "../src/host/host.socket.ts";

const root = mkdtempSync(join(tmpdir(), "repro-"));
process.env.CLAUDE_MANAGER_HOME = join(root, "home"); // test-only: never the real home
const n = Number(process.argv[2] ?? 100);
const variant = process.argv[3] ?? "hang";
let closes = 0;
for (let i = 0; i < n; i++) {
  const path = process.platform === "win32" ? hostSockPath("win32", join(root, `s${i}`)) : join(root, `s${i}.sock`);
  let closed = false;
  const server = serveHost({
    path,
    log: () => {},
    handlers: {
      "approval.request": (_a, ctx) =>
        new Promise((resolve) => {
          if (variant === "answer") return resolve({ behavior: "deny", message: "no" });
          ctx.onClose(() => ((closed = true), resolve({ behavior: "deny", message: "closed" })));
        }),
    },
  });
  await server.ready;
  const args = { sessionId: "t1", toolName: "Bash", input: {} };
  if (variant === "answer") await hostCall({ verb: "approval.request", args }, { path });
  else {
    await hostCall({ verb: "approval.request", args }, { path, timeoutMs: 100 }).catch(() => undefined);
    for (const end = Date.now() + 2000; !closed && Date.now() < end; ) await Bun.sleep(5);
  }
  if (closed) closes++;
  await server.stop();
}
console.log(`repro ${variant}: ${n} iterations done, ${closes} hang-ups seen by the host`);
