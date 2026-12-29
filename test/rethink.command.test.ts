import { afterAll, describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { CliError } from "../src/cli.error.ts";
import { runRethink } from "../src/commands/rethink.command.ts";
import { HostCallError, HostDownError } from "../src/host/host.client.ts";
import type { HostCall } from "../src/host/host.types.ts";
import { rethinkHandlers } from "../src/rethink/rethink.host.ts";
import { openTasksDb } from "../src/tasks/tasks.db.ts";
import { LINKS, loopedRequest, noteText } from "./rethink.fixture.ts";
import { MID } from "./tasks.fixture.ts";

const dir = mkdtempSync(join(tmpdir(), "rethink-cmd-"));
const savedHome = process.env.CLAUDE_MANAGER_HOME;
process.env.CLAUDE_MANAGER_HOME = dir; // the track record is read from here: there is none
afterAll(() => {
  rmSync(dir, { recursive: true, force: true });
  if (savedHome === undefined) delete process.env.CLAUDE_MANAGER_HOME;
  else process.env.CLAUDE_MANAGER_HOME = savedHome;
});
let n = 0;

function setup(o: { env?: NodeJS.ProcessEnv; dead?: string[]; offline?: boolean } = {}) {
  const db = openTasksDb(join(dir, `t${++n}.db`));
  const ids = loopedRequest(db, Date.now());
  const h = rethinkHandlers({ db, mirror: async () => null, workers: () => [], log: () => undefined });
  const calls: HostCall[] = [];
  const said: string[] = [];
  let stdin = "";
  // As the socket does it: an error of a handler comes back as a status with its words.
  const call = async (req: HostCall) => {
    calls.push(req);
    try {
      return await (h as never as Record<string, (a: unknown) => unknown>)[req.verb]!(req.args);
    } catch (err) {
      if (err instanceof CliError) throw new HostCallError(err.message, err.reason === "conflict" ? 409 : err.reason === "not_found" ? 404 : 400);
      throw err;
    }
  };
  const fetchLink = async (url: string) => {
    if (o.offline) throw Object.assign(new TypeError("fetch failed"), { code: "ENOTFOUND" });
    return new Response("x", { status: o.dead?.includes(url) ? 404 : 200 });
  };
  const run = (...args: string[]) => runRethink(args, { call, env: o.env ?? { CLAUDE_MANAGER_HOST_SESSION: MID }, out: (t) => void said.push(t), stdin: async () => stdin, fetchLink });
  const notes = () => db.query<{ by: string; unchecked: number }, []>("SELECT by, links_unchecked AS unchecked FROM rethink_notes").all();
  return { ...ids, run, calls, said, notes, pipe: (t: string) => { stdin = t; } };
}
const failure = async (p: Promise<unknown>): Promise<string> => p.then(() => "it went through", (err: Error) => (err instanceof CliError ? err.message : `not a plain error: ${err.name}`));

describe("rethink", () => {
  test("new prints the note to fill in; T-12 and 12 name a request and nothing else does", async () => {
    const s = setup();
    expect(await s.run("new", "--task", `T-${s.step}`)).toBe(0);
    expect(await s.run("new", "--task", String(s.top))).toBe(0);
    expect(s.said[0]).toContain(`# Rethink T-${s.top}: Web page in the window`);
    expect(s.said[1]).toBe(s.said[0]!);
    for (const bad of ["", "#7", "T-", "T-1,T-2", "T-0", "-3", "abc", "9".repeat(30)]) expect(await failure(s.run("new", `--task=${bad}`))).toContain("--task needs a request like T-12");
    expect(await failure(s.run("new"))).toContain("--task needs a request");
    expect(await failure(s.run("new", "--task", "T-999"))).toBe("rethink new: T-999 not found");
  });

  test("save names a dead link and a missing way together, and saves nothing", async () => {
    const s = setup({ dead: [LINKS[1]!] });
    const file = join(dir, "two-ways.md");
    writeFileSync(file, noteText(Date.now(), 2));
    const said = await failure(s.run("save", "--task", `T-${s.top}`, "--file", file));
    const lines = said.split("\n");
    expect(lines[0]).toBe("rethink save: the note is not saved:");
    expect(lines.filter((l) => l.startsWith("- "))).toHaveLength(lines.length - 1);
    expect(said).toContain(`${LINKS[1]} does not exist`);
    expect(said).toMatch(/- .*ways/i);
    expect(s.calls).toEqual([]);
    expect(s.notes()).toEqual([]);
  });

  test("save from stdin or a file says a new coder may start; who wrote it is kept", async () => {
    const s = setup();
    s.pipe(noteText(Date.now()));
    expect(await s.run("save", "--task", `T-${s.step}`, "--file", "-")).toBe(0);
    expect(s.said).toEqual([`Saved for T-${s.top}. A new coder may start now; it gets the way on trial and the failed tries by itself.`]);
    expect(s.notes()).toEqual([{ by: `manager:${MID}`, unchecked: 0 }]);
    const owner = setup({ env: {}, offline: true });
    owner.pipe(noteText(Date.now()));
    await owner.run("save", "--task", String(owner.top), "--file", "-");
    expect(owner.said[0]).toContain("could not be checked: no network");
    expect(owner.notes()).toEqual([{ by: "owner:cli", unchecked: 1 }]);
  });

  test("result, try, skip and list go one after the other", async () => {
    const s = setup();
    const t = `T-${s.top}`;
    s.pipe(noteText(Date.now()));
    await s.run("save", "--task", t, "--file", "-");
    expect(await failure(s.run("try", "--task", t, "--way", "2"))).toContain("way 1 is on trial");
    await s.run("result", "--task", t, "--way", "1", "--outcome", "failed", "--learned", "the page stays white there too");
    await s.run("try", "--task", t, "--way", "2");
    await s.run("result", "--task", t, "--way", "2", "--outcome", "failed", "--learned", "the flag does nothing here");
    expect(await failure(s.run("try", "--task", t, "--way", "3"))).toContain(`claude-manager rethink new --task ${t}`);
    await s.run("skip", "--task", t, "--why", "a new wish on an old request");
    expect(await failure(s.run("skip", "--task", t, "--why", "a new wish on an old request"))).toContain("skipped already");
    s.said.length = 0;
    await s.run("list");
    for (const part of [`${t} Web page in the window`, "1. [failed] Use the agent's own browser (60 %): the page stays white there too", "3. [open]", "not a loop: a new wish"]) expect(s.said[0]).toContain(part);
    await s.run("list", "--task", t, "--json");
    expect(JSON.parse(s.said[1]!)).toMatchObject({ items: [{ taskId: s.top }], record: { n: 2, worked: 0 } });
    const none = setup();
    await none.run("list");
    expect(none.said).toEqual(["No notes yet."]);
  });

  test("empty words, unreadable files, a huge file and unknown words are plain errors", async () => {
    const s = setup();
    const huge = join(dir, "huge.md");
    writeFileSync(huge, "x".repeat(500_000));
    const long = join(dir, "long.md");
    writeFileSync(long, `${noteText(Date.now())}\n${"y".repeat(150_000)}`);
    const t = ["--task", String(s.top)];
    expect(await failure(s.run("skip", ...t, "--why", "  "))).toContain("--why needs one sentence");
    expect(await failure(s.run("skip", ...t, "--why", "short"))).toContain("--why needs one sentence of 10 to 500 characters");
    expect(await failure(s.run("result", ...t, "--way", "1", "--outcome", "maybe", "--learned", "x"))).toContain("--outcome must be worked or failed");
    expect(await failure(s.run("try", ...t, "--way", "two"))).toContain("--way needs the number of a way");
    expect(await failure(s.run("save", ...t))).toContain("--file needs");
    expect(await failure(s.run("save", ...t, "--file", join(dir, "gone.md")))).toMatch(/gone\.md cannot be read \(ENOENT\)$/);
    expect(await failure(s.run("save", ...t, "--file", dir))).toMatch(/cannot be read \(EISDIR\)$/);
    expect(await failure(s.run("save", ...t, "--file", huge))).toBe("rethink save: the note is over 400 kB");
    expect(await failure(s.run("save", ...t, "--file", long))).toContain("keep it under");
    expect(await failure(s.run("save", ...t, "--file", "-"))).toContain("the note is not saved");
    expect(await failure(s.run("dance"))).toContain('unknown subcommand "dance"');
    expect(await failure(s.run())).toContain("needs a subcommand");
    expect(await failure(s.run("list", "--why", "x"))).toContain("Unknown option");
    expect(s.notes()).toEqual([]);
    const down = runRethink(["list"], { call: async () => { throw new HostDownError("no socket"); }, env: {} });
    expect(await failure(down)).toContain("the host is not running");
  });
});
