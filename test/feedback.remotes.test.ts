import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { applyToRemotes, remoteTokens, reportStuckQueue } from "../src/feedback/feedback.remotes.ts";
import { setRole } from "../src/feedback/feedback.roles.ts";
import { readDeviceMap } from "../src/feedback/feedback.tokens.ts";
import { ADMIN_TOKEN_NAME, DEVICE_TOKEN_NAME } from "../src/feedback/feedback.types.ts";
import type { QueueStatus } from "../src/feedback/feedback.view.types.ts";
import { openNodesDb } from "../src/nodes/nodes.db.ts";
import { runFeedbackToken, type FeedbackTokenDeps } from "../src/nodes/nodes.feedback.command.ts";
import { joinRole } from "../src/nodes/nodes.role.ts";
import type { RunSsh, SshOpts, SshResult } from "../src/nodes/nodes.ssh.ts";
import { FAKE_ADMIN, setupFeedbackEnv, startFakeServer, type Fake } from "./feedback.fixture.ts";
import { useTempHome } from "./test.home.ts";

useTempHome();
let restore: (() => void) | null = null;
afterEach(() => { restore?.(); restore = null; });

const ok = (stdout: string): SshResult => ({ code: 0, stdout, stderr: "", timedOut: false, authFailed: false });
const seed = (...names: string[]) => {
  const db = openNodesDb();
  for (const n of names) db.run("INSERT INTO nodes (name, alias, addedAt, state) VALUES (?,?,1,'ok')", [n, `${n}-ssh`]);
  return db;
};
/** A fake ssh runner that records every call; `answer` decides per alias. */
function fakeSsh(answer: (alias: string, opts: SshOpts) => SshResult) {
  const calls: { alias: string; remote: string[]; opts: SshOpts }[] = [];
  const ssh: RunSsh = async (alias, remote, opts) => { calls.push({ alias, remote, opts }); return answer(alias, opts); };
  return { ssh, calls };
}

describe("Apply to all remotes", () => {
  test("each remote gets its own token on stdin, never in argv or the result; new devices come back as one server line", async () => {
    restore = setupFeedbackEnv("http://127.0.0.1:1", {}).restore;
    const db = seed("noc", "lab box"); // a name with a space becomes the device name "lab-box"
    const { ssh, calls } = fakeSsh(() => ok('{"stored":true}\n'));
    const r = await applyToRemotes({ db, ssh }, "laptop");
    const map = await readDeviceMap();
    expect(Object.keys(map).sort()).toEqual(["lab-box", "noc"]);
    expect(r.results).toEqual([{ node: "lab box", ok: true }, { node: "noc", ok: true }]);
    expect(r.line).toMatch(/^FEEDBACK_DEVICE_TOKENS=/);
    expect(r.line).toContain(`noc:${map.noc}`);
    expect(r.line).toContain(`lab-box:${map["lab-box"]}`);
    expect(calls.map((c) => [c.alias, c.remote, c.opts.stdin])).toEqual([["lab box-ssh", ["nodes", "feedback-token"], map["lab-box"]], ["noc-ssh", ["nodes", "feedback-token"], map.noc]]);
    expect(map.noc).not.toBe(map["lab-box"]);
    expect(JSON.stringify(r.results)).not.toContain(map.noc!);
    // A second Apply reuses the tokens: no new server line.
    const again = await applyToRemotes({ db, ssh }, "laptop");
    expect(again.line).toBeNull();
    expect(calls.at(-1)!.opts.stdin).toBe(map.noc);
    expect(await remoteTokens(db)).toEqual([{ name: "lab box", hasToken: true, role: null }, { name: "noc", hasToken: true, role: null }]);
    db.close();
  });

  test("failures are reported per remote, and a token the remote echoes is cut out", async () => {
    restore = setupFeedbackEnv("http://127.0.0.1:1", {}).restore;
    const db = seed("old", "deny", "echo", "fine");
    const { ssh } = fakeSsh((alias, opts) => {
      if (alias === "old-ssh") return { ...ok(""), code: 1, stderr: 'error: unknown nodes subcommand "feedback-token"' };
      if (alias === "deny-ssh") return { ...ok(""), code: 255, stderr: "Permission denied (publickey).", authFailed: true };
      if (alias === "echo-ssh") return { ...ok(""), code: 1, stderr: `vault said no to ${opts.stdin}` };
      return ok('{"stored":true}');
    });
    const r = await applyToRemotes({ db, ssh }, "laptop");
    const by = Object.fromEntries(r.results.map((x) => [x.node, x]));
    expect(by.fine).toEqual({ node: "fine", ok: true });
    expect(by.old!.reason).toContain("too old for this; update it there");
    expect(by.deny!.reason).toContain("ssh authentication failed");
    expect(by.echo!.reason).toContain("[token]");
    const map = await readDeviceMap();
    for (const t of Object.values(map)) expect(JSON.stringify(r.results)).not.toContain(t);
    db.close();
  });

  test("a remote that becomes this computer's device name is refused before anything is generated or sent", async () => {
    restore = setupFeedbackEnv("http://127.0.0.1:1", {}).restore;
    const db = seed("noc", "Laptop!");
    const { ssh, calls } = fakeSsh(() => ok('{"stored":true}'));
    await expect(applyToRemotes({ db, ssh }, "Laptop")).rejects.toThrow(/this computer and the remote "Laptop!" both become device "Laptop"; rename/);
    expect(calls).toEqual([]);
    expect(await readDeviceMap()).toEqual({});
    db.close();
  });

  test("no remotes: nothing is generated and no ssh runs", async () => {
    restore = setupFeedbackEnv("http://127.0.0.1:1", {}).restore;
    const db = openNodesDb();
    const { ssh, calls } = fakeSsh(() => ok(""));
    expect(await applyToRemotes({ db, ssh }, "laptop")).toEqual({ results: [], line: null });
    expect(calls).toEqual([]);
    expect(await remoteTokens(db)).toEqual([]);
    db.close();
  });
});

