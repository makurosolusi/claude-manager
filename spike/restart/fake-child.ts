// SPIKE: jangan merge ke main. Fake claude child: echoes stdin lines, ticks on a timer, logs lifecycle to argv[2].
import { appendFileSync, writeSync } from "node:fs";

const log = process.argv[2]!;
const note = (s: string) => appendFileSync(log, `${Date.now()} ${s}\n`);
const out = (s: string) => writeSync(1, s);
const TICK_MS = 100;

note(`start pid=${process.pid}`);
let tick = 0;
setInterval(() => out(`${JSON.stringify({ tick: ++tick })}\n`), TICK_MS);
for (const sig of ["SIGHUP", "SIGPIPE"] as const) process.on(sig, () => note(sig));
process.on("SIGTERM", () => {
  out(`${JSON.stringify({ final: true, tick })}\n`);
  note("SIGTERM -> final line, exit 3");
  process.exit(3);
});

for await (const line of console) {
  const msg = JSON.parse(line) as { uuid?: string; cmd?: string; ms?: number };
  if (msg.cmd === "partial") {
    // Half a line, a synchronous pause (no tick can interleave), then the rest.
    out(`{"part":"head`);
    Bun.sleepSync(msg.ms ?? 500);
    out(`-tail"}\n`);
    continue;
  }
  out(`${JSON.stringify({ echo: msg.uuid })}\n`);
}
note("stdin EOF");
process.exit(0);
