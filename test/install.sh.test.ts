import { afterAll, afterEach, beforeEach, expect, test } from "bun:test";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, readlinkSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { assetName } from "../src/update/update.service.ts";
import { expectMode, posixOnly } from "./test.platform.ts";

/** The whole file: install.sh is the macOS/Linux installer (Windows installs with install.ps1). */
const unix = posixOnly("install.sh is the Unix installer; Windows uses install.ps1");

const REPO = "test-owner/claude-manager"; // test-only
const asset = assetName(); // the script picks the host's asset via uname
const sha = (s: string) => new Bun.CryptoHasher("sha256").update(s).digest("hex");
const binFor = (v: string) => `#!/bin/sh\necho ${v}\n`; // test-only: a stand-in that answers `-v`
const BIN = binFor("1.2.3");
/** test-only: a release with `setup ready`; logs every other call with what it could read from stdin, exits CM_READY_RC. */
const readyBin = (v: string) => `#!/bin/sh
case "$*" in
  -v) echo ${v} ;;
  "setup --help") echo "  ready [options]" ;;
  *) echo "$* stdin=$(cat)" >> "$HOME/calls.log"; echo "setup ready ran"; exit "\${CM_READY_RC:-0}" ;;
esac
`;
const ESC = String.fromCharCode(27);
const shells = ["sh", ...(Bun.which("dash") ? ["dash"] : [])];

let files: Record<string, string> = {};
let latestTag: string | undefined; // test-only: the tag `/releases/latest` redirects to
let seen: string[] = [];
let hang = false; // test-only: stream the asset forever
let cutShort = false; // test-only: promise 1000 bytes, send 10
let zeroLen = false; // test-only: HEAD answers Content-Length 0
let hangClosed = false; // test-only: the client dropped the streaming connection
const server = Bun.serve({
  hostname: "127.0.0.1",
  port: 0,
  fetch(req) {
    const path = new URL(req.url).pathname;
    seen.push(`${req.method} ${path}`);
    if (path === `/${REPO}/releases/latest` && latestTag) {
      return new Response(null, { status: 302, headers: { location: `/${REPO}/releases/tag/${latestTag}` } });
    }
    if (path.startsWith(`/${REPO}/releases/tag/`)) return new Response("page");
    if (path.endsWith(`/${asset}`) && (hang || cutShort) && req.method === "GET") {
      const body = new ReadableStream({
        start(c) {
          c.enqueue(new TextEncoder().encode("0123456789"));
          if (cutShort) c.close();
        },
        cancel() {
          hangClosed = true;
        },
      });
      return new Response(body, { headers: cutShort ? { "content-length": "1000" } : {} });
    }
    if (zeroLen && req.method === "HEAD" && path.endsWith(`/${asset}`)) return new Response(null, { headers: { "content-length": "0" } });
    const body = files[path];
    return body === undefined ? new Response("not found", { status: 404 }) : new Response(body);
  },
});
afterAll(() => server.stop(true));

const got = (p: string) => seen.includes(`GET ${p}`);
let dir: string;
let bindir: string;
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "cm-install-sh-"));
  bindir = join(dir, "bin");
  latestTag = "v1.2.3";
  seen = [];
  hang = false;
  cutShort = false;
  hangClosed = false;
  zeroLen = false;
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

function serve(prefix: string, sums: string, bin = BIN) {
  files = { [`/${REPO}/releases/${prefix}/${asset}`]: bin, [`/${REPO}/releases/${prefix}/SHA256SUMS`]: sums };
}
const serveOk = () => serve("download/v1.2.3", `${sha(BIN)}  ${asset}\n`);
function place(content: string) {
  mkdirSync(bindir, { recursive: true });
  writeFileSync(join(bindir, "claude-manager"), content, { mode: 0o755 });
}

