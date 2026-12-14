// SPIKE: jangan merge ke main. Parent A: spawns the fake child on a FIFO stdin + append-only out files, writes 3 lines,
// leaves a partial line in flight, saves the read offset, then exits WITHOUT signalling ("exit") or stays ("stay").
import { appendFileSync, constants, existsSync, mkdirSync, openSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { lstart, readWhole, send, until } from "./spike.lib.ts";

const mode = process.argv[3] ?? "exit";
const base = process.argv[2]!;
const dir = mode === "stay" ? join(base, `run-${process.pid}`) : base;
mkdirSync(dir, { recursive: true, mode: 0o700 });
const fifo = join(dir, "in.fifo");
if (!existsSync(fifo)) Bun.spawnSync(["mkfifo", "-m", "600", fifo]);

const t = performance.now();
const inFd = openSync(fifo, constants.O_RDWR); // must not block on macOS
console.log(`A ${process.pid}: open O_RDWR took ${(performance.now() - t).toFixed(2)} ms`);
const outFd = openSync(join(dir, "out"), "a", 0o600);
const errFd = openSync(join(dir, "err"), "a", 0o600);

const child = Bun.spawn([process.execPath, join(import.meta.dir, "fake-child.ts"), join(dir, "child.log")], {
  stdio: [inFd, outFd, errFd],
  detached: true,
});
child.unref();
writeFileSync(join(dir, "meta.json"), JSON.stringify({ pid: child.pid, lstart: lstart(child.pid) }));
appendFileSync(join(base, "children.txt"), `${child.pid} parent=${process.pid}\n`);
console.log(`A ${process.pid}: child pid=${child.pid}`);

for (let i = 1; i <= 3; i++) send(dir, inFd, { uuid: `a-${i}` });
const out = join(dir, "out");
const echoes = () => readFileSync(out, "utf8").match(/"echo":"a-\d"/g)?.length ?? 0;
if (!(await until(() => echoes() === 3, 5000))) throw new Error(`A: child ${child.pid} echoed ${echoes()}/3 within 5 s`);
console.log(`A ${process.pid}: 3/3 echoed`);

if (mode === "stay") {
  setInterval(() => {}, 1 << 30); // launchd job body: stay until killed
} else {
  // Leave a line half-written at exit: the saved offset must stop before it.
  send(dir, inFd, { cmd: "partial", ms: 800 });
  await until(() => readFileSync(out, "utf8").endsWith(`{"part":"head`), 2000);
  const r = readWhole(out, 0);
  const lastTick = Math.max(0, ...r.lines.flatMap((l) => (l.startsWith('{"tick"') ? [JSON.parse(l).tick] : [])));
  writeFileSync(join(dir, "state.json"), JSON.stringify({ offset: r.next, lastTick, partialAtExit: r.partial }));
  console.log(`A ${process.pid}: exit without signal, offset=${r.next} lastTick=${lastTick} partialAtExit=${JSON.stringify(r.partial)}`);
  process.exit(0);
}
