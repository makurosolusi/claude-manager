// SPIKE: jangan merge ke main. Parent B: reattaches to a child it did not spawn.
//   reattach: pid+lstart check, open the same FIFO O_RDWR, write, tail out from the saved offset (items 2, 6).
//   dead:     child died with no parent; detect, drain to EOF, then probe writes to a dead reader (items 3, 4).
import { closeSync, constants, openSync, readFileSync, writeFileSync, writeSync } from "node:fs";
import { join } from "node:path";
import { type Meta, lstart, readWhole, sameAlive, send, until } from "./spike.lib.ts";

const t0 = performance.now();
const [dir, phase] = [process.argv[2]!, process.argv[3]!];
const meta = JSON.parse(readFileSync(join(dir, "meta.json"), "utf8")) as Meta;
const st = JSON.parse(readFileSync(join(dir, "state.json"), "utf8")) as { offset: number; lastTick: number; partialAtExit?: string };
const out = join(dir, "out");
const ms = () => (performance.now() - t0).toFixed(1);
const check = (ok: boolean, what: string) => console.log(`${ok ? "PASS" : "FAIL"} ${what}`);
const ticksOf = (lines: string[]) => lines.flatMap((l) => (l.startsWith('{"tick"') ? [JSON.parse(l).tick as number] : []));
const contiguous = (ticks: number[], from: number) => ticks.every((v, i) => v === from + i);

if (phase === "reattach") {
  check(sameAlive(meta), `child ${meta.pid} alive with same lstart (${meta.lstart})`);
  const inFd = openSync(join(dir, "in.fifo"), constants.O_RDWR);
  console.log(`B: open O_RDWR at ${ms()} ms`);
  for (let i = 1; i <= 3; i++) send(dir, inFd, { uuid: `b-${i}` });
  let offset = st.offset;
  const lines: string[] = [];
  let firstLine = "", firstEcho = "", sawPartial = false;
  const pump = () => {
    const r = readWhole(out, offset);
    if (r.lines.length && !firstLine) firstLine = ms();
    if (r.partial) sawPartial = true;
    lines.push(...r.lines);
    offset = r.next;
    if (!firstEcho && lines.some((l) => l.includes('"echo":"b-'))) firstEcho = ms();
    return lines.some((l) => l.includes('"echo":"b-3"'));
  };
  await until(pump, 5000, 5);
  console.log(`B: first line read at ${firstLine} ms, first fresh echo at ${firstEcho} ms (from B start)`);
  const parsed = lines.filter((l) => { try { JSON.parse(l); return true; } catch { return false; } });
  check(parsed.length === lines.length, `all ${lines.length} lines read are whole JSON`);
  const echoes = lines.filter((l) => l.includes('"echo"'));
  check(JSON.stringify(echoes) === JSON.stringify(['{"echo":"b-1"}', '{"echo":"b-2"}', '{"echo":"b-3"}']), `echoes exactly b-1..b-3 once, no a-* duplicate: ${echoes.join(" ")}`);
  if (st.partialAtExit) check(lines.filter((l) => l === `{"part":"head-tail"}`).length === 1, "partial line at A's exit read once, whole");
  console.log(`B: saw a partial tail while polling: ${sawPartial}`);
  const ticks = ticksOf(lines);
  check(contiguous(ticks, st.lastTick + 1), `ticks contiguous ${st.lastTick + 1}..${ticks.at(-1)} (${ticks.length}, gap included)`);
  writeFileSync(join(dir, "state.json"), JSON.stringify({ offset, lastTick: ticks.at(-1) ?? st.lastTick }));
  console.log(`B ${process.pid}: exit without signal, offset=${offset}`);
  process.exit(0);
}

if (phase === "dead") {
  let alive = true;
  try { process.kill(meta.pid, 0); } catch (e) { alive = false; console.log(`B: kill(${meta.pid},0) -> ${(e as NodeJS.ErrnoException).code}`); }
  check(!sameAlive(meta), `death detected (alive=${alive}, lstart now="${lstart(meta.pid)}")`);
  const r = readWhole(out, st.offset);
  const ticks = ticksOf(r.lines);
  check(contiguous(ticks, st.lastTick + 1), `drain: ticks contiguous ${st.lastTick + 1}..${ticks.at(-1)}`);
  check(r.lines.at(-1)?.startsWith('{"final":true') ?? false, `drain: last line is the final line: ${r.lines.at(-1)} (partial tail="${r.partial}")`);

  // Item 4: write into the FIFO with the reader dead.
  const inFd = openSync(join(dir, "in.fifo"), constants.O_RDWR);
  try { send(dir, inFd, { uuid: "c-1" }); console.log("item4: write to dead reader via O_RDWR -> ok (no EPIPE, no SIGPIPE)"); }
  catch (e) { console.log(`item4: write -> ${(e as NodeJS.ErrnoException).code}`); }
  const nb = openSync(join(dir, "in.fifo"), constants.O_WRONLY | constants.O_NONBLOCK);
  let buffered = 0, n = 0;
  try { for (;;) { const s = `${JSON.stringify({ uuid: `f-${++n}`, pad: "x".repeat(200) })}\n`; writeSync(nb, s); buffered += s.length; } }
  catch (e) { console.log(`item4: non-blocking fill stops with ${(e as NodeJS.ErrnoException).code} after ${buffered} bytes buffered (${n - 1} lines); a blocking fd would hang here`); }
  closeSync(nb);
  // Detection: uuids sent (in.ndjson) vs echoed (out).
  const sent = readFileSync(join(dir, "in.ndjson"), "utf8").split("\n").flatMap((l) => (l ? [JSON.parse(l).uuid as string | undefined] : [])).filter(Boolean);
  const echoed = new Set(readFileSync(out, "utf8").split("\n").flatMap((l) => (l.includes('"echo"') ? [JSON.parse(l).echo] : [])));
  console.log(`item4: sent (logged) ${JSON.stringify(sent)}; not echoed -> re-queue: ${JSON.stringify(sent.filter((u) => !echoed.has(u)))}`);
  // Stale data: a respawn on the SAME fifo (fd still open) gets the dead child's unread bytes.
  const out2 = openSync(join(dir, "out.respawn"), "w", 0o600);
  const p = Bun.spawn([process.execPath, join(import.meta.dir, "fake-child.ts"), join(dir, "child2.log")], { stdio: [inFd, out2, "ignore"], detached: true });
  console.log(`item4: respawn pid=${p.pid} on the same fifo`);
  await Bun.sleep(700);
  p.kill("SIGKILL");
  const stale = readFileSync(join(dir, "out.respawn"), "utf8").split("\n").filter((l) => l.includes('"echo"'));
  console.log(`item4: respawned child echoed ${stale.length} stale lines, first: ${stale[0]}`);
  process.exit(0);
}
