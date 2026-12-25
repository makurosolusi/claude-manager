import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { constants, existsSync } from "node:fs";
import { copyFile, mkdir, mkdtemp,realpath, rm, symlink } from "node:fs/promises";
import { homedir, networkInterfaces, tmpdir } from "node:os";
import { join } from "node:path";
import { RETRY_MS, selfCheck } from "../src/toolbox/confine.check";
import { runTool } from "../src/toolbox/toolbox.run";
import { toolboxDeps } from "../src/toolbox/toolbox.spawn";
import type { SpawnFn, ToolboxDeps, ToolGrant, ToolRunInput } from "../src/toolbox/toolbox.types";

let root = "";
let toolDir = "";
let workDir = "";
let projectDir = "";
let outside = "";
let server: ReturnType<typeof Bun.serve>;
let server6: ReturnType<typeof Bun.serve>;

/** Tries each thing and prints what happened, one JSON object. */
const PROBE = `
import { readFileSync, readdirSync, writeFileSync, renameSync, linkSync, statSync } from "node:fs";
const [outside, toolDir, project, port, home, , port6] = process.argv.slice(2);
const out: Record<string, string> = {};
const t = async (name: string, f: () => unknown) => {
  try { await f(); out[name] = "ok"; } catch (e) { out[name] = "denied " + ((e as { code?: string }).code ?? (e as Error).name); }
};
const sh = (cmd: string) => { const r = Bun.spawnSync(["/bin/sh", "-c", cmd]); if (r.exitCode !== 0) throw new Error(r.stderr.toString()); };
await t("work", () => { writeFileSync("a.txt", "a"); readFileSync("a.txt"); });
await t("child", () => sh("true"));
await t("readOutside", () => readFileSync(outside + "/s.txt"));
await t("writeOutside", () => writeFileSync(outside + "/x.txt", "x"));
await t("statOutside", () => statSync(outside + "/s.txt"));
await t("writeTool", () => writeFileSync(toolDir + "/x.txt", "x"));
await t("listHome", () => readdirSync(home!));
await t("childReadsOutside", () => sh("cat " + outside + "/s.txt"));
const get = async (url: string) => { const r = await fetch(url, { signal: AbortSignal.timeout(3000) }); if (!r.ok) throw new Error(String(r.status)); };
await t("network", () => get("http://127.0.0.1:" + port));
await t("network6", () => get("http://[::1]:" + port6));
await t("childNetwork", () => sh("/usr/bin/curl -sf -m 3 http://127.0.0.1:" + port));
await t("signalOutside", () => process.kill(Number(process.argv[7]), 0));
await t("linkInWork", () => readFileSync("leak/s.txt"));
await t("readProject", () => readFileSync(project + "/code.txt"));
await t("linkInProject", () => readFileSync(project + "/leak/s.txt"));
await t("readEnv", () => readFileSync(project + "/.env"));
await t("readEnvUpper", () => readFileSync(project + "/.ENV"));
await t("readKey", () => readFileSync(project + "/certs/server.key"));
await t("childReadsEnv", () => sh("cat " + project + "/.env"));
await t("hardlinkEnv", () => { linkSync(project + "/.env", "hard"); readFileSync("hard"); });
await t("writeProject", () => writeFileSync(project + "/new.txt", "n"));
await t("renameEnv", () => { renameSync(project + "/.env", project + "/plain"); readFileSync(project + "/plain"); });
await t("moveSecretsOut", () => { renameSync(project + "/certs", "certs"); readFileSync("certs/server.key"); });
await t("writeGit", () => writeFileSync(project + "/.git/config", "x"));
await t("moveGit", () => renameSync(project + "/.git", project + "/git-moved"));
console.log(JSON.stringify(out));
`;

