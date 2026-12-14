// SPIKE: jangan merge ke main. 5 MB line into an O_RDWR FIFO whose reader drains 64 KB per 20 ms:
// how long is the event loop blocked with writeSync vs Bun.file(fd).writer()?
import { constants, existsSync, openSync } from "node:fs";
import { join } from "node:path";

const dir = process.argv[2]!;
const fifo = join(dir, "slow.fifo");
if (!existsSync(fifo)) Bun.spawnSync(["mkfifo", "-m", "600", fifo]);
const fd = openSync(fifo, constants.O_RDWR);
const reader = Bun.spawn(["/bin/sh", "-c", "while dd bs=65536 count=1 of=/dev/null 2>/dev/null; do sleep 0.02; done"], {
  stdio: [fd, "ignore", "ignore"],
  detached: true,
});
const big = `${JSON.stringify({ uuid: "big", pad: "x".repeat(5 * 1024 * 1024) })}\n`;

const lag = async (what: string, write: () => Promise<void> | void) => {
  let maxGap = 0, last = performance.now();
  const iv = setInterval(() => { const n = performance.now(); maxGap = Math.max(maxGap, n - last); last = n; }, 5);
  const t = performance.now();
  await write();
  const took = performance.now() - t;
  await Bun.sleep(20);
  clearInterval(iv);
  console.log(`${what}: write took ${took.toFixed(0)} ms, max event-loop gap ${maxGap.toFixed(0)} ms`);
};

const { writeSync } = await import("node:fs");
await lag("writeSync 5 MB (blocking fd)", () => { writeSync(fd, big); });
const sink = Bun.file(fd).writer();
await lag("Bun.file(fd).writer() 5 MB", async () => { sink.write(big); await sink.flush(); });
reader.kill("SIGKILL");
console.log(`reader pid ${reader.pid} killed`);
process.exit(0);