function spawnInstall(opts: { sh?: string; args?: string[]; env?: Record<string, string>; script?: string; detached?: boolean } = {}) {
  return Bun.spawn([opts.sh ?? "sh", opts.script ?? "install.sh", ...(opts.args ?? [])], {
    detached: opts.detached,
    env: {
      PATH: process.env.PATH ?? "",
      HOME: dir,
      CLAUDE_MANAGER_REPO: REPO,
      CLAUDE_MANAGER_RELEASE_DOWNLOAD: `http://127.0.0.1:${server.port}`,
      CLAUDE_MANAGER_INSTALL_DIR: bindir,
      CLAUDE_MANAGER_RETRY_DELAY: "0",
      ...opts.env,
    },
    stdout: "pipe",
    stderr: "pipe",
  });
}
async function install(opts: Parameters<typeof spawnInstall>[0] = {}) {
  const proc = spawnInstall(opts);
  const [out, err, code] = await Promise.all([new Response(proc.stdout).text(), new Response(proc.stderr).text(), proc.exited]);
  return { code, out, err, bin: join(bindir, "claude-manager") };
}

for (const sh of shells) {
  unix.describe(`install.sh under ${sh}`, () => {
    test("fresh install: steps, mode 755, PATH warning, then setup in order", async () => {
      serveOk();
      const r = await install({ sh });
      expect(r.code).toBe(0);
      expect(readFileSync(r.bin, "utf8")).toBe(BIN);
      expectMode(r.bin, 0o755);
      expect(r.err).toContain("is not in PATH");
      for (const s of ["Detecting platform", "Resolving version", "Installing claude-manager 1.2.3", "Downloading", "Verifying checksum", "Installing to"]) {
        expect(r.out).toContain(s);
      }
      const at = ["Setting up (claude-manager install)", "PATH:", "Done."].map((s) => r.out.indexOf(s));
      expect(at[0]).toBeGreaterThan(0);
      expect(at[1]).toBeGreaterThan(at[0]!);
      expect(at[2]).toBeGreaterThan(at[1]!);
      expect(r.out).not.toContain("Next steps");
      expect(readdirSync(bindir)).toEqual(["claude-manager"]); // no temp leftovers
    });

    test("update shows what it replaces", async () => {
      serveOk();
      place(binFor("1.0.0"));
      const r = await install({ sh });
      expect(r.code).toBe(0);
      expect(r.out).toContain("Updating 1.0.0 -> 1.2.3");
      expect(readFileSync(r.bin, "utf8")).toBe(BIN);
    });

    test("up to date skips the download, not the setup; --force downloads again", async () => {
      serveOk();
      place(BIN);
      const r = await install({ sh });
      expect(r.code).toBe(0);
      expect(r.out).toContain("claude-manager 1.2.3 is already up to date");
      expect(r.out).toContain("Setting up (claude-manager install)");
      expect(seen.some((p) => p.includes(asset))).toBe(false);
      const f = await install({ sh, args: ["--force"] });
      expect(f.out).toContain("Reinstalling claude-manager 1.2.3");
      expect(got(`/${REPO}/releases/download/v1.2.3/${asset}`)).toBe(true);
    });
  });
}

unix.test("latest is resolved once: asset and SHA256SUMS both come from that tag, never from latest/download", async () => {
  serveOk();
  const r = await install();
  expect(r.code).toBe(0);
  expect(seen.filter((p) => p === `GET /${REPO}/releases/latest` || p === `HEAD /${REPO}/releases/latest`)).toHaveLength(1);
  expect(seen.some((p) => p.includes("/latest/download/"))).toBe(false);
  expect(got(`/${REPO}/releases/download/v1.2.3/${asset}`)).toBe(true);
  expect(got(`/${REPO}/releases/download/v1.2.3/SHA256SUMS`)).toBe(true);
});

unix.test("fails clearly when latest cannot be resolved", async () => {
  latestTag = undefined;
  files = {};
  const r = await install();
  expect(r.code).not.toBe(0);
  expect(r.err).toContain("could not resolve the latest release");
});

unix.test("--version and CLAUDE_MANAGER_VERSION pin the tag", async () => {
  serve("download/v1.2.3", `${sha(BIN)} *${asset}\n`);
  expect((await install({ env: { CLAUDE_MANAGER_VERSION: "1.2.3" } })).code).toBe(0);
  rmSync(bindir, { recursive: true });
  const r = await install({ args: ["--version", "v1.2.3"] });
  expect(r.code).toBe(0);
  expect(existsSync(r.bin)).toBe(true);
  expect(seen.some((p) => p.endsWith("/releases/latest"))).toBe(false);
});

