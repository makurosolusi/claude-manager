import { expect, test } from "bun:test";
import { join } from "node:path";

// `nodePolicyFs.realpath` must not throw for a /dev/stdin that has no path (fd 0 is a pipe: the hook's own case, and any
// `echo x | bun test`). It once threw EBADF, so a worker's `cp /dev/stdin f` crashed the connection guard.

const PATHS = join(import.meta.dir, "../src/policy/policy.eval.paths.ts");
const SCRIPT = `import { nodePolicyFs } from ${JSON.stringify(PATHS)}; console.log(JSON.stringify(nodePolicyFs.realpath("/dev/stdin")));`;

test("realpath of /dev/stdin does not throw when stdin is a pipe", async () => {
  const proc = Bun.spawn([process.execPath, "-e", SCRIPT], { stdin: new Blob(["x"]), stdout: "pipe", stderr: "pipe" });
  const [out, err, code] = await Promise.all([new Response(proc.stdout).text(), new Response(proc.stderr).text(), proc.exited]);
  expect({ code, err }).toEqual({ code: 0, err: "" });
  expect(out.trim()).not.toBe("");
});
