import { describe, expect, test } from "bun:test";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { health } from "../src/host/health.ts";
import { healthContext, MIN_CLAUDE, readClaudeVersion, readPolicyInstalled, type HostFacts } from "../src/host/health.context.ts";
import type { ManagerRecord } from "../src/host/host.types.ts";
import { exitRecord } from "../src/host/manager.spawn.ts";
import { vaultDir } from "../src/host/vault.ts";
import { loadConfig, saveConfig } from "../src/config/config.store.ts";
import { saveManifest } from "../src/install/install.manifest.ts";
import { useTempHome } from "./test.home.ts";

const home = useTempHome();
const ID = "6f1f3c2e-8a4b-4f6d-9c1e-2b7a5d3e4f10"; // test-only
const facts: HostFacts = { claudeVersion: MIN_CLAUDE, policyInstalled: true, crashMaxResumes: 3 };
const rec = (over: Partial<ManagerRecord> = {}): ManagerRecord => ({
  id: ID, cwd: "/p", projectKey: "-p", brainKey: "-p", agent: "manager", mode: "chat", pinned: true, status: "waiting", transcriptPath: null,
  createdAt: "2026-11-28T00:00:00Z", lastEventAt: null, pid: null, exit: null, restarts: [], ...over,
});
const codes = (r: ManagerRecord, f: HostFacts = facts) => health(r, healthContext(r, f)).map((w) => w.code);

describe("host health context", () => {
  test("the tested version passes; an older or unknown one warns only when known", () => {
    expect(codes(rec())).toEqual([]);
    expect(codes(rec(), { ...facts, claudeVersion: "2.1.331" })).toEqual(["claude-outdated"]);
    expect(codes(rec(), { ...facts, claudeVersion: null })).toEqual([]);
  });

  test("a policy that is on but not applied warns", () => {
    expect(codes(rec(), { ...facts, policyInstalled: false })).toEqual(["policy-missing"]);
  });

  test("a recorded transcript that is gone warns, and the vault copy picks the action", () => {
    const missing = rec({ transcriptPath: join(home.home, "gone.jsonl") });
    expect(codes(missing)).toEqual(["session-missing-no-vault"]);
    mkdirSync(vaultDir(), { recursive: true });
    writeFileSync(join(vaultDir(), `${ID}.jsonl`), "{}\n");
    expect(codes(missing)).toEqual(["session-missing"]);
    const present = join(home.home, "here.jsonl");
    writeFileSync(present, "{}\n");
    expect(codes(rec({ transcriptPath: present }))).toEqual([]);
  });

  test("readClaudeVersion parses the output; a missing claude is null", async () => {
    expect(await readClaudeVersion(async () => "2.1.340 (Claude Code)\n")).toBe("2.1.340");
    expect(await readClaudeVersion(async () => null)).toBeNull();
  });

  test("readPolicyInstalled is false only for a policy turned on but not applied", async () => {
    expect(await readPolicyInstalled()).toBe(true); // no policy set up: the owner's choice, no warning
    const policy = { enabled: true, preset: "balanced", scope: "user", overrides: {}, escalate: true } as never;
    await saveConfig({ ...(await loadConfig()), policy });
    expect(await readPolicyInstalled()).toBe(false);
    await saveManifest({ version: 1, installs: {}, policy: { settingsPath: "/s", entries: [], hook: null, keys: {}, compiledPath: "/c", appliedAt: "2026-11-28T00:00:00Z" } });
    expect(await readPolicyInstalled()).toBe(true);
    await saveManifest({ version: 1, installs: {} });
    await saveConfig({ ...(await loadConfig()), policy: { ...(policy as object), enabled: false } as never });
    expect(await readPolicyInstalled()).toBe(true);
  });
});

describe("exitRecord", () => {
  const at = new Date("2026-11-28T10:00:00Z");
  const exit = (reason: Parameters<typeof exitRecord>[0]["reason"]) => ({ code: 1, signal: null, reason, stderrTail: "" });
  test("a missing transcript stays missing-transcript, not crash", () => {
    expect(exitRecord(exit("missing-transcript"), null, at)).toMatchObject({ status: "exited", record: { reason: "missing-transcript" } });
  });
  test("crash and bg-session keep their reasons; our own stop suspends", () => {
    expect(exitRecord(exit("crash"), null, at).record.reason).toBe("crash");
    expect(exitRecord(exit("bg-session"), null, at).record.reason).toBe("bg-session");
    expect(exitRecord(exit("missing-transcript"), "owner", at)).toMatchObject({ status: "suspended", record: { reason: "owner" } });
  });
});