unix.test("checksum mismatch fails, deletes the download and installs nothing", async () => {
  serve("download/v1.2.3", `${sha("tampered")}  ${asset}\n`);
  const r = await install();
  expect(r.code).not.toBe(0);
  expect(r.err).toContain("checksum mismatch");
  expect(r.err).toContain("nothing was installed");
  expect(readdirSync(bindir)).toEqual([]);
});

unix.test("a missing release says 404, the URL and what to do", async () => {
  files = {};
  const r = await install();
  expect(r.code).not.toBe(0);
  expect(r.err).toContain("not found");
  expect(r.err).toContain(`/${REPO}/releases/download/v1.2.3/${asset}`);
  expect(r.err).toContain(`/${REPO}/releases`);
  // the 404 body has a Content-Length too: it must never be shown as a download size
  expect(r.out).not.toContain("MB");
  expect(r.out).not.toContain("Downloading");
  expect(readdirSync(bindir)).toEqual([]);
});

unix.test("a truncated payload fails the checksum and installs nothing", async () => {
  serveOk();
  cutShort = true;
  const r = await install();
  expect(r.code).not.toBe(0);
  expect(r.err).toContain("checksum mismatch");
  expect(readdirSync(bindir)).toEqual([]);
});

unix.test("a connection cut mid-body is retried, then fails without installing", async () => {
  let gets = 0;
  const raw = Bun.listen({
    hostname: "127.0.0.1",
    port: 0,
    socket: {
      data(sock, buf) {
        const [method, path] = new TextDecoder().decode(buf).split(" ");
        const head = "HTTP/1.1 200 OK\r\nconnection: close\r\n";
        if (path?.endsWith("SHA256SUMS")) {
          const body = `${sha(BIN)}  ${asset}\n`;
          sock.end(`${head}content-length: ${body.length}\r\n\r\n${body}`);
        } else if (method === "HEAD") {
          sock.end(`${head}content-length: 1000\r\n\r\n`);
        } else {
          gets++;
          sock.end(`${head}content-length: 1000\r\n\r\n0123456789`); // closes 990 bytes early
        }
      },
    },
  });
  const r = await install({ env: { CLAUDE_MANAGER_RELEASE_DOWNLOAD: `http://127.0.0.1:${raw.port}`, CLAUDE_MANAGER_VERSION: "1.2.3" } });
  raw.stop(true);
  expect(r.code).not.toBe(0);
  expect(r.err).toContain("retrying");
  expect(gets).toBeGreaterThanOrEqual(3);
  expect(readdirSync(bindir)).toEqual([]);
});

unix.test("wget fallback installs when curl is absent", async () => {
  const wget = Bun.which("wget");
  if (!wget) return; // skipped: no wget on this machine (the fallback is then untested)
  serveOk();
  // PATH with every tool the script needs except curl: symlink them into a private dir
  const tools = join(dir, "tools");
  mkdirSync(tools);
  for (const t of ["wget", "sh", "uname", "mktemp", "awk", "sed", "tr", "cut", "head", "tail", "grep", "cat", "df", "mv", "rm", "chmod", "mkdir", "sleep", "ls", "readlink", "basename", "sysctl", "sha256sum", "shasum", "ldd", "kill", "dirname", "perl"]) {
    const p = Bun.which(t);
    if (p) symlinkSync(p, join(tools, t));
  }
  const r = await install({ env: { PATH: tools } });
  expect(r.err).toBe("warning: " + bindir + " is not in PATH\n");
  expect(r.code).toBe(0);
  expect(readFileSync(r.bin, "utf8")).toBe(BIN);
});

unix.test("no write permission: refuses before downloading", async () => {
  if (process.getuid?.() === 0) return; // root ignores modes
  serveOk();
  mkdirSync(bindir);
  chmodSync(bindir, 0o555);
  const r = await install();
  chmodSync(bindir, 0o755);
  expect(r.code).not.toBe(0);
  expect(r.err).toContain("no write permission");
  expect(seen.some((p) => p.includes(asset))).toBe(false);
});

