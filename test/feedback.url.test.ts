import { afterEach, describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { configPath } from "../src/config/config.store.ts";
import { assertUrlUsable, isLoopbackUrl } from "../src/feedback/feedback.config.ts";
import { urlToRemotes } from "../src/feedback/feedback.remotes.ts";
import { openNodesDb } from "../src/nodes/nodes.db.ts";
import { runFeedbackUrl } from "../src/nodes/nodes.feedback.command.ts";
import { sshArgv, type RunSsh, type SshResult } from "../src/nodes/nodes.ssh.ts";
import { useTempHome } from "./test.home.ts";

// Use on all remotes: the laptop gives every registered remote its feedback server over ssh, and the remote verb
// `nodes feedback-url` saves it there as the owner.

useTempHome();
afterEach(() => { delete process.env.CLAUDECODE; });
const LOCAL_URL = "http://127.0.0.1:9"; // test-only: under test only a loopback server is accepted
const ok = (stdout: string): SshResult => ({ code: 0, stdout, stderr: "", timedOut: false, authFailed: false });
const saved = () => JSON.parse(readFileSync(configPath(), "utf8")) as Record<string, unknown>;

describe("urlToRemotes (on the laptop)", () => {
  test("one ssh call per remote, without the agent guard, with a result per remote", async () => {
    const db = openNodesDb();
    for (const n of ["lab", "noc", "down"]) db.run("INSERT INTO nodes (name, alias, addedAt, state) VALUES (?,?,1,'ok')", [n, `${n}-ssh`]);
    const calls: [string, string[]][] = [];
    const ssh: RunSsh = async (alias, remote) => {
      calls.push([alias, remote]);
      if (alias === "down-ssh") return { code: 255, stdout: "", stderr: "ssh: connect to host down: Connection refused", timedOut: false, authFailed: false };
      return alias === "lab-ssh" ? ok(JSON.stringify({ feedbackUrl: remote[2] })) : ok("{}");
    };
    const results = await urlToRemotes({ db, ssh }, LOCAL_URL);
    db.close();
    expect(calls.map(([, r]) => r)).toEqual([["nodes", "feedback-url", LOCAL_URL], ["nodes", "feedback-url", LOCAL_URL], ["nodes", "feedback-url", LOCAL_URL]]);
    expect(results).toEqual([
      { node: "down", ok: false, reason: expect.stringContaining("down-ssh") },
      { node: "lab", ok: true, url: LOCAL_URL },
      { node: "noc", ok: false, reason: "noc-ssh did not confirm the new address" },
    ]);
    expect(sshArgv("n", ["nodes", "feedback-url", LOCAL_URL])[8]).not.toContain("CLAUDECODE");
  });

  test("no saved address sends `default`, so the remotes go back to the built-in server", async () => {
    const db = openNodesDb();
    db.run("INSERT INTO nodes (name, alias, addedAt, state) VALUES ('noc','noc-ssh',1,'ok')");
    const seen: string[][] = [];
    await urlToRemotes({ db, ssh: async (_a, remote) => (seen.push(remote), ok('{"feedbackUrl":"x"}')) }, null);
    db.close();
    expect(seen).toEqual([["nodes", "feedback-url", "default"]]);
  });
});

describe("the address check", () => {
  test("refuses a user name or password in the address, without echoing it", () => {
    for (const bad of ["http://owner:s3cret-pw@127.0.0.1:9", "http://owner@127.0.0.1:9"]) {
      const err = (() => { try { assertUrlUsable(bad); return null; } catch (e) { return e as Error; } })();
      expect(err?.message).toContain("must not contain a user name or password");
      expect(err?.message).not.toContain("s3cret");
    }
    expect(() => assertUrlUsable(LOCAL_URL)).not.toThrow();
  });

  test("isLoopbackUrl: localhost, 127.0.0.1 and [::1] are loopback; a public host or junk is not", () => {
    for (const u of ["http://localhost:8080", "http://127.0.0.1:9/x", "http://[::1]:9"]) expect([u, isLoopbackUrl(u)]).toEqual([u, true]);
    for (const u of ["https://feedback.example.com", "not a url"]) expect([u, isLoopbackUrl(u)]).toEqual([u, false]);
  });
});

describe("nodes feedback-url (on the remote)", () => {
  test("saves the address as the owner and prints the new value; `default` resets it", async () => {
    const printed: string[] = [];
    expect(await runFeedbackUrl([LOCAL_URL], undefined, (l) => void printed.push(l))).toBe(0);
    expect(saved().feedbackUrl).toBe(LOCAL_URL);
    expect(await runFeedbackUrl(["default"], undefined, (l) => void printed.push(l))).toBe(0);
    expect(saved()).not.toHaveProperty("feedbackUrl");
    expect(JSON.parse(printed[0]!)).toEqual({ feedbackUrl: LOCAL_URL });
    expect(JSON.parse(printed[1]!).feedbackUrl).toMatch(/^https:\/\//);
  });

  test("refuses an agent, a missing or extra argument, and an unusable address", async () => {
    const set = async () => { throw new Error("must not be called"); };
    await expect(runFeedbackUrl([], set)).rejects.toThrow(/expected one URL/);
    await expect(runFeedbackUrl([LOCAL_URL, "x"], set)).rejects.toThrow(/expected one URL/);
    await expect(runFeedbackUrl(["ftp://example.invalid"])).rejects.toThrow(/https/);
    await expect(runFeedbackUrl(["http://owner:pw@127.0.0.1:9"])).rejects.toThrow(/user name or password/);
    process.env.CLAUDECODE = "1";
    await expect(runFeedbackUrl([LOCAL_URL], set)).rejects.toThrow(/owner-only/);
  });
});
