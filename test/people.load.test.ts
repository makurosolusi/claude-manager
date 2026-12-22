import { expect, test } from "bun:test";
import { join } from "node:path";
import { compactDb } from "../src/people/people.db.ts";
import { outAccepted, outQueue } from "../src/people/people.out.ts";
import { prunePeople } from "../src/people/people.prune.ts";
import { storeIncoming } from "../src/people/people.store.ts";
import { b, id, a, msg, useTwoDevices } from "./people.helpers.ts";

useTwoDevices();

/** Messages each process writes. */
const COUNT = 300;
/** No single step of the page may take this long; the database gives up after 5 s. */
const STEP_MAX_MS = 3000;

test("the server and the host write at the same time: nothing fails, is lost or doubled", async () => {
  const child = Bun.spawn([process.execPath, join(import.meta.dir, "people.writer.fixture.ts"), b.dir, id(a), String(COUNT)], { stdout: "pipe", stderr: "pipe" });
  let running = true, slowest = 0, n = 0;
  void child.exited.then(() => (running = false));
  while (running || n < COUNT) {
    const t = performance.now();
    if (n < COUNT) expect(storeIncoming(b.db, id(a), { id: `message-${n}`, opk: 0, content: msg(`in ${n}`, { n: n + 1 }) }, Date.now())).toBe("new");
    for (const o of outQueue(b.db, id(a))) outAccepted(b.db, o.seq, Date.now());
    if (n === COUNT / 2) compactDb(b.db);
    if (n % 50 === 0) prunePeople(b.db, Date.now(), b.dir);
    slowest = Math.max(slowest, performance.now() - t);
    n++;
    await Bun.sleep(0);
  }
  const [err, out] = [await new Response(child.stderr).text(), await new Response(child.stdout).text()];
  expect([child.exitCode, err]).toEqual([0, ""]);
  for (const o of outQueue(b.db, id(a), COUNT)) outAccepted(b.db, o.seq, Date.now());
  const count = (where: string) => (b.db.query(`SELECT COUNT(*) AS n, COUNT(DISTINCT text) AS texts FROM messages WHERE ${where}`).get() as { n: number; texts: number });
  expect([count("mine = 1 AND state = 'sent'"), count("mine = 0")]).toEqual([{ n: COUNT, texts: COUNT }, { n: COUNT, texts: COUNT }]);
  expect(b.db.query("SELECT COUNT(DISTINCT n) AS n, MAX(n) AS top FROM messages WHERE mine = 1").get()).toEqual({ n: COUNT, top: COUNT });
  expect(b.db.query("PRAGMA integrity_check").get()).toEqual({ integrity_check: "ok" });
  console.log(`people load: slowest step ${out.trim()} ms (server), ${Math.round(slowest)} ms (host), ${COUNT} messages each`);
  expect(Math.max(Number(out), slowest)).toBeLessThan(STEP_MAX_MS);
}, 60_000);
