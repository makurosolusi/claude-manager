import { expect, test } from "bun:test";
import { sshKeychainLocked, type AuthStatus } from "../src/claude/claude.auth.ts";
import type { AuthState } from "../src/claude/claude.auth.types.ts";
import { HostCallError, HostDownError } from "../src/host/host.client.ts";
import { HOST_BUDGET_MS, HOST_PING_MS, nodeClaudeState, type NodeAuthDeps } from "../src/nodes/nodes.auth.ts";

const status = (state: AuthState): AuthStatus => ({ state, method: null, checkedAt: "2026-12-12T00:00:00.000Z" }); // test-only
let localCalls = 0;
const local = (state: AuthState) => async () => { localCalls++; return status(state); };
const noLocal = async (): Promise<AuthStatus> => { throw new Error("the local check must not run"); };
const up = (hostAuth: NodeAuthDeps["hostAuth"], over: NodeAuthDeps = {}) => nodeClaudeState({ ping: async () => true, hostAuth, local: noLocal, ...over });
const down = (state: AuthState, keychainLocked: boolean) => nodeClaudeState({ ping: async () => false, hostAuth: noLocal, local: local(state), keychainLocked });

test("a running host's answer wins: account or custom API = true, signed out = false, unknown = null", async () => {
  expect(await up(async () => status("signed-in"))).toEqual({ hostRunning: true, claudeSignedIn: true });
  expect(await up(async () => status("connection"))).toEqual({ hostRunning: true, claudeSignedIn: true });
  expect(await up(async () => status("signed-out"))).toEqual({ hostRunning: true, claudeSignedIn: false });
  expect(await up(async () => status("unknown"))).toEqual({ hostRunning: true, claudeSignedIn: null });
});

test("a host whose own session has the keychain locked (started from ssh): signed out or missing is unknown", async () => {
  expect(await up(async () => ({ ...status("signed-out"), locked: true }))).toEqual({ hostRunning: true, claudeSignedIn: null });
  expect(await up(async () => ({ ...status("missing"), locked: true }))).toEqual({ hostRunning: true, claudeSignedIn: null });
  expect(await up(async () => ({ ...status("signed-out"), locked: false }))).toEqual({ hostRunning: true, claudeSignedIn: false });
  expect(await up(async () => ({ ...status("signed-in"), locked: true }))).toEqual({ hostRunning: true, claudeSignedIn: true });
});

test("ping and host answer share one budget well inside the laptop's status timeout", async () => {
  let clock = 0;
  const timeouts: number[] = [];
  const ping = async (ms: number) => { timeouts.push(ms); clock += 1000; return true; };
  const hostAuth = async (ms: number) => { timeouts.push(ms); return status("signed-in"); };
  expect(await nodeClaudeState({ ping, hostAuth, local: noLocal, now: () => clock })).toEqual({ hostRunning: true, claudeSignedIn: true });
  expect(timeouts).toEqual([HOST_PING_MS, HOST_BUDGET_MS - 1000]);
  expect(HOST_BUDGET_MS).toBeLessThanOrEqual(6000);
  const slowPing = async () => { clock += HOST_BUDGET_MS; return true; };
  expect(await nodeClaudeState({ ping: slowPing, hostAuth: noLocal, local: noLocal, now: () => clock })).toEqual({ hostRunning: true, claudeSignedIn: null });
});

test("a host that does not answer is unknown, never false, and the local check is skipped", async () => {
  expect(await up(async () => { throw new HostDownError("did not answer within 11000 ms"); })).toEqual({ hostRunning: true, claudeSignedIn: null });
  expect(await up(async () => { throw new HostCallError("boom", 500); })).toEqual({ hostRunning: true, claudeSignedIn: null });
});

test("an older host without the verb (400) falls back to the local check", async () => {
  localCalls = 0;
  const r = await up(async () => { throw new HostCallError('unknown verb "claude.auth"', 400); }, { local: local("signed-out"), keychainLocked: true });
  expect(r).toEqual({ hostRunning: true, claudeSignedIn: null });
  expect(localCalls).toBe(1);
});

test("host stopped: signed out inside a locked macOS ssh session is unknown; outside it is false", async () => {
  expect(await down("signed-out", true)).toEqual({ hostRunning: false, claudeSignedIn: null });
  expect(await down("signed-out", false)).toEqual({ hostRunning: false, claudeSignedIn: false });
  expect(await down("signed-in", true)).toEqual({ hostRunning: false, claudeSignedIn: true });
  expect(await down("connection", true)).toEqual({ hostRunning: false, claudeSignedIn: true });
  expect(await down("unknown", false)).toEqual({ hostRunning: false, claudeSignedIn: null });
  expect(await down("missing", true)).toEqual({ hostRunning: false, claudeSignedIn: null }); // ssh PATH may hide claude too
  expect(await down("missing", false)).toEqual({ hostRunning: false, claudeSignedIn: false });
});

test("the keychain counts as locked only in an ssh session on macOS", () => {
  expect(sshKeychainLocked("darwin", true)).toBe(true);
  expect(sshKeychainLocked("darwin", false)).toBe(false);
  expect(sshKeychainLocked("linux", true)).toBe(false);
});
