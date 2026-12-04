import { afterEach, describe, expect, test } from "bun:test";
import { chmodSync, mkdirSync, realpathSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { MANAGERS_DEFAULTS } from "../src/config/config.managers.ts";
import { runClaude, updateClaude, type ClaudeRun } from "../src/host/claude.update.ts";
import { hostCall } from "../src/host/host.client.ts";
import { startManagerHost, type DaemonHandle } from "../src/host/host.daemon.ts";
import type { HostResult, ManagerRecord } from "../src/host/host.types.ts";
import { useTempHome } from "./test.home.ts";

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

describe("updateClaude", () => {
  test("runs update on the host's binary and reports the new version and that binary", async () => {
    const fake = fakeClaude("2.1.331", "2.1.335");
    const r = await updateClaude({ claudeBin: [fake.bin], before: "2.1.331", nativeBin: join(home.home, "none") });
    expect(r).toMatchObject({ ok: true, before: "2.1.331", after: "2.1.335", binary: fake.bin });
    expect(r.message).toBe(`Updated to 2.1.335 (${fake.bin}). Open chats keep their old version until they restart.`);
    expect(r.output).toContain("Successfully updated");
  });

  test("a failed update says so with the exit code and the binary", async () => {
    const fake = fakeClaude("2.1.331", "2.1.335", true);
    const r = await updateClaude({ claudeBin: [fake.bin], before: "2.1.331", nativeBin: join(home.home, "none") });
    expect(r).toMatchObject({ ok: false, after: "2.1.331" });
    expect(r.message).toBe(`claude update exited with 1 (${fake.bin}).`);
    expect(r.output).toContain("network down");
  });

  test("another install that reports a different version is named next to the one the host uses", async () => {
    const fake = fakeClaude("2.1.331", "2.1.331"); // the host's copy does not move (an npm or Homebrew copy)
    const native = join(home.home, "native-claude");
    writeFileSync(native, "#!/bin/sh\necho '2.1.335 (Claude Code)'\n");
    chmodSync(native, 0o755);
    const r = await updateClaude({ claudeBin: [fake.bin], before: "2.1.331", nativeBin: native });
    expect(r.ok).toBe(false);
    expect(r.other).toEqual({ binary: native, version: "2.1.335" });
    expect(r.message).toContain(`but ${fake.bin} still reports 2.1.331`);
    expect(r.message).toContain(`Another Claude Code at ${native} reports 2.1.335, but the host uses ${fake.bin}`);
  });

  test("a claude that is not on PATH, and a spawn that throws, answer in plain words", async () => {
    expect((await updateClaude({ claudeBin: ["no-such-claude-xyz"], before: null })).message).toBe("Claude Code (no-such-claude-xyz) is not on the host's PATH.");
    const boom: ClaudeRun = async () => { throw new Error("spawn failed"); };
    const r = await updateClaude({ claudeBin: [join(home.home, "x")], before: "2.1.331", run: boom });
    expect(r).toMatchObject({ ok: false, message: `Could not run claude update (${join(home.home, "x")}): spawn failed` });
  });
});

describe("host claude version", () => {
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