// Interrupt mid-download: the temp dir goes, nothing is installed, and the transfer is killed (the server sees the connection drop).
for (const [name, signal, group] of [
  ["Ctrl-C (SIGINT to the whole process group)", "SIGINT", true],
  ["SIGTERM to the shell only", "SIGTERM", false],
] as const) {
  unix.test(`${name} mid-download cleans up and stops curl`, async () => {
    serveOk();
    hang = true;
    const proc = spawnInstall({ detached: true }); // its own session and group, like a terminal's foreground job
    for (let i = 0; i < 100 && !got(`/${REPO}/releases/download/v1.2.3/${asset}`); i++) await Bun.sleep(50);
    await Bun.sleep(300);
    expect(readdirSync(bindir).some((f) => f.startsWith(".claude-manager-install."))).toBe(true);
    process.kill(group ? -proc.pid : proc.pid, signal);
    const code = await proc.exited;
    expect(code).not.toBe(0);
    expect(readdirSync(bindir)).toEqual([]);
    for (let i = 0; i < 40 && !hangClosed; i++) await Bun.sleep(50);
    expect(hangClosed).toBe(true);
  });
}

unix.test("piped output has no escape codes or carriage returns", async () => {
  serveOk();
  const r = await install({ env: { TERM: "xterm-256color" } });
  expect(r.out + r.err).not.toContain(ESC);
  expect(r.out + r.err).not.toContain("\r");
});

unix.test("--quiet and CLAUDE_MANAGER_QUIET=1 print nothing on success", async () => {
  serveOk();
  const a = await install({ args: ["--quiet"] });
  expect(a.out).toBe("");
  rmSync(bindir, { recursive: true });
  const b = await install({ env: { CLAUDE_MANAGER_QUIET: "1" } });
  expect(b.out).toBe("");
  expect(b.code).toBe(0);
});

unix.test("--no-service and CLAUDE_MANAGER_NO_SERVICE=1 skip the service; CLAUDE_MANAGER_NO_SERVICE=0 does not", async () => {
  serveOk();
  const a = await install({ args: ["--no-service"] });
  expect(a.out).toContain("service: skipped (--no-service or CLAUDE_MANAGER_NO_SERVICE)");
  rmSync(bindir, { recursive: true });
  const b = await install({ env: { CLAUDE_MANAGER_NO_SERVICE: "1" } });
  expect(b.out).toContain("service: skipped (--no-service or CLAUDE_MANAGER_NO_SERVICE)");
  rmSync(bindir, { recursive: true });
  const c = await install({ env: { CLAUDE_MANAGER_NO_SERVICE: "0" } });
  expect(c.out).not.toContain("--no-service or");
});

unix.test("works piped into `sh -s -- --quiet` (the curl | sh form)", async () => {
  serveOk();
  const proc = Bun.spawn(["sh", "-s", "--", "--quiet"], {
    stdin: Bun.file("install.sh"),
    env: { PATH: process.env.PATH ?? "", HOME: dir, CLAUDE_MANAGER_REPO: REPO, CLAUDE_MANAGER_RELEASE_DOWNLOAD: `http://127.0.0.1:${server.port}`, CLAUDE_MANAGER_INSTALL_DIR: bindir },
    stdout: "pipe",
    stderr: "pipe",
  });
  expect(await proc.exited).toBe(0);
  expect(readFileSync(join(bindir, "claude-manager"), "utf8")).toBe(BIN);
});

unix.test("--help prints usage and does nothing else; an unknown option fails", async () => {
  const h = await install({ args: ["--help"] });
  expect(h.code).toBe(0);
  expect(h.out).toContain("--version");
  expect(seen).toEqual([]);
  const u = await install({ args: ["--nope"] });
  expect(u.code).not.toBe(0);
  expect(u.err).toContain("unknown option");
});

unix.test("a truncated script runs nothing", async () => {
  const lines = readFileSync("install.sh", "utf8").split("\n");
  const cuts = [lines.length - 2, Math.floor(lines.length / 2), 40, 12]; // all but `main "$@"`, mid-function, early
  for (const n of cuts) {
    const script = join(dir, `cut-${n}.sh`);
    writeFileSync(script, lines.slice(0, n).join("\n"));
    const r = await install({ script });
    expect(r.out).toBe("");
  }
  expect(seen).toEqual([]);
  expect(existsSync(bindir)).toBe(false);
});

