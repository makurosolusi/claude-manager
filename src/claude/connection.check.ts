import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { BRAIN_RUN_ENV, defaultRun, ONESHOT_ENV, OneshotError, type OneshotRun } from "./claude.oneshot.ts";
import { connectionEnv } from "./connection.env.ts";
import { parseBaseUrl, parseToken } from "./connection.parse.ts";
import { readConnection } from "./connection.store.ts";

export const TEST_TIMEOUT_MS = 45_000;
/** Spend cap for the one "ping" turn. */
export const TEST_BUDGET_USD = 0.05;
const DETAIL_CHARS = 200;
export interface TestResult { ok: boolean; message: string }
export interface TestInput { baseUrl?: unknown; token?: unknown }

/** Plain-language cause for a failed ping; `detail` is already scrubbed of the token. */
export function explain(detail: string): string {
  if (/\b(401|403)\b|unauthor|invalid.*(key|token)|authentication/i.test(detail)) return "The endpoint rejected the token. Check the token and try again.";
  if (/\b404\b/.test(detail)) return "The endpoint answered, but not like an Anthropic API. Check the base URL (often it should not end in /v1).";
  if (/ENOTFOUND|ECONNREFUSED|ECONNRESET|EAI_AGAIN|unable to connect|fetch failed|certificate|self.signed/i.test(detail)) return "Could not reach the base URL. Check the address and your network.";
  if (/timed out/i.test(detail)) return "No answer in time. Check the base URL and that the endpoint is running.";
  if (/ENOENT|not found.*claude|spawn/i.test(detail)) return "The claude command was not found on this machine.";
  return `Claude Code could not complete a test request${detail ? `: ${detail}` : ""}`;
}

/**
 * Proves Claude Code works through the connection: one isolated `claude -p` turn (no tools, no settings, no session saved)
 * with the draft URL and token, or the saved ones when a field is omitted. Never returns or logs the token.
 */
export async function testConnection(input: TestInput, o: { claudeBin?: string; run?: OneshotRun } = {}): Promise<TestResult> {
  const saved = readConnection();
  const baseUrl = parseBaseUrl(input.baseUrl ?? saved?.baseUrl);
  const token = parseToken(input.token ?? saved?.token);
  const env: Record<string, string> = {};
  for (const [k, v] of Object.entries(connectionEnv(process.env, { mode: "custom", baseUrl, token }))) if (v !== undefined) env[k] = v;
  env[ONESHOT_ENV] = "1";
  env[BRAIN_RUN_ENV] = "1";
  const argv = [o.claudeBin ?? process.env.CLAUDE_MANAGER_CLAUDE_BIN ?? "claude", "-p", "--output-format", "json", "--no-session-persistence", "--max-budget-usd", String(TEST_BUDGET_USD), "--tools", "", "--setting-sources", ""];
  const cwd = mkdtempSync(join(tmpdir(), "cm-conn-"));
  const scrub = (s: string) => s.split(token).join("***").replace(/\s+/g, " ").trim().slice(0, DETAIL_CHARS);
  try {
    const res = await (o.run ?? defaultRun)(argv, { cwd, env, stdin: "ping", timeoutMs: TEST_TIMEOUT_MS });
    let envelope: { is_error?: boolean; result?: unknown } | undefined;
    try {
      envelope = JSON.parse(res.stdout);
    } catch {
      envelope = undefined; // not JSON: the failure text below comes from stderr or the raw output
    }
    if (res.code === 0 && envelope && !envelope.is_error) return { ok: true, message: "Connected. Claude Code answered through this endpoint." };
    const detail = scrub(typeof envelope?.result === "string" ? envelope.result : res.stderr || res.stdout);
    return { ok: false, message: explain(detail) };
  } catch (err) {
    const detail = scrub(err instanceof OneshotError ? err.cause : (err as Error).message);
    return { ok: false, message: explain(detail) };
  } finally {
    rmSync(cwd, { recursive: true, force: true });
  }
}
