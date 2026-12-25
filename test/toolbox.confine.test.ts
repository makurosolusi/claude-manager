import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { mkdir,mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { basename, join } from "node:path";
import { findHidden } from "../src/toolbox/confine.hidden";
import { linuxArgv } from "../src/toolbox/confine.linux";
import { macosConfinement } from "../src/toolbox/confine.macos";
import { LOCKED_NAMES, namesPattern, SECRET_NAMES } from "../src/toolbox/toolbox.names";
import type { ConfineSpec } from "../src/toolbox/toolbox.types";

const spec = (project: ConfineSpec["grant"]["project"], network = false): ConfineSpec => ({
  runtime: "/rt/bun",
  toolDir: '/t/tool")(allow default)',
  workDir: "/w/work",
  projectDir: "/p/proj",
  grant: { project, network },
});

test("macos: paths travel as params only, and the grant shapes the profile", () => {
  const none = macosConfinement(spec("none"), ["/bin/sh", "x.sh"]);
  expect(none.profile).not.toContain("/w/work");
  expect(none.profile).not.toContain("(allow default)");
  expect(none.profile).not.toContain("PROJECT");
  expect(none.profile).not.toContain("network");
  expect(none.argv).toContain('TOOL=/t/tool")(allow default)');
  expect(none.argv.slice(-2)).toEqual(["/bin/sh", "x.sh"]);
  expect(macosConfinement(spec("read"), []).profile).not.toContain('(allow file-write* (subpath (param "PROJECT")))');
  expect(macosConfinement(spec("change"), []).profile).toContain('(allow file-write* (subpath (param "PROJECT")))');
  const online = macosConfinement({ ...spec("none", true), proxyPort: 4321 }, []).profile;
  expect(online.match(/network[^\n]*/g)).toEqual(['network-outbound (remote ip4 "localhost:4321"))']);
  for (const device of ['(subpath "/dev")', "/dev/tty0"]) expect(online).not.toContain(device);
});

const hidden = { secrets: [{ path: "/p/proj/.env", dir: false }, { path: "/p/proj/.env.d", dir: true }], locked: ["/p/proj/.git"], targets: ["/p/proj/hooks"] };
const argv = (project: ConfineSpec["grant"]["project"]) =>
  linuxArgv("/usr/bin/bwrap", spec(project), { HOME: "/w/work" }, project === "none" ? { secrets: [], locked: [], targets: [] } : hidden, ["/bin/sh", "x.sh"]).join(" ");

test("linux argv (never run here: no bwrap)", () => {
  const none = argv("none");
  expect(none).toStartWith("/usr/bin/bwrap --unshare-all --die-with-parent --new-session --clearenv --setenv HOME /w/work");
  expect(none).not.toContain("--share-net");
  expect(none).not.toContain("/p/proj");
  expect(none).toContain("--bind /w/work /w/work");
  expect(none).toEndWith("--chdir /w/work -- /bin/sh x.sh");
  expect(argv("change")).toContain("--ro-bind-try /p/proj/hooks /p/proj/hooks");
  const read = argv("read");
  expect(read).toContain("--ro-bind /p/proj /p/proj");
  expect(read).toContain("--ro-bind /dev/null /p/proj/.env");
  expect(read).toContain("--tmpfs /p/proj/.env.d");
  const change = argv("change");
  expect(change).toContain(" --bind /p/proj /p/proj --ro-bind-try /p/proj/.git /p/proj/.git");
});

test("linux: finds secrets and .git at any depth, and refuses a project too big to check", async () => {
  const root = await mkdtemp(join(tmpdir(), "toolbox-hidden-"));
  try {
    await mkdir(join(root, "a", ".git"), { recursive: true });
    await Bun.write(join(root, "a", "x.PEM"), "fake");
    await Bun.write(join(root, ".env.local"), "FAKE=1");
    await Bun.write(join(root, "a", "ok.txt"), "ok");
    const found = await findHidden(root);
    expect(found.locked).toEqual([join(root, "a", ".git")]);
    expect(found.secrets.map((s) => s.path).sort()).toEqual([join(root, ".env.local"), join(root, "a", "x.PEM")]);
    await expect(findHidden(root, 2)).rejects.toThrow("more than 2 entries");
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

// The file system itself is asked which characters it takes for the letters of the names.
test.skipIf(process.platform !== "darwin")("every character APFS folds onto a name's letters is matched", async () => {
  const names = [...LOCKED_NAMES, ...SECRET_NAMES].map((n) => n.replaceAll("*", "x"));
  const parts = new Set<string>();
  for (const name of names.map((n) => n.toLowerCase())) for (let i = 0; i < name.length; i++) for (const len of [1, 2, 3]) if (/^[a-z]+$/.test(name.slice(i, i + len)) && i + len <= name.length) parts.add(name.slice(i, i + len));
  const root = await mkdtemp(join(tmpdir(), "toolbox-fold-"));
  try {
    for (const part of parts) await Bun.write(join(root, part), part);
    const folds: [string, string][] = [];
    for (let code = 0x80; code <= 0x1ffff; code++) {
      if (code >= 0xd800 && code <= 0xf8ff) continue;
      const char = String.fromCodePoint(code);
      // Only what could case-fold to letters is worth a look at the disk.
      if (char.toUpperCase() === char && char.toLowerCase() === char) continue;
      try {
        folds.push([char, readFileSync(join(root, char), "utf8")]);
      } catch (err) {
        if ((err as NodeJS.ErrnoException).code !== "ENOENT") throw err;
      }
    }
    expect(folds.map(([c]) => c)).toEqual(expect.arrayContaining(["ſ", "K", "ﬅ", "ﬆ"]));
    const pattern = new RegExp(`^(${namesPattern([...LOCKED_NAMES, ...SECRET_NAMES])})$`);
    const missed: string[] = [];
    for (const [char, part] of folds) {
      for (const name of names) {
        const lower = name.toLowerCase();
        for (let i = lower.indexOf(part); i >= 0; i = lower.indexOf(part, i + 1)) {
          const spelled = name.slice(0, i) + char + name.slice(i + part.length);
          if (!pattern.test(spelled)) missed.push(spelled);
        }
      }
    }
    expect(missed).toEqual([]);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("both platforms judge the same names the same way", async () => {
  const secret = [".env", ".ENV.local", "a.pem", "a.KEY", "a.p12", "a.pfx", "a.keystore", "Credentials.json", "service-account.json",
    "service-account-prod.json", "id_rsa", "id_rsa.pub", "id_ed25519", ".npmrc", ".netrc",
    "id_ecdsa", "id_ecdsa_sk", "id_dsa", "id_xmss", "a.p8", "a.ppk", "a.jks", "ſervice-account.json", "a.Key"];
  const locked = [".git", ".claude", ".Claude-Manager", ".husky", "claude.md", ".mcp.json", "CLAUDE.local.md", ".mcp.jſon", ".husKy"];
  const free = ["env", "a.pem.txt", "my-credentials.json", "npmrc", ".gitignore", "CLAUDE.md.bak", "monkey"];
  const all = [...secret, ...locked, ...free];
  const root = await mkdtemp(join(tmpdir(), "toolbox-names-"));
  try {
    // One folder each: names differing only in case would be one file.
    for (const [i, name] of all.entries()) await Bun.write(join(root, String(i), name), "x");
    const found = await findHidden(root);
    const linux = { secret: found.secrets.map((s) => basename(s.path)).sort(), locked: found.locked.map((p) => basename(p)).sort() };

    const lines = macosConfinement(spec("change"), []).profile.split("\n");
    const rules = (verbs: string) =>
      lines.filter((l) => l.startsWith(`(deny ${verbs} (require-all (subpath (param "PROJECT"))`)).map((l) => new RegExp(l.match(/#"(.*)"/)![1]!));
    const mac = (verbs: string) => all.filter((name) => rules(verbs).some((rule) => rule.test(`/p/proj/sub/${name}`))).sort();
    for (const line of lines) expect(Buffer.byteLength(line.match(/#"(.*)"/)?.[1] ?? "")).toBeLessThanOrEqual(1000);

    expect(linux).toEqual({ secret: [...secret].sort(), locked: [...locked].sort() });
    expect(mac("file-read* file-write*")).toEqual(linux.secret);
    expect(mac("file-write*")).toEqual(linux.locked);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});