describe("roles and enrollment in Apply", () => {
  let fake: Fake;
  beforeEach(() => { fake = startFakeServer(); });
  afterEach(() => fake.stop());

  test("an Admin computer enrolls new remotes with the server (no env line); a role goes as {device, admin} on stdin, none as the raw token", async () => {
    restore = setupFeedbackEnv(fake.url, { [ADMIN_TOKEN_NAME]: FAKE_ADMIN }).restore;
    const db = seed("boss", "helper", "plain");
    setRole(db, "boss", "admin");
    setRole(db, "helper", "reporter");
    const { ssh, calls } = fakeSsh(() => ok('{"stored":true,"sent":2,"waiting":0}'));
    const r = await applyToRemotes({ db, ssh }, "laptop");
    expect(r.line).toBeNull();
    expect(fake.enrolled.sort()).toEqual(["boss", "helper", "plain"]);
    const map = await readDeviceMap();
    const stdin = Object.fromEntries(calls.map((c) => [c.alias, c.opts.stdin!]));
    expect(JSON.parse(stdin["boss-ssh"]!)).toEqual({ device: map.boss, admin: FAKE_ADMIN });
    expect(JSON.parse(stdin["helper-ssh"]!)).toEqual({ device: map.helper, admin: null });
    expect(stdin["plain-ssh"]).toBe(map.plain!);
    for (const c of calls) expect(c.remote).toEqual(["nodes", "feedback-token"]);
    expect(r.results).toEqual(["boss", "helper", "plain"].map((node) => ({ node, ok: true, sent: 2, waiting: 0 })));
    for (const t of [FAKE_ADMIN, ...Object.values(map)]) expect(JSON.stringify(r)).not.toContain(t);
    expect(await remoteTokens(db)).toEqual([{ name: "boss", hasToken: true, role: "admin" }, { name: "helper", hasToken: true, role: "reporter" }, { name: "plain", hasToken: true, role: null }]);
    db.close();
  });

  test("a server without enrollment (404) falls back to tokens made here and the env line", async () => {
    restore = setupFeedbackEnv(fake.url, { [ADMIN_TOKEN_NAME]: FAKE_ADMIN }).restore;
    fake.enrollStatus = 404;
    const db = seed("noc");
    const { ssh } = fakeSsh(() => ok('{"stored":true}'));
    const r = await applyToRemotes({ db, ssh }, "laptop");
    expect(r.results).toEqual([{ node: "noc", ok: true }]);
    expect(r.line).toContain(`noc:${(await readDeviceMap()).noc}`);
    db.close();
  });

  test("Admin needs this computer's admin token; a remote too old for roles is named; Enroll replaces a remote's token", async () => {
    restore = setupFeedbackEnv(fake.url, {}).restore;
    const db = seed("boss", "old");
    setRole(db, "boss", "admin");
    setRole(db, "old", "reporter");
    const { ssh } = fakeSsh((alias) => (alias === "old-ssh" ? { ...ok(""), code: 1, stderr: "error: nodes feedback-token: stdin is not a device token (16 to 512 characters)" } : ok('{"stored":true}')));
    const r = await applyToRemotes({ db, ssh }, "laptop");
    expect(r.results[0]).toEqual({ node: "boss", ok: false, reason: "this computer holds no admin token, so it cannot make boss an Admin" });
    expect(r.results[1]!.reason).toContain("too old for feedback roles; update it there");
    expect(() => setRole(db, "ghost", "admin")).toThrow(/unknown node "ghost"/);
    restore();
    restore = setupFeedbackEnv(fake.url, { [ADMIN_TOKEN_NAME]: FAKE_ADMIN }).restore;
    const before = (await readDeviceMap()).old;
    const again = await applyToRemotes({ db, ssh: fakeSsh(() => ok('{"stored":true}')).ssh }, "laptop", { only: "old", reenroll: true });
    expect(again.results).toEqual([{ node: "old", ok: true }]);
    expect(fake.enrolled).toEqual(["old"]);
    expect((await readDeviceMap()).old).not.toBe(before);
    db.close();
  });

  test("re-enroll whose push fails says the remote has no working token until the next Apply; a plain Apply failure does not", async () => {
    restore = setupFeedbackEnv(fake.url, { [ADMIN_TOKEN_NAME]: FAKE_ADMIN }).restore;
    const db = seed("noc");
    const down = fakeSsh(() => ({ ...ok(""), code: 255, stderr: "ssh: connect to host noc port 22: Connection refused" })).ssh;
    const first = await applyToRemotes({ db, ssh: down }, "laptop");
    expect(first.results[0]!.reason).not.toContain("no working token");
    const again = await applyToRemotes({ db, ssh: down }, "laptop", { only: "noc", reenroll: true });
    expect(again.line).toBeNull();
    expect(again.results).toEqual([{ node: "noc", ok: false, reason: expect.stringContaining("the server already replaced noc's old token, so it has no working token until the next Apply succeeds") }]);
    for (const t of Object.values(await readDeviceMap())) expect(JSON.stringify(again)).not.toContain(t);
    db.close();
  });
});

