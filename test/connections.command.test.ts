import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { appDir } from "../src/app.paths.ts";
import { resetTestGate } from "../src/claude/connection.check.ts";
import { fingerprint } from "../src/claude/connection.fingerprint.ts";
import { writeList } from "../src/claude/connection.store.ts";
import { getCurrent, markFailure } from "../src/claude/connections.state.ts";
import type { ConnectionsView, ConnEntry, ConnList } from "../src/claude/connections.types.ts";
import { parseEnvPatch } from "../src/claude/env.write.ts";
import { checkConnectionSessions } from "../src/commands/doctor.connection.ts";
import { runConnection } from "../src/commands/connections.command.ts";
import type { ManagerRecord } from "../src/host/host.types.ts";
import { useTempHome } from "./test.home.ts";

useTempHome();
beforeEach(resetTestGate);
const SECRET = "sk-test-secret-token-abcd"; // test-only
const tok = (id: string, token: string, more: Partial<ConnEntry> = {}): ConnEntry => ({ id, name: id.toUpperCase(), kind: "token", baseUrl: "https://proxy.example.test", token, tokenSetAt: "", ...more });
const LIST: ConnList = { version: 2, mode: "auto", setAt: "", source: "ui", entries: [tok("a", SECRET, { expiresOn: "2099-01-01" }), tok("b", "short-tok")] };
const run = async (args: string[]) => {
  const out: string[] = [];
  const code = await runConnection(args, (t) => out.push(t));
  return { code, text: out.join("\n") };
};
const AGENT_ENV = ["CLAUDE_MANAGER_HOST_SESSION", "CLAUDE_CODE_SESSION_ID", "CLAUDECODE"];
const savedEnv = Object.fromEntries(AGENT_ENV.map((k) => [k, process.env[k]]));
beforeEach(() => { for (const k of AGENT_ENV) delete process.env[k]; }); // the owner's own terminal
afterEach(() => {
  for (const k of AGENT_ENV) {
    if (savedEnv[k] === undefined) delete process.env[k];
    else process.env[k] = savedEnv[k];
  }
});

describe("connection command", () => {
  test("list shows name, fingerprint, state and expiry, never a token", async () => {
    writeList(LIST, "none");
    markFailure(LIST.entries[1]!, { kind: "rejected" });
    const { code, text } = await run([]);
    expect(code).toBe(0);
    expect(text).toContain(fingerprint(SECRET));
    expect(text).toMatch(/A\s+anthropic\s+…abcd·\w{8}\s+active/);
    expect(text).toMatch(/B\s+anthropic\s+·\w{8}\s+rejected/);
    expect(text).toContain("2099-01-01");
    expect((await run(["list", "--json"])).text).not.toContain(SECRET);
    for (const t of [text, (await run(["--json"])).text]) expect(t).not.toContain(SECRET);
  });

  test("list has an API column; --json carries api and models", async () => {
    writeList({ ...LIST, entries: [tok("a", SECRET), tok("b", "short-tok", { api: "openai", models: { opus: "gpt-6.2-sol", haiku: "gpt-5.4-mini" } })] }, "none");
    const { text } = await run([]);
    expect(text).toMatch(/NAME\s+API\s+FINGERPRINT/);
    expect(text).toMatch(/A\s+anthropic\s/);
    expect(text).toMatch(/B\s+openai\s/);
    const json = JSON.parse((await run(["--json"])).text) as ConnectionsView;
    expect(json.entries.map((e) => [e.api, e.models])).toEqual([["anthropic", null], ["openai", { opus: "gpt-6.2-sol", haiku: "gpt-5.4-mini" }]]);
  });

  test("use picks the current connection by name; an agent session is refused", async () => {
    writeList(LIST, "none");
    expect((await run(["use", "b"])).text).toContain("Current connection: B");
    expect(getCurrent()).toBe("b");
    process.env.CLAUDE_MANAGER_HOST_SESSION = "m1";
    await expect(run(["use", "a"])).rejects.toThrow(/Only the owner/);
    await expect(run(["use", "nope"])).rejects.toThrow();
  });

  test("an unknown subcommand or missing name is a usage error", async () => {
    await expect(run(["frob"])).rejects.toThrow(/unknown subcommand/);
    await expect(run(["test"])).rejects.toThrow(/needs one connection name/);
  });
});

describe("doctor: sessions on another token", () => {
  const rec = (id: string, conn: ManagerRecord["conn"], status: ManagerRecord["status"] = "waiting") => ({ id, status, conn }) as ManagerRecord;
  test("counts live sessions whose fingerprint differs from the saved one", () => {
    const at = "2026-12-12T00:00:00.000Z";
    const managers = [
      rec("m1", { id: "a", name: "A", fp: fingerprint(SECRET), source: "list", at }),
      rec("m2", { id: "a", name: "A", fp: fingerprint("old-expired-token-x"), source: "list", at }),
      rec("m3", { id: null, name: null, fp: null, source: "settings:local", at }),
      rec("m4", { id: "a", name: "A", fp: fingerprint("old-expired-token-x"), source: "list", at }, "exited"),
    ];
    const c = checkConnectionSessions(managers, LIST);
    expect(c.ok).toBe("warn");
    expect(c.label).toContain("sessions running on a token different from the saved one: 2");
    expect(c.label).toContain("hot swap");
    expect(checkConnectionSessions(managers.slice(0, 1), LIST).ok).toBe(true);
  });
});

describe("settings env block", () => {
  test("setting a connection variable in settings env is refused at every scope; removing is allowed", () => {
    for (const scope of ["user", "project", "local"] as const) {
      for (const name of ["ANTHROPIC_AUTH_TOKEN", "ANTHROPIC_API_KEY", "anthropic_base_url"]) {
        expect(() => parseEnvPatch({ name, value: "x", confirm: true }, scope)).toThrow(/Settings › Claude › Connections/);
      }
      expect(parseEnvPatch({ name: "ANTHROPIC_AUTH_TOKEN", value: null }, scope)).toEqual({ name: "ANTHROPIC_AUTH_TOKEN", value: null });
    }
  });
});

describe("connection test from the CLI", () => {
  test("owner only, and throttled per host by a stamp another process sees", async () => {
    writeList(LIST, "none");
    process.env.CLAUDE_MANAGER_HOST_SESSION = "m1";
    await expect(run(["test", "a"])).rejects.toThrow(/Only the owner/);
    delete process.env.CLAUDE_MANAGER_HOST_SESSION;
    writeFileSync(join(appDir(), "connection-test.stamp"), String(Date.now())); // a test just ran in the dashboard
    await expect(run(["test", "a"])).rejects.toThrow(/just ran/);
  });
});