unix.describe("an existing claude-manager at the destination", () => {
  test("a symlink to the live binary is replaced by the file, and the install step relinks the live copy", async () => {
    serveOk();
    const live = join(dir, "live", "claude-manager");
    mkdirSync(join(dir, "live"));
    writeFileSync(live, binFor("1.0.0"), { mode: 0o755 });
    mkdirSync(bindir);
    symlinkSync(live, join(bindir, "claude-manager"));
    const r = await install();
    expect(r.code).toBe(0);
    expect(() => readlinkSync(r.bin)).toThrow(); // no longer a link
    expect(readFileSync(r.bin, "utf8")).toBe(BIN);
    expect(readFileSync(live, "utf8")).toBe(binFor("1.0.0")); // never written through
    expect(r.out).toContain("it is now a regular file");
    expect(r.out).toContain("Updating 1.0.0 -> 1.2.3");
    expect(r.out).toContain("Setting up (claude-manager install)");
  });

  test("up to date compares with the live version behind the link", async () => {
    serveOk();
    const live = join(dir, "live-claude-manager");
    writeFileSync(live, BIN, { mode: 0o755 });
    mkdirSync(bindir);
    symlinkSync(live, join(bindir, "claude-manager"));
    const r = await install();
    expect(r.out).toContain("already up to date");
    expect(readlinkSync(r.bin)).toBe(live);
  });

  const DAMAGED = "#!/bin/sh\nexit 1\n"; // test-only: a program that no longer says its version
  for (const [name, content, env] of [["damaged", DAMAGED, undefined], ["missing", null, undefined], ["damaged, in a folder of the owner's choice", DAMAGED, "data"]] as const) {
    test(`our own link to a program that is ${name}: downloaded again`, async () => {
      serveOk();
      const home = join(dir, env ?? ".claude-manager"), live = join(home, "bin", "claude-manager");
      mkdirSync(join(home, "bin"), { recursive: true });
      if (content !== null) writeFileSync(live, content, { mode: 0o755 });
      mkdirSync(bindir);
      symlinkSync(live, join(bindir, "claude-manager"));
      const r = await install(env ? { env: { CLAUDE_MANAGER_HOME: home } } : {});
      expect([r.code, r.err.includes("error:")]).toEqual([0, false]);
      expect(r.out).toContain("damaged or missing: it is downloaded again");
      expect(got(`/${REPO}/releases/download/v1.2.3/${asset}`)).toBe(true);
      expect(readFileSync(r.bin, "utf8")).toBe(BIN);
    });
  }

  test("a link to somewhere else is refused, whether its target is there or not, and nothing is touched", async () => {
    serveOk();
    mkdirSync(bindir);
    const other = join(dir, "other-tool"), link = join(bindir, "claude-manager");
    symlinkSync(other, link);
    for (const content of [null, DAMAGED]) {
      if (content !== null) writeFileSync(other, content, { mode: 0o755 });
      const r = await install();
      expect(r.code).not.toBe(0);
      expect(r.err).toContain("does not look like claude-manager");
      expect(readlinkSync(link)).toBe(other);
      expect(existsSync(other) ? readFileSync(other, "utf8") : null).toBe(content);
    }
    expect(readdirSync(bindir)).toEqual(["claude-manager"]);
    expect(seen.some((p) => p.includes(asset))).toBe(false);
  });

  test("a file that is not claude-manager is refused without --force, replaced with it", async () => {
    serveOk();
    const foreign = "#!/bin/sh\necho not ours\n"; // test-only
    place(foreign);
    const r = await install();
    expect(r.code).not.toBe(0);
    expect(r.err).toContain("does not look like claude-manager");
    expect(readFileSync(r.bin, "utf8")).toBe(foreign);
    expect(seen.some((p) => p.includes(asset))).toBe(false);
    const f = await install({ args: ["--force"] });
    expect(f.code).toBe(0);
    expect(readFileSync(f.bin, "utf8")).toBe(BIN);
  });

  test("another program that prints a version is refused too, and replaced only with --force", async () => {
    serveOk();
    for (const line of ["mytool 1.2.3", "mytool version 1.0.0 (build 4.5.6)", "1.2.3 of something else", "v1.2"]) {
      const foreign = `#!/bin/sh\necho '${line}'\n`; // test-only
      place(foreign);
      const r = await install();
      expect([line, r.code !== 0, r.err.includes("does not look like claude-manager")]).toEqual([line, true, true]);
      expect(readFileSync(r.bin, "utf8")).toBe(foreign);
    }
    expect((await install({ args: ["--force"] })).code).toBe(0);
    for (const v of ["1.0.0", "v1.0.0", "1.2.3-beta.1"]) {
      place(binFor(v));
      expect([v, (await install()).code]).toEqual([v, 0]);
    }
  });

  test("a directory is refused even with --force", async () => {
    serveOk();
    mkdirSync(join(bindir, "claude-manager"), { recursive: true });
    const r = await install({ args: ["--force"] });
    expect(r.code).not.toBe(0);
    expect(r.err).toContain("is a directory");
  });
});

