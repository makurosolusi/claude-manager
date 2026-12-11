import { expect, test } from "bun:test";
import { join } from "node:path";

// Regression: the Jump to latest button must show how many messages arrived while the reader was scrolled up.
test("messages arriving while scrolled up are counted on the Jump to latest button", async () => {
  const p = Bun.spawn([process.execPath, join(import.meta.dir, "fixtures", "stick.unseen.probe.ts")], { stdout: "pipe", stderr: "pipe" });
  const [out, err, code] = await Promise.all([new Response(p.stdout).text(), new Response(p.stderr).text(), p.exited]);
  expect({ code, out: out.trim(), err: err.trim() }).toEqual({ code: 0, out: '{"atBottom":false,"unseen":3}', err: "" });
});