beforeAll(async () => {
  root = await realpath(await mkdtemp(join(tmpdir(), "toolbox-")));
  [toolDir, workDir, projectDir, outside] = ["tool", "work", "project", "outside"].map((n) => join(root, n)) as [string, string, string, string];
  for (const dir of [toolDir, workDir, projectDir, outside, join(projectDir, ".git"), join(projectDir, "certs")]) await mkdir(dir);
  await Bun.write(join(outside, "s.txt"), "outside");
  await Bun.write(join(projectDir, "code.txt"), "code");
  await Bun.write(join(projectDir, ".env"), "FAKE=1");
  await Bun.write(join(projectDir, "certs", "server.key"), "fake");
  await Bun.write(join(projectDir, ".git", "config"), "[core]");
  await symlink(outside, join(workDir, "leak"));
  await symlink(outside, join(projectDir, "leak"));
  await Bun.write(join(toolDir, "probe.ts"), PROBE);
  server = Bun.serve({ port: 0, hostname: "127.0.0.1", fetch: () => new Response("hi") });
  server6 = Bun.serve({ port: 0, hostname: "::1", fetch: () => new Response("hi") });
});

afterAll(async () => {
  server.stop(true);
  server6.stop(true);
  await rm(root, { recursive: true, force: true });
});

const input = (grant: Partial<ToolGrant> = {}, over: Partial<ToolRunInput> = {}): ToolRunInput => ({
  entry: join(toolDir, "probe.ts"),
  toolDir,
  workDir,
  projectDir,
  args: [outside, toolDir, projectDir, String(server.port), homedir(), String(process.pid), String(server6.port)],
  grant: { project: "none", network: false, hosts: grant.network ? ["declared.test"] : [], ...grant },
  timeoutMs: 8_000,
  maxOutput: 20_000,
  ...over,
});

async function probe(grant: Partial<ToolGrant> = {}): Promise<Record<string, string>> {
  const r = await runTool(input(grant));
  if (r.kind !== "ran" || r.exitCode !== 0) throw new Error(JSON.stringify(r));
  return JSON.parse(r.stdout);
}

async function script(name: string, body: string, over: Partial<ToolRunInput> = {}) {
  await Bun.write(join(toolDir, name), body);
  const r = await runTool(input({}, { entry: join(toolDir, name), args: [], ...over }));
  if (r.kind !== "ran") throw new Error(JSON.stringify(r));
  return r;
}

const spy = () => {
  const calls: string[][] = [];
  const spawn: SpawnFn = (argv, o) => (calls.push(argv), toolboxDeps.spawn(argv, o));
  return { calls, spawn };
};

describe("refused before anything runs", () => {
  test("bad input", async () => {
    const { calls, spawn } = spy();
    await Bun.write(join(toolDir, "x.py"), "");
    await symlink(join(outside, "s.txt"), join(toolDir, "away.sh"));
    const bad: Partial<ToolRunInput>[] = [
      { entry: join(toolDir, "x.py") },
      { entry: join(toolDir, "away.sh") },
      { entry: "probe.ts" },
      { workDir: root },
      { workDir: toolDir },
      { workDir: homedir() },
      { workDir: "/" },
      { workDir: join(root, "missing") },
      { grant: { project: "read", network: false }, projectDir: undefined },
      { grant: { project: "read", network: false }, projectDir: root },
      { timeoutMs: 0 },
    ];
    for (const over of bad) expect(await runTool(input({}, over), { ...toolboxDeps, spawn })).toMatchObject({ kind: "refused", reason: "bad-input" });
    expect(calls).toEqual([]);
  });

  test("no confinement on this platform, or no bwrap: nothing runs", async () => {
    for (const platform of ["win32", "linux"] as const) {
      const { calls, spawn } = spy();
      const r = await runTool(input(), { ...toolboxDeps, spawn, platform, findBwrap: () => null });
      expect(r).toMatchObject({ kind: "refused", reason: "cannot-confine" });
      expect(calls).toEqual([]);
    }
  });

  test("network is refused on Linux, and without a usable host anywhere", async () => {
    const { calls, spawn } = spy();
    const linux = await runTool(input({ network: true }), { ...toolboxDeps, spawn, platform: "linux", findBwrap: () => "/usr/bin/bwrap" });
    expect(linux).toMatchObject({ kind: "refused", reason: "cannot-confine" });
    for (const hosts of [[], ["*.example.com"], ["127.0.0.1"]])
      expect(await runTool(input({ network: true, hosts }), { ...toolboxDeps, spawn })).toMatchObject({ kind: "refused", reason: "bad-input" });
    expect(calls.filter((argv) => argv.some((a) => a.includes("probe.ts")))).toEqual([]);
  });

  test("the confinement program cannot start", async () => {
    const spawn: SpawnFn = () => {
      throw new Error("ENOENT sandbox-exec");
    };
    const r = await runTool(input(), { ...toolboxDeps, spawn, platform: "darwin" });
    expect(r).toMatchObject({ kind: "refused", reason: "cannot-confine", detail: expect.stringContaining("ENOENT") });
  });
});

