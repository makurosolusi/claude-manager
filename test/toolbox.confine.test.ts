import { expect, test } from "bun:test";
import { mkdir, mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { basename, join } from "node:path";
import { findHidden, linuxArgv } from "../src/toolbox/confine.linux";
import { macosConfinement } from "../src/toolbox/confine.macos";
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
  expect(macosConfinement(spec("none", true), []).profile).toContain("network-outbound");
});

const hidden = { secrets: [{ path: "/p/proj/.env", dir: false }, { path: "/p/proj/.env.d", dir: true }], locked: ["/p/proj/.git"] };
const argv = (project: ConfineSpec["grant"]["project"], network = false) =>
  linuxArgv("/usr/bin/bwrap", spec(project, network), { HOME: "/w/work" }, project === "none" ? { secrets: [], locked: [] } : hidden, ["/bin/sh", "x.sh"]).join(" ");

test("linux argv (never run here: no bwrap)", () => {
  const none = argv("none");
  expect(none).toStartWith("/usr/bin/bwrap --unshare-all --die-with-parent --new-session --clearenv --setenv HOME /w/work");
  expect(none).not.toContain("--share-net");
  expect(none).not.toContain("/p/proj");
  expect(none).toContain("--bind /w/work /w/work");
  expect(none).toEndWith("--chdir /w/work -- /bin/sh x.sh");
  expect(argv("none", true)).toContain("--unshare-all --share-net");
  const read = argv("read");
  expect(read).toContain("--ro-bind /p/proj /p/proj");
  expect(read).toContain("--ro-bind /dev/null /p/proj/.env");
  expect(read).toContain("--tmpfs /p/proj/.env.d");
  const change = argv("change");
  expect(change).toContain(" --bind /p/proj /p/proj --ro-bind /p/proj/.git /p/proj/.git");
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

test("both platforms judge the same names the same way", async () => {
  const secret = [".env", ".ENV.local", "a.pem", "a.KEY", "a.p12", "a.pfx", "a.keystore", "Credentials.json", "service-account.json",
    "service-account-prod.json", "id_rsa", "id_rsa.pub", "id_ed25519", ".npmrc", ".netrc"];
  const locked = [".git", ".claude", ".Claude-Manager", ".husky", "claude.md", ".mcp.json"];
  const free = ["env", "a.pem.txt", "my-credentials.json", "npmrc", ".gitignore", "CLAUDE.md.bak", "monkey"];
  const all = [...secret, ...locked, ...free];
  const root = await mkdtemp(join(tmpdir(), "toolbox-names-"));
  try {
    // One folder each: names differing only in case would be one file.
    for (const [i, name] of all.entries()) await Bun.write(join(root, String(i), name), "x");
    const found = await findHidden(root);
    const linux = { secret: found.secrets.map((s) => basename(s.path)).sort(), locked: found.locked.map((p) => basename(p)).sort() };

    const lines = macosConfinement(spec("change"), []).profile.split("\n");
    const rule = (verbs: string) => {
      const line = lines.find((l) => l.startsWith(`(deny ${verbs} (require-all (subpath (param "PROJECT"))`))!;
      return new RegExp(line.match(/#"(.*)"/)![1]!);
    };
    const mac = (verbs: string) => all.filter((name) => rule(verbs).test(`/p/proj/sub/${name}`)).sort();

    expect(linux).toEqual({ secret: [...secret].sort(), locked: [...locked].sort() });
    expect(mac("file-read* file-write*")).toEqual(linux.secret);
    expect(mac("file-write*")).toEqual(linux.locked);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});
