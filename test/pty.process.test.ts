import { describe, expect, test } from "bun:test";
import { join } from "node:path";
import { CliError } from "../src/cli.error.ts";
import { chatArgv } from "../src/host/chat.argv.ts";
import { ptyArgv } from "../src/host/pty.argv.ts";
import { markerText, PTY_SCROLLBACK_BYTES, PtyProcess, stripAnsi, type PtyStopTimeouts } from "../src/host/pty.process.ts";

const FAKE = join(import.meta.dir, "fixtures", "fake-tui.ts");
const SID = "11111111-2222-4333-8444-555555555555"; // test-only
const dec = new TextDecoder();

/** Spawns `cmd` (default: the fake TUI) on a PTY and collects its output as text. */
function start(env: Record<string, string> = {}, cmd = ["bun", FAKE], stopTimeouts?: Partial<PtyStopTimeouts>, markerWindowMs?: number) {
  const p = PtyProcess.spawn(cmd, { cwd: import.meta.dir, env: { PATH: process.env.PATH ?? "", ...env }, cols: 100, rows: 30, stopTimeouts, markerWindowMs });
  let text = "";
  p.onData((d) => (text += dec.decode(d, { stream: true })));
  const until = async (re: RegExp, ms = 5000): Promise<RegExpMatchArray> => {
    const deadline = Date.now() + ms;
    for (;;) {
      const m = text.match(re);
      if (m) return m;
      if (Date.now() > deadline) throw new Error(`no ${re} within ${ms} ms; output ${JSON.stringify(text.slice(-400))}`);
      await Bun.sleep(10);
    }
  };
  return { p, until, text: () => text };
}

describe.skipIf(process.platform === "win32")("PtyProcess", () => {
  test("starts at the given size and a resize reaches the child", async () => {
    const { p, until } = start();
    await until(/SIZE 100 30/);
    p.resize(120, 40);
    await until(/SIZE 120 40/);
    expect(p.snapshot()).toMatchObject({ cols: 120, rows: 40 });
    await p.stop();
  });

  test("raw bytes pass through unchanged, bracketed paste included", async () => {
    const { p, until, text } = start();
    await until(/SIZE 100 30/);
    const input = "\x1b[200~a\nb\x7f\x1b[201~\x1d\r";
    p.write(input);
    const want = Buffer.from(input).toString("hex");
    const deadline = Date.now() + 5000;
    const echoed = () => [...text().matchAll(/IN ([0-9a-f]+)/g)].map((m) => m[1]).join("");
    while (echoed().length < want.length && Date.now() < deadline) await Bun.sleep(10);
    expect(echoed()).toBe(want);
    await p.stop();
  });

  test("Ctrl-C twice exits 0; stop() reports stopped", async () => {
    const { p, until } = start();
    await until(/SIZE/);
    const exit = await p.stop();
    expect(exit).toMatchObject({ code: 0, signal: null, reason: "stopped" });
    expect(await p.stop()).toBe(exit); // idempotent
    expect(p.write("x")).toBe(false);
    let late: unknown;
    p.onExit((e) => (late = e));
    await Bun.sleep(0);
    expect(late).toBe(exit);
  });

  test("the stop escalates to SIGKILL for a child that ignores Ctrl-C and signals", async () => {
    const { p, until } = start({ FAKE_TUI_STUBBORN: "1" }, ["bun", FAKE], { ctrlCGapMs: 50, sigtermAfterMs: 300, sigkillAfterMs: 300 });
    await until(/SIZE/);
    const t0 = Date.now();
    const exit = await p.stop();
    expect(exit.signal).toBe("SIGKILL");
    expect(exit.reason).toBe("stopped");
    expect(Date.now() - t0).toBeGreaterThanOrEqual(600);
  });

  test("SIGHUP exit is a crash with code 129", async () => {
    const { p, until } = start();
    await until(/SIZE/);
    process.kill(p.pid, "SIGHUP");
    expect(await p.exited).toMatchObject({ code: 129, reason: "crash" });
  });

  test("the scrollback ring keeps the newest 256 KiB", async () => {
    const script = "process.stdout.write(Buffer.alloc(300000, 97)); process.stdout.write('TAILEND')";
    const { p } = start({}, ["bun", "-e", script]);
    await p.exited;
    const { data } = p.snapshot();
    expect(data.byteLength).toBe(PTY_SCROLLBACK_BYTES);
    expect(dec.decode(data.subarray(-7))).toBe("TAILEND");
    expect(data[0]).toBe(97);
  });

  test("a missing transcript classifies as missing-transcript", async () => {
    const { p } = start({ FAKE_TUI_MISSING: "1" });
    const exit = await p.exited;
    expect(exit.code).toBe(1);
    expect(exit.reason).toBe("missing-transcript");
    expect(exit.stderrTail).toContain("No conversation found with session ID: x");
  });

  test("a marker in later screen text is the conversation (exit code decides); as the last line it still counts", async () => {
    const late = (after: string) => `console.log("frame"); setTimeout(() => { console.log("No conversation found with session ID: q"); ${after} process.exit(1); }, 200)`;
    const quoted = start({}, ["bun", "-e", late('console.log("more");')], undefined, 50);
    expect(await quoted.p.exited).toMatchObject({ code: 1, reason: "crash" });
    const last = start({}, ["bun", "-e", late("")], undefined, 50);
    expect((await last.p.exited).reason).toBe("missing-transcript");
    const early = start({}, ["bun", "-e", late('console.log("more");')]); // inside the default window
    expect((await early.p.exited).reason).toBe("missing-transcript");
  });

  test("1 MiB of input arrives without loss through the drain queue", async () => {
    const n = 1024 * 1024;
    const buf = new Uint8Array(n);
    let sum = 0;
    for (let i = 0; i < n; i++) sum = (sum + (buf[i] = (i * 31 + 7) & 0xff)) >>> 0;
    const { p, until } = start({ FAKE_TUI_SINK: String(n) });
    await until(/SIZE/); // raw mode is on (cooked input drops bytes, spike S8)
    expect(p.write(buf)).toBe(true);
    const m = await until(/GOT (\d+) (\d+)/, 15_000);
    expect(Number(m[1])).toBe(n);
    expect(Number(m[2])).toBe(sum);
    process.kill(p.pid, "SIGKILL");
    await p.exited;
  }, 20_000);
});

