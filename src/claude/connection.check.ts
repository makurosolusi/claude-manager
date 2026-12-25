import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { appDir } from "../app.paths.ts";
import { writeSecretFile } from "./connection.file.ts";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { defaultRun, logAiCall, ONESHOT_ENV, OneshotError, whyOf, type AiWhy, type OneshotRun } from "./claude.oneshot.ts";
import { BRAIN_RUN_ENV } from "./run.env.ts";
import { routeEnv } from "../gateway/gateway.env.ts";
import { CliError } from "../cli.error.ts";
import { resolveClaudeBin } from "./claude.bin.ts";
import { readList } from "./connection.store.ts";
import { entryFp } from "./connection.fingerprint.ts";
import type { ConnEntry, ConnErrorClass, ConnTestResult } from "./connections.types.ts";

export const TEST_TIMEOUT_MS = 45_000;
/** Spend cap for the one "ping" turn. */
export const TEST_BUDGET_USD = 0.05;
/** Minimum quiet time after a test; tests spend the owner's tokens and contact a remote host. */
export const TEST_COOLDOWN_MS = 10_000;
/** The test is refused (429): one is running, or the last one ended less than TEST_COOLDOWN_MS ago. */
export class TestThrottledError extends Error {
  constructor() {
    super("A connection test just ran. Wait a few seconds and try again.");
    this.name = "TestThrottledError";
  }
}
let running = false;
/** Per host, across processes (dashboard and `connection test`): the last test's start or end time, ms. No secret. */
const stampPath = () => join(appDir(), "connection-test.stamp");
function lastTestAt(): number {
  try {
    return Number(readFileSync(stampPath(), "utf8")) || 0;
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === "ENOENT") return 0;
    throw new Error(`read ${stampPath()}: ${(err as Error).message}`, { cause: err });
  }
}
const stamp = () => writeSecretFile(stampPath(), String(Date.now()));
/** Test hook: forgets the running flag and the cooldown. */
export const resetTestGate = (): void => {
  running = false;
  rmSync(stampPath(), { force: true });
};
/** Compatibility name for ConnTestResult. */
export type TestResult = ConnTestResult;
export interface TestInput { id?: unknown }

/** The class of a failed ping, matched from `detail` (remote or stderr text, never shown). */
export function classify(detail: string): ConnErrorClass {
  if (/\b402\b|billing|credit balance/i.test(detail)) return "billing"; // before "quota": a 402 "insufficient quota" is no usage limit
  if (/\b(401|403)\b|unauthor|invalid.*(key|token)|authentication|permission/i.test(detail)) return "auth";
  if (/\b429\b|rate.?limit|usage limit|quota/i.test(detail)) return "rate_limit";
  if (/\b404\b/.test(detail)) return "not_found";
  if (/\b5\d\d\b|overloaded|internal server error|bad gateway/i.test(detail)) return "server";
  if (/ENOTFOUND|ECONNREFUSED|ECONNRESET|EAI_AGAIN|unable to connect|fetch failed|certificate|self.signed/i.test(detail)) return "network";
  if (/timed out/i.test(detail)) return "timeout";
  return "unknown";
}

const CLASS_MESSAGE: Record<ConnErrorClass, string> = {
  auth: "The endpoint rejected the token. Check the token and try again.",
  billing: "No balance left on the account behind this token. Top it up; it is checked again by itself.",
  rate_limit: "The endpoint answered with a usage limit (429). The token works; try again after its reset time.",
  not_found: "The endpoint answered, but not like an Anthropic API. Check the base URL (often it should not end in /v1), or set the API type to OpenAI-compatible.",
  server: "The endpoint had a server error (5xx). Try again later.",
  network: "Could not reach the base URL. Check the address and your network.",
  timeout: "No answer in time. Check the base URL and that the endpoint is running.",
  unknown: "Claude Code could not complete a test request. Check the base URL and the token.",
};

/** Fixed plain-language cause for a failed ping: an endpoint cannot put its own words, or our token, on the page. */
export function explain(detail: string): string {
  const cls = classify(detail);
  return cls === "unknown" && /ENOENT|not found.*claude|spawn/i.test(detail) ? "The claude command was not found on this machine." : CLASS_MESSAGE[cls];
}

