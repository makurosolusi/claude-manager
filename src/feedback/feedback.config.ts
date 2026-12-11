import type { Config } from "../config/config.store.ts";
import type { Setting } from "../control/config.settings.ts";
import { CliError } from "../cli.error.ts";
import { DEFAULT_FEEDBACK_URL } from "./feedback.types.ts";

/** The effective server URL, without a trailing slash. */
export const feedbackUrl = (c: Config): string => (c.feedbackUrl ?? DEFAULT_FEEDBACK_URL).replace(/\/+$/, "");

const LOCAL = new Set(["localhost", "127.0.0.1", "[::1]"]);

/**
 * Checked before every request that carries a token: https only (http for loopback), and under `bun test` (NODE_ENV=test)
 * loopback only, so no test can send real feedback or the real device token to the live server.
 */
export function assertUrlUsable(value: string): void {
  let u: URL;
  try {
    u = new URL(value);
  } catch {
    throw new CliError(`feedbackUrl "${value}" is not a URL`);
  }
  const local = LOCAL.has(u.hostname);
  if (u.protocol !== "https:" && !(u.protocol === "http:" && local)) throw new CliError(`feedbackUrl must be https (http only for localhost), got "${u.protocol}//${u.host}"`);
  if (process.env.NODE_ENV === "test" && !local) throw new CliError(`refusing ${u.origin} under test: only localhost is allowed`);
}

/** Settings table row for `config list|get|set`. Owner-only: whoever sets the URL receives the device token. */
export const FEEDBACK_SETTINGS: readonly Setting[] = [
  { key: "feedbackUrl", type: "text", default: DEFAULT_FEEDBACK_URL, summary: "Server that receives `claude-manager feedback` reports (the device token is sent there)", applies: "now", get: feedbackUrl, check: async (v) => assertUrlUsable(v), ownerOnly: "the dashboard" },
];