describe("nodes feedback-token (on the remote)", () => {
  const TOKEN = "Abc_def-0123456789abcdefXYZ"; // test-only
  const ADMIN = "Admin_token-0123456789abcdefXYZ"; // test-only
  const deps = (input: string) => {
    const stored: [string, string][] = [];
    const removed: string[] = [];
    const printed: string[] = [];
    const d: FeedbackTokenDeps = {
      read: async () => input, store: async (n, v) => void stored.push([n, v]), remove: async (n) => void removed.push(n),
      send: async () => ({ sent: 3, queue: { waiting: 1 } }), print: (l) => void printed.push(l),
    };
    return { stored, removed, printed, d };
  };

  test("stores the stdin token as the device token, sends the queue at once and prints only the counts", async () => {
    const t = deps(`${TOKEN}\n`);
    expect(await runFeedbackToken([], t.d)).toBe(0);
    expect(t.stored).toEqual([[DEVICE_TOKEN_NAME, TOKEN]]);
    expect(t.removed).toEqual([]); // a raw token (older dashboard) leaves the admin token alone
    expect(t.printed).toEqual(['{"stored":true,"sent":3,"waiting":1}']);
  });

  test("a role message makes this node an Admin (stores the admin token) or a Reporter (removes it), never echoing either", async () => {
    const admin = deps(JSON.stringify({ device: TOKEN, admin: ADMIN }));
    await runFeedbackToken([], admin.d);
    expect(admin.stored).toEqual([[DEVICE_TOKEN_NAME, TOKEN], [ADMIN_TOKEN_NAME, ADMIN]]);
    const reporter = deps(JSON.stringify({ device: TOKEN, admin: null }));
    await runFeedbackToken([], reporter.d);
    expect(reporter.stored).toEqual([[DEVICE_TOKEN_NAME, TOKEN]]);
    expect(reporter.removed).toEqual([ADMIN_TOKEN_NAME]);
    for (const p of [...admin.printed, ...reporter.printed]) expect(p).not.toMatch(new RegExp(`${TOKEN}|${ADMIN}`));
    const bad = deps(JSON.stringify({ device: TOKEN, admin: "short" }));
    await expect(runFeedbackToken([], bad.d)).rejects.toThrow(/admin must be an admin token or null/);
    expect(bad.stored).toEqual([]);
  });

  test("a failing queue send still reports the token stored, without the token", async () => {
    const t = deps(TOKEN);
    t.d.send = async () => { throw new Error(`outbox locked near ${TOKEN}`); };
    expect(await runFeedbackToken([], t.d)).toBe(0);
    expect(JSON.parse(t.printed[0]!)).toEqual({ stored: true, sendError: "sending the queue failed: outbox locked near [token]" });
  });

  test("refuses an agent, argv input and a malformed token, storing nothing and never echoing it", async () => {
    const bad = deps("not a token, with spaces:");
    await expect(runFeedbackToken([], bad.d)).rejects.toThrow(/not a device token/);
    await expect(runFeedbackToken([TOKEN], bad.d)).rejects.toThrow(/takes no arguments/);
    process.env.CLAUDECODE = "1";
    try {
      const t = deps(TOKEN);
      const err = await runFeedbackToken([], t.d).catch((e: Error) => e);
      expect(String(err)).toMatch(/owner-only/);
      expect(t.stored).toEqual([]);
    } finally {
      delete process.env.CLAUDECODE;
    }
    expect(bad.stored).toEqual([]);
    expect(bad.printed).toEqual([]);
  });

  test("a vault failure is reported without the token", async () => {
    const t = deps(TOKEN);
    t.d.store = async () => { throw new Error(`keychain refused ${TOKEN}`); };
    const err = (await runFeedbackToken([], t.d).catch((e: Error) => e)) as Error;
    expect(err.message).toContain("could not store");
    expect(err.message).not.toContain(TOKEN);
  });
});

