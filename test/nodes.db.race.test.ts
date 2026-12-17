import { expect, test } from "bun:test";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { useTempHome } from "./test.home.ts";

// A new node: `nodes join`, then many managers report at the same moment. Switching a shared, fresh rollback-journal file
// to WAL needs an exclusive lock, and SQLite answers "database is locked" at once to the openers racing for it (busy_timeout
// is not waited out). `nodes join` therefore creates nodes.db before role.json, so no reporter ever meets a fresh file.

const home = useTempHome();
const CLI = resolve(import.meta.dir, "../src/cli.ts");
const RACERS = 24; // test-only
const ROUNDS = 10; // test-only
/** Lets every racer load the CLI before the first one runs the report. */
const BARRIER_MS = 1500;

test("join, then 24 concurrent reports: none fails, none is lost, nodes.db is WAL", async () => {
  mkdirSync(home.app, { recursive: true });
  const racer = join(home.app, "racer.ts");
  writeFileSync(racer, `const { run } = await import(${JSON.stringify(CLI)});
await run(["nodes", "help"]); // loads the nodes command, so every racer reaches the db open at the same moment
const at = Number(process.argv[2]);
while (Date.now() < at) await Bun.sleep(1);
process.exitCode = await run(["nodes", "report", "--kind", "progress", "--title", process.argv[3], "--milestone"]);`);
  const failures: string[] = [];
  for (let r = 0; r < ROUNDS; r++) {
    const app = join(home.home, `node${r}`);
    const env = { ...process.env, CLAUDE_MANAGER_HOME: app };
    const joined = Bun.spawnSync([process.execPath, CLI, "nodes", "join", "--name", "n1", "--principal", "lap", "--principal-name", "laptop"], { env });
    expect(joined.exitCode).toBe(0);    const at = String(Date.now() + BARRIER_MS);
    const ps = Array.from({ length: RACERS }, (_, i) => Bun.spawn([process.execPath, racer, at, `r${r}-${i}`], { env, stdout: "ignore", stderr: "pipe" }));
    const before = failures.length;
    for (const p of ps) {
      const err = await new Response(p.stderr).text();
      if ((await p.exited) !== 0) failures.push(err.split("\n").find((l) => /error:/i.test(l)) ?? err.slice(-200));
    }
    const ok = RACERS - (failures.length - before);
    const file = join(app, "nodes", "nodes.db");
    const header = readFileSync(file);
    expect([header[18], header[19]]).toEqual([2, 2]); // file format 2 = WAL
    const { Database } = await import("bun:sqlite");
    const db = new Database(file, { readonly: true });
    expect(db.query<{ n: number }, []>("SELECT COUNT(DISTINCT title) AS n FROM outbox").get()!.n).toBe(ok);
    db.close();
  }
  expect(failures).toEqual([]);
}, 180_000);