unix.describe("the one call `setup ready`", () => {
  const serveReady = () => serve("download/v1.2.3", `${sha(readyBin("1.2.3"))}  ${asset}\n`, readyBin("1.2.3"));
  const calls = () => (existsSync(join(dir, "calls.log")) ? readFileSync(join(dir, "calls.log"), "utf8").trim().split("\n") : []);
  const downloaded = () => seen.some((p) => p.includes(asset) || p.includes("SHA256SUMS"));

  test("a fresh machine: download, PATH, then setup ready and nothing after it", async () => {
    serveReady();
    const r = await install();
    expect(r.code).toBe(0);
    expect(calls()).toEqual(["setup ready stdin="]);
    expect(r.out.indexOf("PATH:")).toBeLessThan(r.out.indexOf("setup ready ran"));
    expect(r.out).not.toContain("Done.");
    expect(r.out).not.toContain("Setting up");
  });

  test("an older one is updated; the same or a newer one is only set up, with no download", async () => {
    serveReady();
    place(readyBin("1.1.9"));
    expect((await install()).out).toContain("Updating 1.1.9 -> 1.2.3");
    for (const [v, text] of [
      ["1.2.3", "claude-manager 1.2.3 is already up to date"],
      ["1.10.0", "claude-manager 1.10.0 is newer than the latest release 1.2.3"],
    ] as const) {
      seen = [];
      rmSync(join(dir, "calls.log"), { force: true });
      place(readyBin(v));
      const r = await install();
      expect([v, r.code]).toEqual([v, 0]);
      expect(r.out).toContain(text);
      expect(downloaded()).toBe(false);
      expect(calls()).toEqual(["setup ready stdin="]);
      expect(readFileSync(r.bin, "utf8")).toBe(readyBin(v));
    }
  });

  test("--force and an asked-for version download even when nothing is older", async () => {
    serveReady();
    for (const args of [["--force"], ["--version", "1.2.3"]]) {
      seen = [];
      place(readyBin("1.2.3"));
      expect((await install({ args })).code).toBe(0);
      expect(got(`/${REPO}/releases/download/v1.2.3/${asset}`)).toBe(true);
    }
  });

  test("--no-service and CLAUDE_MANAGER_NO_SERVICE are passed on", async () => {
    serveReady();
    await install({ args: ["--no-service"] });
    await install({ env: { CLAUDE_MANAGER_NO_SERVICE: "1" } });
    expect(calls()).toEqual(["setup ready --no-service stdin=", "setup ready --no-service stdin="]);
  });

  test("a failing setup ready exits 1 with the hint and the program stays; --quiet keeps the error", async () => {
    serveReady();
    const r = await install({ args: ["--quiet"], env: { CM_READY_RC: "1" } });
    expect(r.code).toBe(1);
    expect(r.out).toBe("");
    expect(r.err).toContain("claude-manager 1.2.3 is installed, but not everything is ready");
    expect(r.err).toContain(`Run this command again, or: ${r.bin} setup ready`);
    expect(existsSync(r.bin)).toBe(true);
  });

  test("curl | sh: setup ready gets an empty stdin, not the script", async () => {
    serveReady();
    const proc = Bun.spawn(["sh"], {
      stdin: Bun.file("install.sh"),
      env: { PATH: process.env.PATH ?? "", HOME: dir, CLAUDE_MANAGER_REPO: REPO, CLAUDE_MANAGER_RELEASE_DOWNLOAD: `http://127.0.0.1:${server.port}`, CLAUDE_MANAGER_INSTALL_DIR: bindir },
      stdout: "pipe",
      stderr: "pipe",
    });
    expect(await proc.exited).toBe(0);
    expect(calls()).toEqual(["setup ready stdin="]);
  });
});