describe("stripAnsi", () => {
  test("removes CSI, OSC and control bytes", () => {
    expect(stripAnsi("\x1b]0;title\x07\x1b[1mHi\x1b[0m\x07!")).toBe(" Hi !");
  });

  test("markerText = the early output plus the last non-blank line", () => {
    expect(markerText("boot", "a\nb  \n\n  \n")).toBe("boot\nb");
    expect(markerText("", "")).toBe("\n");
  });
});

describe("ptyArgv", () => {
  test("new session: interactive flags only", () => {
    const argv = ptyArgv({ id: SID, mode: "new", agent: "mgr", model: "haiku", mcpConfig: "{}", settingsJson: "{\"a\":1}", addDirs: ["/a", "/b"] });
    expect(argv).toEqual(["--session-id", SID, "--agent", "mgr", "--model", "haiku", "--mcp-config", "{}", "--settings", "{\"a\":1}", "--add-dir", "/a", "--add-dir", "/b"]);
    for (const f of ["-p", "--permission-prompt-tool", "--input-format", "--output-format"]) expect(argv).not.toContain(f);
  });

  test("resume uses --resume and omits unset options", () => {
    expect(ptyArgv({ id: SID, mode: "new", agent: "mgr", permissionMode: "plan" }).slice(4, 6)).toEqual(["--permission-mode", "plan"]);
    // No mode given: no flag, so Claude Code's own settings decide.
    expect(ptyArgv({ id: SID, mode: "resume", agent: "mgr" })).toEqual(["--resume", SID, "--agent", "mgr"]);
  });

  test("rejects a non-UUID id and flag-like agent or model", () => {
    expect(() => ptyArgv({ id: "latest", mode: "resume", agent: "mgr" })).toThrow(CliError);
    expect(() => ptyArgv({ id: SID, mode: "new", agent: "--evil" })).toThrow(/invalid agent/);
    expect(() => ptyArgv({ id: SID, mode: "new", agent: "mgr", model: "a b" })).toThrow(/invalid model/);
  });

  test("--plugin-dir only when pluginDir is given", () => {
    expect(ptyArgv({ id: SID, mode: "new", agent: "mgr" })).not.toContain("--plugin-dir");
    expect(ptyArgv({ id: SID, mode: "resume", agent: "mgr", pluginDir: "/m/claude-manager" }).slice(-2)).toEqual(["--plugin-dir", "/m/claude-manager"]);
    expect(() => ptyArgv({ id: SID, mode: "new", agent: "mgr", pluginDir: "-x" })).toThrow(/invalid plugin dir/);
  });
});

describe("plain Claude agent", () => {
  test("the 'claude' agent starts the CLI with no --agent, in chat and in terminal argv", () => {
    const id = "11111111-2222-4333-8444-555555555555"; // test-only
    expect(chatArgv({ id, mode: "new", agent: "claude" })).not.toContain("--agent");
    expect(ptyArgv({ id, mode: "new", agent: "claude" })).not.toContain("--agent");
    expect(chatArgv({ id, mode: "new", agent: "manager" })).toContain("--agent");
  });
});
