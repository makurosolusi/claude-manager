import { afterEach, describe, expect, test } from "bun:test";
import { chmodSync, mkdirSync, realpathSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { MANAGERS_DEFAULTS } from "../src/config/config.managers.ts";
import { runClaude, updateClaude, versionOf, type ClaudeRun } from "../src/host/claude.update.ts";
import { HostClaudeVersion } from "../src/host/claude.version.host.ts";
import type { HostFacts } from "../src/host/health.context.ts";
import { hostCall } from "../src/host/host.client.ts";
import { startManagerHost, type DaemonHandle } from "../src/host/host.daemon.ts";
import type { HostResult, ManagerRecord } from "../src/host/host.types.ts";
import { useTempHome } from "./test.home.ts";
import { posixOnly } from "./test.platform.ts";

// The `claude-outdated` banner must follow the real `claude --version`: a host started before `claude update` used to keep
// the version it read at start. A fake `claude` in the temp HOME stands in; the real `claude update` never runs here.

const FAKE_CHAT = join(import.meta.dir, "fixtures", "fake-claude.ts");
let daemon: DaemonHandle | undefined;
afterEach(async () => {
  await daemon?.shutdown("test");
  daemon = undefined;
});
const home = useTempHome();

/** A fake `claude` (test-only): `--version` prints the version file, `update` copies the next version over it (or exits 1). */
function fakeClaude(version: string, next = version, fails = false): { bin: string; setVersion: (v: string) => void } {
  const dir = join(home.home, "fake-bin");
  mkdirSync(dir, { recursive: true });
  const file = join(dir, "version");
  const bin = join(dir, "claude");
  writeFileSync(file, version);
  writeFileSync(bin, `#!/bin/sh
case "$1" in
  --version) echo "$(cat '${file}') (Claude Code)";;
  update) ${fails ? `echo "network down" >&2; exit 1` : `printf '%s' '${next}' > '${file}'; echo "Successfully updated to version ${next}"`};;
  *) exit 2;;
esac
`);
  chmodSync(bin, 0o755);
  return { bin, setVersion: (v) => writeFileSync(file, v) };
}

// The fake `claude` is a #!/bin/sh script; Windows runs no shebangs (its spawning is covered in windows.spawn.test.ts).
const posix = posixOnly("the fake claude is a #!/bin/sh script");

const NONE = () => join(home.home, "none"); // no native install to compare with
const dirOf = (bin: string) => bin.slice(0, bin.lastIndexOf("/"));

posix.describe("updateClaude", () => {
  test("runs update on the host's binary; the message names no path, the result carries it", async () => {
    const fake = fakeClaude("2.1.331", "2.1.335");
    const r = await updateClaude({ claudeBin: [fake.bin], before: "2.1.331", nativeBin: NONE(), run: runClaude });
    expect(r).toMatchObject({ ok: true, before: "2.1.331", after: "2.1.335", binary: fake.bin });
    expect(r.message).toBe("Updated to 2.1.335. Open chats keep their old version until they restart.");
    expect(r.output).toContain("Successfully updated");
  });

  test("a failed update says so with the exit code and the binary's file name only", async () => {
    const fake = fakeClaude("2.1.331", "2.1.335", true);
    const r = await updateClaude({ claudeBin: [fake.bin], before: "2.1.331", nativeBin: NONE(), run: runClaude });
    expect(r).toMatchObject({ ok: false, after: "2.1.331" });
    expect(r.message).toBe("claude update exited with 1.");
    expect(r.message).not.toContain(dirOf(fake.bin));
    expect(r.output).toContain("network down");
  });

  test("a timed-out update (code null) is reported as stopped", async () => {
    const fake = fakeClaude("2.1.331");
    const run: ClaudeRun = (argv, t, signal) => (argv.at(-1) === "update" ? Promise.resolve({ code: null, out: "" }) : runClaude(argv, t, signal));
    const r = await updateClaude({ claudeBin: [fake.bin], before: "2.1.331", nativeBin: NONE(), run });
    expect(r).toMatchObject({ ok: false, after: "2.1.331", message: "claude update was stopped after 180 s." });
  });

  test("another install that reports a different version is pointed out, without paths in the message", async () => {
    const fake = fakeClaude("2.1.331", "2.1.331"); // the host's copy does not move (an npm or Homebrew copy)
    const native = join(home.home, "native-claude");
    writeFileSync(native, "#!/bin/sh\necho '2.1.335 (Claude Code)'\n");
    chmodSync(native, 0o755);
    const r = await updateClaude({ claudeBin: [fake.bin], before: "2.1.331", nativeBin: native, run: runClaude });
    expect(r.ok).toBe(false);
    expect(r.other).toEqual({ binary: native, version: "2.1.335" });
    expect(r.message).toBe("claude update finished, but it still reports 2.1.331. Another Claude Code install reports 2.1.335, but the host uses this one. Point PATH or CLAUDE_MANAGER_CLAUDE_BIN at the one you keep updated.");
  });

  test("a claude that is not on PATH, and a spawn that throws, answer in plain words", async () => {
    expect((await updateClaude({ claudeBin: ["no-such-claude-xyz"], before: null, run: runClaude })).message).toBe("Claude Code (no-such-claude-xyz) is not found. Install it, or set its location on the Claude page.");
    const boom: ClaudeRun = async () => { throw new Error("spawn failed"); };
    const r = await updateClaude({ claudeBin: [join(home.home, "x")], before: "2.1.331", run: boom });
    expect(r).toMatchObject({ ok: false, message: "Could not run x update: spawn failed" });
  });

  test("under bun test a real claude update is refused without an injected run", async () => {
    expect(updateClaude({ claudeBin: ["claude"], before: null })).rejects.toThrow("refused under bun test");
  });
});

posix.describe("runClaude and versionOf", () => {
  test("a hung child is SIGKILLed at the timeout and its pipes are not awaited", async () => {
    const dir = join(home.home, "hang");
    mkdirSync(dir, { recursive: true });
    const bin = join(dir, "claude");
    writeFileSync(bin, "#!/bin/sh\n(sleep 30) &\nsleep 30\n"); // the background sleep keeps stdout open after the kill
    chmodSync(bin, 0o755);
    const t0 = Date.now();
    expect(await runClaude([bin, "update"], 200)).toEqual({ code: null, out: "" });
    expect(Date.now() - t0).toBeLessThan(3000);
    const ac = new AbortController();
    const p = runClaude([bin, "update"], 60_000, ac.signal);
    ac.abort();
    expect(await p).toEqual({ code: null, out: "" });
  });

  test("versionOf: null only for a missing claude; a failed or unparsable read throws with the cause", async () => {
    expect(await versionOf(["no-such-claude-xyz"])).toBeNull();
    const fake = fakeClaude("garbage");
    expect(versionOf([fake.bin])).rejects.toThrow("without a version");
    expect(versionOf(["x"], async () => ({ code: null, out: "" }))).rejects.toThrow("timed out");
  });
});

posix.describe("HostClaudeVersion", () => {
  const make = (over: Partial<ConstructorParameters<typeof HostClaudeVersion>[0]> = {}) => {
    const logs: string[] = [];
    const facts: HostFacts = { claudeVersion: "2.1.331", crashMaxResumes: 3 };
    let changes = 0;
    const v = new HostClaudeVersion({ facts, claudeBin: ["claude"], log: (l) => logs.push(l), onChange: () => changes++, ...over });
    return { v, facts, logs, changes: () => changes };
  };

  test("a failed read keeps the last known version and logs why; a missing claude is reported", async () => {
    const failing = make({ read: async () => { throw new Error("claude --version timed out"); } });
    await failing.v.refresh();
    expect(failing.facts.claudeVersion).toBe("2.1.331");
    expect(failing.logs).toEqual(["claude version unknown, keeping 2.1.331: claude --version timed out"]);
    const missing = make({ read: async () => null });
    await missing.v.refresh();
    expect(missing.facts.claudeVersion).toBeNull();
    expect(missing.logs).toEqual(["claude version: Claude Code is not found (claude; checked config claudePath, CLAUDE_MANAGER_CLAUDE_BIN, PATH and the install folders)"]);
    expect(missing.changes()).toBe(1);
  });

  test("a second click while an update runs is a 409; the guard clears when it ends", async () => {
    let finish!: () => void;
    const run: ClaudeRun = (argv) => (argv.at(-1) === "update" ? new Promise((r) => (finish = () => r({ code: 0, out: "" }))) : Promise.resolve({ code: 0, out: "2.1.335 (Claude Code)" }));
    const { v, facts } = make({ claudeBin: [fakeClaude("2.1.331").bin], run });
    const first = v.update();
    expect(() => v.update()).toThrow(expect.objectContaining({ reason: "conflict", message: "claude update is already running" }));
    await Bun.sleep(10);
    finish();
    expect((await first).after).toBe("2.1.335");
    expect(facts.claudeVersion).toBe("2.1.335");
    finish = () => {};
    const again = v.update();
    finish();
    await again;
  });

  test("shutdown kills an update in flight and ignores a version read that lands later", async () => {
    let lateRead!: (v: string) => void;
    let calls = 0;
    const run: ClaudeRun = (argv, _t, signal) => argv.at(-1) === "update"
      ? new Promise((r) => signal!.addEventListener("abort", () => r({ code: null, out: "" })))
      : Promise.resolve({ code: 0, out: "2.1.331 (Claude Code)" });
    const { v, facts } = make({ claudeBin: [fakeClaude("2.1.331").bin], run, read: () => (calls++, new Promise((r) => (lateRead = r))) });
    const pending = v.update();
    const refresh = v.refresh();
    v.dispose();
    lateRead("2.1.400");
    await refresh;
    expect(facts.claudeVersion).toBe("2.1.331");
    expect(calls).toBe(1);
    expect((await Promise.race([pending, Bun.sleep(2000).then(() => "hung")])) as unknown).not.toBe("hung");
    expect(() => v.update()).toThrow("the host is shutting down");
  });
});

posix.describe("host claude version", () => {
  /** Chats run the stream-json fake; every version read and `update` goes to the shell fake. */
  const boot = (bin: string, refreshMs: number) => {
    process.env.FAKE_CLAUDE_FIXTURE = "multi-turn";
    const claudeBin = ["bun", FAKE_CHAT];
    const run: ClaudeRun = (argv, t) => runClaude([bin, ...argv.slice(claudeBin.length)], t);
    return startManagerHost({ settings: MANAGERS_DEFAULTS, claudeVersionRefreshMs: refreshMs, claudeRun: run, registry: { claudeBin } }).then((d) => (daemon = d));
  };
  const project = () => {
    const dir = join(home.home, "proj");
    mkdirSync(dir, { recursive: true });
    return realpathSync(dir);
  };
  const codes = async (id: string) => ((await hostCall<HostResult<"status">>({ verb: "status", args: { managerId: id } })).health ?? []).map((w) => w.code);
  async function until(get: () => Promise<boolean>, what: string, ms = 5000) {
    for (const deadline = Date.now() + ms; !(await get()); await Bun.sleep(20)) if (Date.now() > deadline) throw new Error(`no ${what} within ${ms} ms`);
  }

  test("reproduction: a version changed after host start stays stale until a refresh; claude.update clears it at once", async () => {
    const fake = fakeClaude("2.1.331", "2.1.335");
    await boot(fake.bin, 60 * 60_000); // no refresh within the test: the old read-once behaviour
    const m = await hostCall<ManagerRecord>({ verb: "start", args: { cwd: project() } });
    await until(async () => (await codes(m.id)).includes("claude-outdated"), "claude-outdated");
    fake.setVersion("2.1.335"); // the owner ran `claude update` in a terminal
    await Bun.sleep(300);
    expect(await codes(m.id)).toContain("claude-outdated"); // still the start-time 2.1.331: the bug
    fake.setVersion("2.1.331");
    const r = await hostCall<HostResult<"claude.update">>({ verb: "claude.update", args: {} });
    expect(r).toMatchObject({ ok: true, before: "2.1.331", after: "2.1.335", message: expect.stringContaining("Updated to 2.1.335") });
    await expect(hostCall({ verb: "claude.update", args: {} }).then(() => hostCall({ verb: "claude.update", args: {} }))).resolves.toBeDefined(); // the guard cleared
    expect(await codes(m.id)).not.toContain("claude-outdated");
  });

  test("the periodic re-read picks up an update made outside the dashboard", async () => {
    const fake = fakeClaude("2.1.331");
    await boot(fake.bin, 100);
    const m = await hostCall<ManagerRecord>({ verb: "start", args: { cwd: project() } });
    await until(async () => (await codes(m.id)).includes("claude-outdated"), "claude-outdated");
    fake.setVersion("2.1.335");
    await until(async () => !(await codes(m.id)).includes("claude-outdated"), "the warning to clear");
  });
});