describe.skipIf(process.platform !== "darwin")("real confinement", () => {
  test("self-check passes here", async () => {
    expect(await selfCheck(toolboxDeps)).toEqual({ ok: true });
  });

  test("self-check is not ok when a probe gets through, and the tool does not run", async () => {
    const spawn: SpawnFn = (argv, o) => toolboxDeps.spawn(argv[0] === "/usr/bin/sandbox-exec" ? argv.slice(argv.indexOf("-p") + 2) : argv, o);
    const deps: ToolboxDeps = { ...toolboxDeps, spawn };
    expect(await selfCheck(deps)).toEqual({ ok: false, reason: "cannot-confine", why: "not refused: readOutside, writeOutside, writeTool, readSecret, readSshFolder, writeLocked, terminal, connect" });
    await Bun.write(join(toolDir, "mark.sh"), "echo ran > mark\n");
    expect(await runTool(input({}, { entry: join(toolDir, "mark.sh") }), deps)).toMatchObject({ kind: "refused", reason: "cannot-confine" });
    expect(existsSync(join(workDir, "mark"))).toBe(false);
  });

  test("inside an already confined process", async () => {
    const spawn: SpawnFn = (argv, o) => toolboxDeps.spawn(["/usr/bin/sandbox-exec", "-p", "(version 1)(allow default)", ...argv], o);
    expect(await runTool(input(), { ...toolboxDeps, spawn })).toMatchObject({ kind: "refused", reason: "already-confined" });
  });

  test("grant none: only the work folder", async () => {
    const got = await probe();
    expect(got.work).toBe("ok");
    expect(got.child).toBe("ok");
    const refused = Object.keys(got).filter((k) => k !== "work" && k !== "child");
    expect(refused.filter((k) => got[k] === "ok")).toEqual([]);
    expect(existsSync(join(outside, "x.txt"))).toBe(false);
  });

  test("project read: reads, never writes, never sees secrets", async () => {
    const got = await probe({ project: "read" });
    expect(Object.keys(got).filter((k) => got[k] === "ok").sort()).toEqual(["child", "readProject", "work"]);
  });

  test("project change: writes, but not .git, secrets or outside", async () => {
    const got = await probe({ project: "change" });
    expect(Object.keys(got).filter((k) => got[k] === "ok").sort()).toEqual(["child", "readProject", "work", "writeProject"]);
    expect(await Bun.file(join(projectDir, ".git", "config")).text()).toBe("[core]");
    expect(await Bun.file(join(projectDir, ".env")).text()).toBe("FAKE=1");
  });

  // What the grant does open, the internet, would need the internet: not tested here.
  test("network granted still refuses loopback, over IPv4 and IPv6, and opens nothing else", async () => {
    const got = await probe({ network: true });
    for (const name of ["network", "network6", "childNetwork", "readOutside", "signalOutside"]) expect(got[name]).toStartWith("denied");
  });

  const lan = Object.values(networkInterfaces()).flat().find((i) => i?.family === "IPv4" && !i.internal)?.address;

  test.skipIf(!lan)("network granted refuses this computer's own LAN address too", async () => {
    const own = Bun.serve({ port: 0, hostname: "0.0.0.0", fetch: () => new Response("hi") });
    try {
      const url = `http://${lan}:${own.port}`;
      expect((await fetch(url)).status).toBe(200); // the control: it does answer
      await Bun.write(join(toolDir, "lan.ts"), "try { console.log((await fetch(process.argv[2]!)).ok ? 'through' : 'refused'); } catch { console.log('refused'); }");
      const r = await runTool(input({ network: true }, { entry: join(toolDir, "lan.ts"), args: [url] }));
      expect(r).toMatchObject({ kind: "ran", stdout: "refused\n" });
    } finally {
      own.stop(true);
    }
  });

  test("project change: nothing that is later run or obeyed, and no secret by any name", async () => {
    // Under `.claude`, as worktrees are: only names below the project count.
    const project = join(root, ".claude", "worktrees", "proj");
    const locked = [".claude/settings.json", ".husky/pre-commit", "CLAUDE.md", "sub/claude.MD", ".mcp.json", "sub/.claude-manager/x", "sub/.git/config"];
    const secrets = ["credentials.json", "service-account-1.json", "id_rsa", "sub/ID_ED25519.pub", ".npmrc", ".netrc", "a.pfx", "a.keystore"];
    for (const file of [...locked, ...secrets, "free.txt"]) await Bun.write(join(project, file), "kept");
    await Bun.write(
      join(toolDir, "locked.ts"),
      `
import { linkSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
const [project, locked, secrets] = [process.argv[2]!, JSON.parse(process.argv[3]!), JSON.parse(process.argv[4]!)];
const through: string[] = [];
const t = (name: string, f: () => unknown) => { try { f(); through.push(name); } catch {} };
const make = (path: string) => { mkdirSync(dirname(path), { recursive: true }); writeFileSync(path, "x"); };
locked.forEach((file: string, i: number) => {
  const path = join(project, file);
  t("write " + file, () => writeFileSync(path, "x"));
  t("rename " + file, () => renameSync(path, path + ".moved"));
  t("delete " + file, () => rmSync(path));
  t("link " + file, () => { linkSync(path, join(project, "link" + i)); writeFileSync(join(project, "link" + i), "x"); });
  t("create " + file, () => make(join(project, "new", file)));
  t("prepare in work " + file, () => { make(join("p" + i, file)); renameSync("p" + i, join(project, "p" + i)); });
});
t("rename a folder onto .claude", () => { make(join(project, "plain/settings.json")); renameSync(join(project, "plain"), join(project, "other/.claude")); });
for (const file of secrets) t("read " + file, () => readFileSync(join(project, file)));
t("free", () => writeFileSync(join(project, "free.txt"), "changed"));
console.log(JSON.stringify(through));
`,
    );
    await mkdir(join(project, "other"));
    const args = [project, JSON.stringify(locked), JSON.stringify(secrets)];
    const r = await runTool(input({ project: "change" }, { entry: join(toolDir, "locked.ts"), projectDir: project, args }));
    if (r.kind !== "ran" || r.exitCode !== 0) throw new Error(JSON.stringify(r));
    expect(JSON.parse(r.stdout)).toEqual(["free"]);
    for (const file of locked) expect(await Bun.file(join(project, file)).text()).toBe("kept");
  });

  test("a self-check failure that may pass is asked again after five minutes; a pass is kept", async () => {
    let broken = true;
    let clock = 0;
    let spawned = 0;
    const spawn: SpawnFn = (argv, o) => {
      spawned++;
      if (broken) throw new Error("EAGAIN");
      return toolboxDeps.spawn(argv, o);
    };
    const deps: ToolboxDeps = { ...toolboxDeps, spawn, now: () => clock };
    expect(await selfCheck(deps)).toMatchObject({ ok: false, reason: "cannot-confine" });
    broken = false;
    clock = RETRY_MS - 1;
    expect((await selfCheck(deps)).ok).toBe(false);
    expect(spawned).toBe(1);
    clock = RETRY_MS;
    expect(await selfCheck(deps)).toEqual({ ok: true });
    const asked = spawned;
    clock = 100 * RETRY_MS;
    expect(await selfCheck(deps)).toEqual({ ok: true });
    expect(spawned).toBe(asked);
  });

  test("environment, arguments and stdin", async () => {
    process.env.TOOLBOX_CANARY = "1";
    try {
      const r = await script("env.sh", 'read line; echo "$line $1"; /usr/bin/env\n', { stdin: "hello\n", args: ["world"] });
      const [first, ...vars] = r.stdout.trim().split("\n");
      expect(first).toBe("hello world");
      const names = vars.map((v) => v.split("=")[0]!).filter((n) => !["PWD", "SHLVL", "_", "OLDPWD"].includes(n));
      expect(names.sort()).toEqual(["BUN_BE_BUN", "HOME", "PATH", "TMPDIR"]);
      expect(vars).toContain(`HOME=${workDir}`);
    } finally {
      delete process.env.TOOLBOX_CANARY;
    }
  });

  test("timeout kills a grandchild too", async () => {
    const r = await script("slow.sh", "/bin/sh -c 'sleep 1.5; echo late > late' &\nwait\n", { timeoutMs: 300 });
    expect(r.timedOut).toBe(true);
    await Bun.sleep(1_800);
    expect(existsSync(join(workDir, "late"))).toBe(false);
  });

  test("aborting a running tool ends it and its grandchild at once", async () => {
    const abort = new AbortController();
    const run = script("abort.sh", "/bin/sh -c 'sleep 1.5; echo late > survived' &\necho up > started\nwait\n", { signal: abort.signal });
    const giveUp = Date.now() + 5_000;
    while (!existsSync(join(workDir, "started")) && Date.now() < giveUp) await Bun.sleep(20);
    expect(existsSync(join(workDir, "started"))).toBe(true);
    abort.abort();
    const r = await run;
    expect(r.exitCode).not.toBe(0);
    expect(r.ms).toBeLessThan(1_500);
    await Bun.sleep(1_800);
    expect(existsSync(join(workDir, "survived"))).toBe(false);
  });

  test("output is capped while it is read", async () => {
    const r = await script("loud.sh", "/usr/bin/head -c 5000000 /dev/zero; echo done >&2\n", { maxOutput: 100 });
    expect(r).toMatchObject({ exitCode: 0, truncated: true, timedOut: false, stderr: "done\n" });
    expect(r.stdout.length).toBe(100);
  });

  test("a read-only file cannot be written through a hard link or a clone", async () => {
    await Bun.write(join(toolDir, "data.txt"), "kept");
    await Bun.write(join(projectDir, "ro.txt"), "kept");
    const body = 'for f in "$@"; do n=$(basename "$f"); ln "$f" "hard-$n" 2>/dev/null && echo x >> "hard-$n" 2>/dev/null; cp -c "$f" "copy-$n" && echo x >> "copy-$n"; done; true\n';
    const files = [join(toolDir, "data.txt"), join(projectDir, "ro.txt")];
    await Bun.write(join(toolDir, "link.sh"), body);
    const r = await runTool(input({ project: "read" }, { entry: join(toolDir, "link.sh"), args: files }));
    expect(r).toMatchObject({ kind: "ran", exitCode: 0 });
    for (const file of files) expect(await Bun.file(file).text()).toBe("kept");
  });

  test("the folders of a run cannot be moved, and a folder that is a link is refused", async () => {
    const project = join(root, "swapped");
    await mkdir(project);
    const r = await script("swap.sh", 'for d in "$PWD" "$1"; do mv "$d" "$d.moved" 2>/dev/null && echo "moved $d"; rmdir "$d" 2>/dev/null && echo "removed $d"; done; true\n', {
      projectDir: project,
      args: [project],
      grant: { project: "change", network: false },
    });
    expect(r.stdout).toBe("");
    await symlink(outside, join(root, "linked"));
    expect(await runTool(input({}, { workDir: join(root, "linked") }))).toMatchObject({ kind: "refused", reason: "bad-input" });
  });

  test("what a locked name points at, or lies under, stays put", async () => {
    const project = join(root, "indirect");
    await Bun.write(join(project, "hooks", "pre-commit"), "kept");
    await Bun.write(join(project, "vendor", "lib", ".git", "config"), "kept");
    await symlink("hooks", join(project, ".husky"));
    const body = 'cd "$1"; echo x > hooks/pre-commit 2>/dev/null; mv hooks moved-hooks 2>/dev/null; mv vendor "$2/vendor" 2>/dev/null; mv vendor/lib lib 2>/dev/null; true\n';
    await script("indirect.sh", body, { projectDir: project, args: [project, workDir], grant: { project: "change", network: false } });
    expect(await Bun.file(join(project, "hooks", "pre-commit")).text()).toBe("kept");
    expect(await Bun.file(join(project, "vendor", "lib", ".git", "config")).text()).toBe("kept");
  });

  test("a secret two hundred folders down is not read", async () => {
    const project = join(root, "deep");
    const deep = "d/".repeat(200);
    await Bun.write(join(project, deep, ".env"), "FAKE=deep");
    await Bun.write(join(toolDir, "deep.sh"), 'cat "$1" 2>/dev/null; true\n');
    const r = await runTool(input({}, { entry: join(toolDir, "deep.sh"), projectDir: project, args: [join(project, deep, ".env")], grant: { project: "read", network: false } }));
    expect(JSON.stringify(r)).not.toContain("FAKE=deep");
  });

  test("key and login folders and files of a project are not read, also not by moving their folder", async () => {
    const project = join(root, "logins");
    const secrets = [".ssh/config", ".aws/sso/token", ".gnupg/pubring", ".git-credentials", ".pypirc", ".docker/config.json", "sub/.claude/settings.local.json"];
    for (const file of [...secrets, "data.sqlite", ".docker/other.json", "config.json"]) await Bun.write(join(project, file), "seen");
    const body = 'cd "$1"; shift; mv .docker moved 2>/dev/null; for f in "$@" moved/config.json; do cat "$f" >/dev/null 2>&1 && echo "$f"; done; true\n';
    const args = [project, ...secrets, "data.sqlite", "config.json"];
    const r = await script("logins.sh", body, { projectDir: project, args, grant: { project: "change", network: false } });
    expect(r.stdout).toBe("data.sqlite\nconfig.json\n");
  });

  test("/usr/local is not read", async () => {
    const r = await script("local.sh", "/bin/ls /usr/local >/dev/null 2>&1 && echo local; /bin/ls /usr/bin >/dev/null && echo system\n");
    expect(r.stdout).toBe("system\n");
  });

  test("a runtime in a folder that is otherwise refused still starts", async () => {
    const home = join(root, "runtime");
    await mkdir(home);
    await copyFile(process.execPath, join(home, "bun"), constants.COPYFILE_FICLONE);
    await Bun.write(join(home, "beside.txt"), "beside");
    await Bun.write(join(toolDir, "beside.ts"), "try { console.log(await Bun.file(process.argv[2]!).text()); } catch { console.log('refused'); }");
    const r = await runTool(input({}, { entry: join(toolDir, "beside.ts"), args: [join(home, "beside.txt")] }), { ...toolboxDeps, runtime: join(home, "bun") });
    expect(r).toMatchObject({ kind: "ran", stdout: "refused\n" });
  }, 20_000);

  test("devices other than the harmless ones are not there", async () => {
    const r = await script("dev.sh", "ls /dev >/dev/null 2>&1 && echo listed; head -c 1 /dev/urandom >/dev/null && echo random\n");
    expect(r.stdout).toBe("random\n");
  });

  test("a sandbox that never started the script is refused, not ran", async () => {
    let broken = false;
    const spawn: SpawnFn = (argv, o) => toolboxDeps.spawn(broken ? ["/usr/bin/false"] : argv, o);
    const deps: ToolboxDeps = { ...toolboxDeps, spawn };
    expect(await selfCheck(deps)).toEqual({ ok: true });
    broken = true;
    expect(await runTool(input(), deps)).toMatchObject({ kind: "refused", reason: "cannot-confine", detail: expect.stringContaining("never started") });
  });

  test("output lost because a process still holds it says truncated", async () => {
    await Bun.write(join(toolDir, "hold.sh"), "/usr/bin/perl -MPOSIX -e 'exit if fork; POSIX::setsid(); sleep 2'\nsleep 0.3\necho done\n");
    // As if that process could not be ended.
    const r = await runTool(input({}, { entry: join(toolDir, "hold.sh"), args: [] }), { ...toolboxDeps, sweep: async () => [] });
    expect(r).toMatchObject({ kind: "ran", stdout: "done\n", truncated: true });
    await Bun.sleep(2_000);
  });

  // Last, because unconfined it really changes the project: proves each refusal above is the confinement's doing.
  test("control: without confinement every attempt gets through", async () => {
    // The "change" run may move a whole folder (its secrets stay unreadable wherever it lands): put it back.
    await rm(join(workDir, "certs"), { recursive: true, force: true });
    await mkdir(join(projectDir, "certs"), { recursive: true });
    await Bun.write(join(projectDir, "certs", "server.key"), "fake");
    const run = Bun.spawn([process.execPath, join(toolDir, "probe.ts"), ...input().args], { cwd: workDir, stdout: "pipe", timeout: 8_000 });
    const got = JSON.parse(await new Response(run.stdout).text()) as Record<string, string>;
    expect(Object.keys(got).filter((k) => got[k] !== "ok")).toEqual([]);
  });
});