describe("a node reports a stuck queue once per reason", () => {
  const q = (over: Partial<QueueStatus>): QueueStatus => ({ waiting: 2, oldestAt: 1, reason: null, lastError: null, nextAt: 2, ...over });
  const alerts = () => {
    const db = openNodesDb();
    try {
      return db.query<{ kind: string; title: string; body: string }, []>("SELECT kind, title, body FROM outbox ORDER BY rowid").all();
    } finally {
      db.close();
    }
  };

  test("not a node: nothing is reported", () => {
    reportStuckQueue(q({ reason: "no-token" }));
    expect(alerts()).toEqual([]);
  });

  test("one alert per new reason; none while it stays; cleared once the queue drains, so the next stuck spell reports again", () => {
    joinRole("noc", { id: "laptop1", name: "laptop" });
    reportStuckQueue(q({ reason: "no-token" }));
    reportStuckQueue(q({ reason: "no-token" }));
    reportStuckQueue(q({ reason: "unauthorized", lastError: "server answered 401" }));
    reportStuckQueue(q({ reason: "server-error" })); // clears by itself: not reported
    reportStuckQueue(q({ waiting: 0 }));
    reportStuckQueue(q({ reason: "unreachable" }));
    const got = alerts();
    expect(got.map((a) => [a.kind, a.title])).toEqual([
      ["alert", "Feedback queue stuck: no-token"], ["alert", "Feedback queue stuck: unauthorized"], ["alert", "Feedback queue stuck: unreachable"],
    ]);
    expect(got[0]!.body).toContain("Apply to all remotes");
    expect(got[1]!.body).toContain("server answered 401");
  });
});
