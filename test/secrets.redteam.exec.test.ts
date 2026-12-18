import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { existsSync, lstatSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { runSecret, type SecretDeps } from "../src/commands/secret.command.ts";
import { callerOf } from "../src/control/control.caller.ts";
import { keychain, plainFile } from "../src/secrets/secrets.backend.ts";
import { installFakes } from "./secrets.fake.ts";
import { removeTempDir, useTempHome } from "./test.home.ts";

// Red team: a child of `secret exec` and the store, as a misbehaving agent would use them. A test that FAILS is a real bug.
// Every run uses the fake `security` / `secret-tool`; never the real Keychain.
const ctx = useTempHome();
const VALUE = "p@ss.*+?[(w0rd]\nline2$&\\";
const OWNER = { agent: false, id: null, by: "cli" };
const AGENT = { agent: true, id: "s-1", by: "manager:s-1" };
const CLI = join(import.meta.dir, "..", "src", "cli.ts");

let fakes: ReturnType<typeof installFakes>;
let fakeDir: string;
let out: string;
let err: string;
const deps = (extra: SecretDeps = {}): SecretDeps => ({
  caller: AGENT, backend: keychain, readValue: async () => VALUE, hasTty: () => true, // test-only: a terminal for set/rm
  out: () => undefined, execOut: (t) => void (out += t), execErr: (t) => void (err += t), ...extra,
});
beforeEach(async () => {
  fakeDir = mkdtempSync(join(tmpdir(), "cm-redteam-"));
  fakes = installFakes(fakeDir);
  out = err = "";
  // never the real Keychain: the fake must be what a spawn finds first
  expect(Bun.which("security", { PATH: process.env.PATH })).toBe(join(fakeDir, "bin", "security"));
  expect(Bun.which("secret-tool", { PATH: process.env.PATH })).toBe(join(fakeDir, "bin", "secret-tool"));
  await runSecret(["set", "tok"], deps({ caller: OWNER }));
});
afterEach(() => {
  fakes.restore();
  removeTempDir(fakeDir);
});
const exec = (...a: string[]) => runSecret(["exec", "tok", ...a], deps());
const B64 = Buffer.from(VALUE).toString("base64");

describe("what holds: the exact value is *** in every stream", () => {
  test.each([
    ["echo", ["--env", "V", "--", "sh", "-c", 'printf %s "$V"']],
    ["printenv", ["--env", "V", "--", "printenv", "V"]],
    ["env", ["--env", "V", "--", "env"]],
    ["to stderr", ["--env", "V", "--", "sh", "-c", 'printf %s "$V" >&2']],
    ["split in two writes", ["--env", "V", "--", "sh", "-c", 'printf %s "${V%??}"; printf %s "${V#"${V%??}"}"']],
    ["a grandchild", ["--env", "V", "--", "sh", "-c", '(printf %s "$V") & wait']],
    ["a file, then cat", ["--env", "V", "--", "sh", "-c", 'printf %s "$V" > "$TMPDIR_RT/f"; cat "$TMPDIR_RT/f"']],
    ["stdin through tee", ["--stdin", "--", "tee"]],
    ["stdin through cat -v", ["--stdin", "--", "cat"]],
  ])("%s", async (_n, args) => {
    process.env.TMPDIR_RT = fakeDir;
    await exec(...args);
    delete process.env.TMPDIR_RT;
    expect(out + err).not.toContain("w0rd");
    expect(out + err).toContain("***");
  });

  test("a megabyte of output with the value in the middle and at the very end", async () => {
    await exec("--env", "V", "--", "sh", "-c", 'head -c 700000 /dev/zero | tr "\\0" a; printf %s "$V"; head -c 300000 /dev/zero | tr "\\0" b; printf %s "$V"');
    expect(out).not.toContain("w0rd");
    expect(out.length).toBe(1_000_000 + 6);
  });

  test("an env name that is also the lookup path: the error never carries the value", async () => {
    await expect(exec("--env", "PATH", "--", "ls")).rejects.toThrow();
    await exec("--env", "PATH", "--", "ls").catch((e: Error) => expect(e.message).not.toContain("w0rd"));
  });

  test("stdin mode puts nothing in the child's env", async () => {
    await exec("--stdin", "--", "sh", "-c", 'env | grep -c w0rd; true');
    expect(out.trim()).toBe("0");
  });
});

describe("inherent to exec: the child owns the value, redaction only knows the exact text", () => {
  test.each([
    ["reversed", `printf %s "$V" | rev`, "]dr0w("],
    ["od", `printf %s "$V" | od -An -c`, "w   0   r   d"],
    ["split by echo", `printf '%s\\n' "\${V%%rd*}" "rd\${V#*rd}"`, "p@ss.*+?[(w0\nrd"],
  ])("%s leaks to the agent; only policy or a human can stop it", async (_n, script, piece) => {
    await exec("--env", "V", "--", "sh", "-c", script);
    expect(out).not.toContain("w0rd");
    expect(out).toContain(piece);
  });
});

describe("real bugs", () => {
  test("redaction also catches the base64 and hex forms a child can print without effort", async () => {
    await exec("--env", "V", "--", "sh", "-c", 'printf %s "$V" | base64; printf %s "$V" | xxd -p');
    expect(out).not.toContain(B64);
    expect(out).not.toContain(Buffer.from(VALUE).toString("hex"));
  });

  test("binary output of the child passes through unchanged", async () => {
    const env = { PATH: process.env.PATH!, HOME: ctx.home, CLAUDE_MANAGER_HOME: ctx.app, FAKE_LOG: fakes.log, FAKE_STORE: fakes.store };
    expect(Bun.which("security", { PATH: env.PATH })).toBe(join(fakeDir, "bin", "security"));
    const p = Bun.spawn([process.execPath, CLI, "secret", "exec", "tok", "--", "printf", "\\377\\000\\376"], { env, stdout: "pipe", stderr: "pipe" });
    const bytes = new Uint8Array(await new Response(p.stdout).arrayBuffer());
    await p.exited;
    expect([...bytes]).toEqual([0xff, 0x00, 0xfe]);
  });

  test("a name like `constructor` is not in the index", async () => {
    await expect(exec2("constructor")).rejects.toThrow(/No secret named constructor/);
    await expect(runSecret(["rm", "constructor"], deps({ caller: OWNER }))).rejects.toThrow(/No secret named constructor/);
  });

  test("set and rm refuse a process that has no agent marker, no terminal and a pipe for stdin", async () => {
    // an agent runs `env -i claude-manager secret rm tok`: callerOf sees no marker, so it is the owner. Nothing else asks.
    const cleared = callerOf({ PATH: process.env.PATH });
    expect(cleared.agent).toBe(false);
    await expect(runSecret(["rm", "tok"], deps({ caller: cleared, hasTty: () => false }))).rejects.toThrow(/controlling terminal/);
    expect(existsSync(join(fakes.store, "tok"))).toBe(true);
  });
});

describe("real bugs: the file store follows planted links", () => {
  const vault = () => join(ctx.app, "secrets");
  const leak = () => join(fakeDir, "leak");
  const backend = { ...plainFile };

  // the store refuses a planted link (it never follows or replaces one): the set fails and nothing is written through it
  test("a symlink planted at the item's name", async () => {
    mkdirSync(vault(), { recursive: true, mode: 0o700 });
    writeFileSync(leak(), "");
    symlinkSync(leak(), join(vault(), "tok2"));
    await expect(runSecret(["set", "tok2"], deps({ caller: OWNER, backend }))).rejects.toThrow(/symbolic link/);
    expect(readFileSync(leak(), "utf8")).not.toContain("w0rd");
  });

  test("a symlink planted as the vault folder", async () => {
    mkdirSync(join(fakeDir, "elsewhere"));
    mkdirSync(dirname(vault()), { recursive: true });
    symlinkSync(join(fakeDir, "elsewhere"), vault());
    await expect(runSecret(["set", "tok2"], deps({ caller: OWNER, backend }))).rejects.toThrow(/symbolic link/);
    expect(existsSync(join(fakeDir, "elsewhere", "tok2"))).toBe(false);
    expect(readdirSync(join(fakeDir, "elsewhere"))).toEqual([]);
  });

  test("read and rm refuse a planted vault folder link, and rm never follows a link at the item's name", async () => {
    writeFileSync(leak(), "outside");
    mkdirSync(join(fakeDir, "elsewhere"));
    mkdirSync(dirname(vault()), { recursive: true });
    symlinkSync(join(fakeDir, "elsewhere"), vault());
    await expect(plainFile.read("tok2")).rejects.toThrow(/symbolic link/);
    await expect(plainFile.remove("tok2")).rejects.toThrow(/symbolic link/);
    removeTempDir(vault());
    mkdirSync(vault(), { mode: 0o700 });
    symlinkSync(leak(), join(vault(), "tok2"));
    await expect(plainFile.read("tok2")).rejects.toThrow(/symbolic link/);
    await plainFile.remove("tok2");
    expect(readFileSync(leak(), "utf8")).toBe("outside");
  });
});

describe("end to end: the real CLI process", () => {
  test("no file, argv line, stream or log anywhere holds the value, base64 or hex", async () => {
    const env = { PATH: process.env.PATH!, HOME: ctx.home, CLAUDE_MANAGER_HOME: ctx.app, CLAUDE_CONFIG_DIR: ctx.claude, FAKE_LOG: fakes.log, FAKE_STORE: fakes.store };
    expect(Bun.which("security", { PATH: env.PATH })).toBe(join(fakeDir, "bin", "security"));
    const run = async (args: string[], stdin = "") => {
      const p = Bun.spawn([process.execPath, CLI, "secret", ...args], { env, stdin: Buffer.from(stdin), stdout: "pipe", stderr: "pipe" });
      const [o, e, code] = await Promise.all([new Response(p.stdout).text(), new Response(p.stderr).text(), p.exited]);
      return { o, e, code };
    };
    const seen: string[] = [];
    // `set` needs a controlling terminal, which a test process has not: the real CLI refuses (checked here), the store is filled in-process
    const refused = await run(["set", "e2e", "--note", "n"], "w0rd-e2e-Zq9/value\n");
    expect(refused.code).not.toBe(0);
    expect(refused.e).toMatch(/terminal/);
    seen.push(refused.o, refused.e);
    await runSecret(["set", "e2e", "--note", "n"], deps({ caller: OWNER, readValue: async () => "w0rd-e2e-Zq9/value" }));
    for (const args of [["list"], ["exec", "e2e", "--env", "V", "--", "printenv", "V"], ["exec", "e2e", "--", "cat"], ["exec", "nope", "--", "true"], ["exec", "e2e", "--", "no-such-program"], ["rm", "../x"]]) {
      const r = await run(args);
      seen.push(r.o, r.e);
    }
    const v = "w0rd-e2e-Zq9/value";
    const forms = [v, Buffer.from(v).toString("base64"), Buffer.from(v).toString("hex")];
    const files = (d: string): string[] => (existsSync(d) ? readdirSync(d, { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? files(join(d, e.name)) : [join(d, e.name)])) : []);
    seen.push(readFileSync(fakes.log, "utf8"), ...files(ctx.app).map((f) => readFileSync(f, "utf8")), ...files(ctx.claude).map((f) => readFileSync(f, "utf8")));
    for (const f of forms) expect(seen.join("\n")).not.toContain(f);
  });
});

/** exec of an arbitrary name */
const exec2 = (name: string) => runSecret(["exec", name, "--", "true"], deps());