unix.describe("unsupported platforms (uname stubbed on PATH)", () => {
  function stub(name: string, body: string) {
    const d = join(dir, "stubs");
    mkdirSync(d, { recursive: true });
    writeFileSync(join(d, name), `#!/bin/sh\n${body}\n`, { mode: 0o755 });
    return `${d}:${process.env.PATH ?? ""}`;
  }

  test("Git Bash on Windows gets a clear message and no network call", async () => {
    const PATH = stub("uname", 'case "$1" in -s) echo MINGW64_NT-10.0;; *) echo x86_64;; esac');
    const r = await install({ env: { PATH } });
    expect(r.code).not.toBe(0);
    expect(r.err).toContain("Windows");
    expect(r.err).toContain("releases/latest/download/install.ps1");
    expect(seen).toEqual([]);
  });

  test("an unsupported architecture names it", async () => {
    const PATH = stub("uname", 'case "$1" in -s) echo Linux;; *) echo riscv64;; esac');
    const r = await install({ env: { PATH } });
    expect(r.code).not.toBe(0);
    expect(r.err).toContain("unsupported architecture riscv64");
  });

  test("musl Linux is refused with the reason", async () => {
    const PATH = stub("uname", 'case "$1" in -s) echo Linux;; *) echo x86_64;; esac');
    stub("ldd", "echo 'musl libc (x86_64)'");
    const r = await install({ env: { PATH } });
    expect(r.code).not.toBe(0);
    expect(r.err).toContain("musl");
    expect(seen).toEqual([]);
  });
});

unix.describe("failure wording and unknown sizes", () => {
  test("a version that does not exist ends non-zero and names the release", async () => {
    files = {};
    const r = await install({ args: ["--version", "9.9.9"] });
    expect(r.code).not.toBe(0);
    expect(r.err).toContain("not found");
    expect(r.err).toContain("v9.9.9");
    expect(readdirSync(bindir)).toEqual([]);
  });

  // The script runs `main` on its last line; drop it to call explain_fetch for a downloader that is not installed here.
  const explain = async (fetcher: string, rc: string) => {
    const lib = join(dir, "install.lib.sh");
    writeFileSync(lib, readFileSync("install.sh", "utf8").replace(/^main "\$@"$/m, ""));
    const p = Bun.spawn(["sh", "-c", `. "${lib}"; R=""; B=""; RED="";  FETCH=${fetcher}; tag=v1.0.0; asset=a; REPO=o/r; explain_fetch 000 ${rc} http://x/y`], { stdout: "pipe", stderr: "pipe" });
    const [err, code] = await Promise.all([new Response(p.stderr).text(), p.exited]);
    return { err, code };
  };

  test("curl exit 28 reads as stalled or timed out", async () => {
    const r = await explain("curl", "28");
    expect(r.code).toBe(1);
    expect(r.err).toContain("transfer stalled or timed out");
  });

  test("wget exit 8 is neutral, not a 404", async () => {
    const r = await explain("wget", "8");
    expect(r.code).toBe(1);
    expect(r.err).toContain("answered with an error");
    expect(r.err).not.toContain("not found");
  });

  test("a Content-Length of 0 is an unknown size: no 0.0 MB in the step line", async () => {
    serveOk();
    zeroLen = true;
    const r = await install();
    expect(r.code).toBe(0);
    expect(r.out).not.toContain("0.0 MB)");
  });
});
