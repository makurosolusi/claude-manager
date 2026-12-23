import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { basename } from "node:path";
import { openDb } from "../src/db/db.schema.ts";
import { health, type Warning } from "../src/host/health.ts";
import type { ManagerRecord } from "../src/host/host.types.ts";
import { openNodesDb } from "../src/nodes/nodes.db.ts";
import type { SshResult } from "../src/nodes/nodes.ssh.ts";
import { markActor } from "../src/server/access.guard.ts";
import { withHealthLinks } from "../src/server/managers.service.ts";
import { nodesApiDeps } from "../src/server/nodes.api.ts";
import { setPrivacy } from "../src/server/privacy.state.ts";
import { call, h, LAN, LAN_SESSION, req } from "./managers.api.fixture.ts";
import { useTempHome } from "./test.home.ts";

// POST /api/claude/remotes/update is the owner's, from this computer (409 for an agent, 403 for another device), and
// Claude Code health warnings name binaries the way Settings › Claude does for each viewer.

useTempHome();
const PATH = "/api/claude/remotes/update";
const realSsh = nodesApiDeps.runSsh;
let ssh: string[][];
beforeEach(() => {
  h.db = openDb();
  ssh = [];
  nodesApiDeps.runSsh = async (alias, remote) => (ssh.push([alias, ...remote]), { code: 0, stdout: '{"ok":true,"before":"2.1.311","after":"2.1.340","message":"Updated to 2.1.340."}', stderr: "", timedOut: false, authFailed: false } satisfies SshResult);
  const d = openNodesDb();
  d.run("INSERT INTO nodes (name, alias, addedAt, state) VALUES (?,?,1,'ok')", ["noc", "noc-ssh"]);
  d.close();
});
afterEach(() => { nodesApiDeps.runSsh = realSsh; h.db.close(); });

describe("who may update Claude Code on the remotes", () => {
  test("an agent gets 409 and no ssh runs", async () => {
    const r = req("POST", PATH, {});
    markActor(r, "manager:abc");
    expect((await call(r)).status).toBe(409);
    expect(ssh).toEqual([]);
  });

  test("another device or a proxied request gets 403 and no ssh runs", async () => {
    expect((await call(req("POST", PATH, {}, { "x-forwarded-for": "10.0.0.2" }))).status).toBe(401); // the access gate: a proxied request must pair first
    const lan = req("POST", PATH, {}, { host: `${LAN}:5757`, origin: `http://${LAN}:5757` });
    expect([401, 403]).toContain((await call(lan, LAN_SESSION, "192.168.1.30")).status);
    expect(ssh).toEqual([]);
  });

  test("the owner on this computer runs nodes claude-update on each remote", async () => {
    const r = await call(req("POST", PATH, {}));
    expect(r.status).toBe(200);
    expect(r.body).toEqual({ results: [{ node: "noc", ok: true, before: "2.1.311", after: "2.1.340", message: "Updated to 2.1.340." }] });
    expect(ssh).toEqual([["noc-ssh", "nodes", "claude-update"]]);
  });
});

describe("Claude Code warnings per viewer", () => {
  const warning = (own: string): Warning => ({ code: "claude-shadowed", severity: "warn", message: `Chats run /opt/old/bin/claude (2.1.311), but ${own} is newer (2.1.340).`, primaryAction: { label: "Open Claude settings", verb: "claude.page", args: {} }, claude: { path: "/opt/old/bin/claude", checkedAt: "t" } });

  test("another device sees file names only; this computer sees full paths, or ~ forms in privacy mode", () => {
    const w = warning(`${process.env.HOME}/.local/bin/claude`); // the test's HOME: maskPaths shortens what is under it
    expect(withHealthLinks([w], false)[0]).toMatchObject({ message: "Chats run claude (2.1.311), but claude is newer (2.1.340).", claude: { path: "claude" } });
    expect(withHealthLinks([w], true)[0]!.message).toBe(w.message);
    setPrivacy(true);
    try {
      expect(withHealthLinks([w], true)[0]!.message).toContain("~/.local/bin/claude");
    } finally {
      setPrivacy(false);
    }
  });

  test("no warning whose facts may name a path sends one, nor the name of the home folder, to another device or in privacy mode", () => {
    const own = process.env.HOME!;
    const path = `${own}/.local/bin/claude`;
    const base = { now: 0, transcriptExists: true, vaultCopy: true, cleanupPeriodDays: 30, transcriptMtimeMs: null, contextPct: null, resumeBroken: false, brainFailure: null, claudeVersion: "9.0.0", managedBlocking: [], crashMaxResumes: 3 };
    const rec = (o: object) => ({ id: "s1", transcriptPath: null, exit: null, restarts: [], pid: null, mode: "chat", conn: null, ...o }) as unknown as ManagerRecord;
    const claude = { path, checkedAt: null, readError: null, installs: [] };
    const sent = [
      ...health(rec({ exit: { code: 1, signal: null, at: "x", reason: "startup-failed", detail: `spawn ${path} ENOENT, see https://example.com/help/a` } }), { ...base, brainFailure: `cannot write ${own}/brain.json` }),
      ...health(rec({ note: "n", unread: { his: 1, said: `read ${own}/notes.md and /compact` } }), base),
      ...health(rec({}), { ...base, claude: { ...claude, readError: `${path} --version timed out in ${own}` } }),
      ...health(rec({}), { ...base, claude: { ...claude, installs: [{ path: `${own}/claude`, method: "native", version: "9.0.0", wins: true }, { path, method: "native", version: "9.0.1", wins: false }] } }),
    ];
    expect(sent.map((w) => w.code)).toEqual(["startup-failed", "brain-failing", "message-unsent", "claude-version-unknown", "claude-shadowed"]);
    for (const w of sent) expect([w.code, JSON.stringify(w.facts ?? {}).includes(own)]).toEqual([w.code, true]); // there is something to hide
    expect(withHealthLinks(sent, true).map((w) => [w.message, w.facts])).toEqual(sent.map((w) => [w.message, w.facts])); // this computer, no privacy: as they are
    const clean = (local: boolean) => {
      const out = withHealthLinks(sent, local);
      const json = JSON.stringify(out);
      expect(json).not.toContain(own);
      expect(json).not.toContain(basename(own));
      expect(json).not.toMatch(/(?<![\w.~:/#])\/(?:[^\s/()"]+\/)+/);
      return out;
    };
    const far = clean(false);
    expect(far[0]).toMatchObject({ message: "Startup failed: spawn claude ENOENT, see https://example.com/help/a", facts: { detail: "spawn claude ENOENT, see https://example.com/help/a" } });
    expect(far[2]!.facts).toMatchObject({ said: "read notes.md and /compact" });
    expect(far[4]!.facts).toMatchObject({ used: "claude", usedDir: "~", newer: "claude", newerDir: "bin" });
    setPrivacy(true);
    try {
      expect(clean(true)[4]!.facts).toMatchObject({ used: "~/claude", newer: "~/.local/bin/claude", newerDir: "~/.local/bin" });
      clean(false);
    } finally {
      setPrivacy(false);
    }
  });
});