/**
 * Proves Claude Code works through saved token connection `input.id`: one isolated `claude -p` turn (no tools, no
 * settings, no session saved) with its URL and token. Never returns or logs the token. Health is not marked here (the
 * caller records the result). `signal` kills the turn (the host is stopping).
 */
export async function testConnection(input: TestInput, o: PingOptions = {}): Promise<TestResult> {
  if (typeof input.id !== "string" || !input.id) throw new CliError("id: expected a connection id from the list");
  const entry = readList().entries.find((e) => e.id === input.id);
  if (!entry) throw new CliError(`connection ${input.id} not found; reload the list`, 1, "not_found");
  if (entry.kind !== "token") throw new CliError("only token connections can be tested here; the Claude login is checked on the Claude page");
  if (running || Date.now() - lastTestAt() < TEST_COOLDOWN_MS) throw new TestThrottledError();
  stamp(); // another process starting a test now sees this one
  running = true;
  try {
    return await ping(entry, o);
  } finally {
    running = false;
    stamp();
  }
}

/**
 * The host's own cheap check of `entry` (token or login): the same one-turn ping as the owner's Test, outside its
 * cooldown, so an automatic check never refuses the owner's Test button nor is refused by it. The caller paces it
 * (connection.probe.ts).
 */
export const probeConnection = (entry: ConnEntry, o: PingOptions = {}): Promise<TestResult> => ping(entry, o);

export interface PingOptions { claudeBin?: string; run?: OneshotRun; signal?: AbortSignal }

/** One isolated `claude -p` turn through `entry`; never returns or logs the token. */
async function ping(entry: ConnEntry, o: PingOptions): Promise<TestResult> {
  const env: Record<string, string> = {};
  for (const [k, v] of Object.entries(routeEnv(process.env, entry))) if (v !== undefined) env[k] = v;
  env[ONESHOT_ENV] = "1";
  env[BRAIN_RUN_ENV] = "1";
  const argv = [o.claudeBin ?? resolveClaudeBin().path, "-p", "--output-format", "json", "--no-session-persistence", "--max-budget-usd", String(TEST_BUDGET_USD), "--tools", "", "--setting-sources", ""];
  const cwd = mkdtempSync(join(tmpdir(), "cm-conn-"));
  const fp = entryFp(entry);
  const started = performance.now();
  const ended = logAiCall("connection_check", "", TEST_TIMEOUT_MS); // no --model: the answer names the one used
  let envelope: { is_error?: boolean; result?: unknown; total_cost_usd?: unknown; modelUsage?: object } | undefined;
  const done = (ok: boolean, detail: string, why: AiWhy | null = ok ? null : whyOf(detail)): TestResult => {
    const cost = envelope?.total_cost_usd;
    ended({ why, costUsd: typeof cost === "number" ? cost : null, model: Object.keys(envelope?.modelUsage ?? {})[0] });
    return {
      ok, message: ok ? "Connected. Claude Code answered through this endpoint." : explain(detail), fp,
      latencyMs: Math.round(performance.now() - started), errorClass: ok ? null : classify(detail),
    };
  };
  try {
    const res = await (o.run ?? defaultRun)(argv, { cwd, env, stdin: "ping", timeoutMs: TEST_TIMEOUT_MS, ...(o.signal ? { signal: o.signal } : {}) });
    try {
      envelope = JSON.parse(res.stdout);
    } catch {
      envelope = undefined; // not JSON: the failure text below comes from stderr or the raw output
    }
    if (res.code === 0 && envelope && !envelope.is_error) return done(true, "");
    const detail = typeof envelope?.result === "string" ? envelope.result : res.stderr || res.stdout;
    return done(false, detail, res.code === 0 && !envelope ? "bad_answer" : whyOf(detail));
  } catch (err) {
    return done(false, err instanceof OneshotError ? err.cause : (err as Error).message);
  } finally {
    rmSync(cwd, { recursive: true, force: true });
  }
}
