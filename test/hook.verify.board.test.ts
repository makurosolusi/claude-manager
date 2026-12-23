import { afterEach, describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, symlinkSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { BOARD_CLOSE_TIMEOUT_MS, type Card } from "../src/board/board.types.ts";
import { CliError } from "../src/cli.error.ts";
import { hostSockPath } from "../src/host/host.paths.ts";
import { serveHost } from "../src/host/host.socket.ts";
import { hookEnv } from "./hook.fixture.ts";
import { type Step, writeTranscript } from "./verify.fixture.ts";

// The Stop hook's closing card: board.close after the gate, only for a manager and only when the gate does not block.

const CLI = ["bun", join(import.meta.dir, "../src/cli.ts")];
const HOST = "h1";
const SESSION = "s1";
const SHORT_TMP_MAX = 40;

describe("hook verify-stop: board.close", () => {
  let e: ReturnType<typeof hookEnv>;
  let short = "";
  let server: ReturnType<typeof serveHost> | null = null;
  let calls: { managerId: string; backgroundTasks?: unknown; asks?: unknown }[] = [];
  afterEach(() => {
    server?.stop();
    server = null;
    e.cleanup();
    if (short) rmSync(short, { recursive: true, force: true });
    short = "";
  });

  /** A hook env whose app dir is a short path (the unix socket limit), its verify dir linked to the fixture's real one. */
  function setup(reply: () => { card: Card } = () => ({ card: { at: "2026-12-01T00:00:00.000Z", state: "done", done: [], debt: [], next: [], open: 0 } })) {
    e = hookEnv();
    calls = [];
    short = mkdtempSync(join(tmpdir().length < SHORT_TMP_MAX ? tmpdir() : "/tmp", "cmb-")); // test-only: a short path; macOS's own temp dir is over the unix socket limit
    mkdirSync(join(short, "host"), { recursive: true });
    symlinkSync(join(e.app, "verify"), join(short, "verify"));
    server = serveHost({ path: hostSockPath(process.platform, join(short, "host")), log: () => {}, handlers: { "board.close": (a) => (calls.push(a), reply()) } });
    return server.ready;
  }
  const hook = async (event: string, stdin: object, home: string, session: string | undefined = HOST) => {
    const proc = Bun.spawn([...CLI, "hook", event], { env: { ...e.env, CLAUDE_MANAGER_HOME: home, ...(session ? { CLAUDE_MANAGER_HOST_SESSION: session } : {}) }, stdin: new Blob([JSON.stringify(stdin)]), stdout: "pipe", stderr: "pipe" });
    const [stdout, stderr, code] = await Promise.all([new Response(proc.stdout).text(), new Response(proc.stderr).text(), proc.exited]);
    return { stdout, stderr, code };
  };
  const parent = () => join(e.root, "proj", `${SESSION}.jsonl`);
  const stop = (reply: string, tasks: unknown[] = []) => hook("verify-stop", { session_id: SESSION, transcript_path: parent(), cwd: e.project, hook_event_name: "Stop", last_assistant_message: reply, background_tasks: tasks }, short);
  const worker = (agentId: string, steps: Step[], model: string) => writeTranscript(join(e.root, "proj", SESSION, "subagents", `agent-${agentId}.jsonl`), steps, model);
  const workerStop = (agentId: string, report: string, o: object = {}) =>
    hook("verify-subagent", { session_id: SESSION, transcript_path: parent(), cwd: e.project, agent_id: agentId, agent_type: "coder", hook_event_name: "SubagentStop", stop_hook_active: false,
      agent_transcript_path: join(e.root, "proj", SESSION, "subagents", `agent-${agentId}.jsonl`), last_assistant_message: report, ...o }, e.app);

  test("no verify dir for the manager: the gate is skipped but the card is still closed, with the hook's background tasks", async () => {
    await setup();
    const tasks = [{ task_id: "b1", task_type: "local_bash", description: "bun test" }];
    const r = await stop("Done.", tasks);
    expect(r).toMatchObject({ stdout: "", stderr: "", code: 0 });
    expect(calls).toEqual([{ managerId: HOST, backgroundTasks: tasks }]);
  });

  test("a question left in the reply travels in the same call, blocks nothing and prints nothing", async () => {
    await setup();
    const r = await stop("Selesai.\n\nBoleh saya hapus arsip lama? Saran saya: ya.");
    expect(r).toMatchObject({ stdout: "", stderr: "", code: 0 });
    expect(calls).toEqual([{ managerId: HOST, backgroundTasks: [], asks: [{ text: "Boleh saya hapus arsip lama?", recommend: "ya" }] }]);
  });

  test("a block from the gate skips the close; once the report is reviewed the close happens", async () => {
    await setup();
    writeTranscript(parent(), [{ text: "launching" }], "claude-opus-5-5");
    worker("dddd4444ee", [{ brief: "x" }, { edit: join(e.project, "auth/login.ts") }], "claude-sonnet-5-5");
    await workerStop("dddd4444ee", "STATUS: DONE\nfixed login");
    const blocked = await stop("All done.");
    expect(JSON.parse(blocked.stdout)).toMatchObject({ decision: "block" });
    expect(calls).toEqual([]);
    worker("ffff5555aa", [{ brief: "Review report r-dddd4444: read the diff of auth/login.ts" }, { bash: "git diff", out: "@@" }], "claude-opus-5-5");
    await workerStop("ffff5555aa", "STATUS: DONE\nLooks right.", { agent_type: "reviewer" });
    expect((await stop("All done.")).stdout).toBe("");
    expect(calls).toHaveLength(1);
  });

  test("host down: fails open, nothing printed, exit 0", async () => {
    await setup();
    await server!.stop();
    server = null;
    expect(await stop("Done.")).toMatchObject({ stdout: "", stderr: "", code: 0 });
  });

  test("a host error that is not 'unknown manager' is one stderr line, still exit 0", async () => {
    await setup(() => { throw new CliError("disk full", 500, "server"); });
    const r = await stop("Done.");
    expect(r).toMatchObject({ stdout: "", code: 0 });
    expect(r.stderr).toContain("closing card for h1 failed");
    expect(r.stderr.trim().split("\n")).toHaveLength(1);
  });

  test("a host that answers too late: fails open within the close budget, with one stderr line", async () => {
    await setup(() => new Promise<never>(() => {}) as never); // never answers
    const started = Date.now();
    const r = await stop("Done.");
    expect(Date.now() - started).toBeLessThan(BOARD_CLOSE_TIMEOUT_MS + 2500); // the budget plus process start-up
    expect(r).toMatchObject({ stdout: "", code: 0 });
    expect(r.stderr).toContain("closing card for h1 failed");
    expect(r.stderr.trim().split("\n")).toHaveLength(1);
    expect(calls).toHaveLength(1);
  });

  test("a session that is not a manager never closes a card", async () => {
    await setup();
    const r = await hook("verify-stop", { session_id: SESSION, cwd: e.project, hook_event_name: "Stop", last_assistant_message: "Done.", background_tasks: [] }, short, "");
    expect(r).toMatchObject({ stdout: "", stderr: "", code: 0 });
    expect(calls).toEqual([]);
  });

  test("a worker's Stop (agent_id set) never closes a card", async () => {
    await setup();
    const r = await hook("verify-stop", { session_id: SESSION, agent_id: "w1", hook_event_name: "Stop", background_tasks: [] }, short);
    expect(r).toMatchObject({ stdout: "", code: 0 });
    expect(calls).toEqual([]);
  });
});
