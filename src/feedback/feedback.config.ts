import type { Config } from "../config/config.store.ts";
import type { Setting } from "../control/config.settings.ts";
import { CliError } from "../cli.error.ts";
import { DEFAULT_FEEDBACK_URL } from "./feedback.types.ts";

/** The effective server URL, without a trailing slash. */
export const feedbackUrl = (c: Config): string => (c.feedbackUrl ?? DEFAULT_FEEDBACK_URL).replace(/\/+$/, "");

const LOCAL = new Set(["localhost", "127.0.0.1", "[::1]"]);

/** The device token travels to this URL: https only, except a loopback server (tests, a local trial). */
async function checkUrl(value: string): Promise<void> {
  let u: URL;
  try {
    u = new URL(value);
  } catch {
    throw new CliError(`feedbackUrl "${value}" is not a URL`);
  }
  if (u.protocol !== "https:" && !(u.protocol === "http:" && LOCAL.has(u.hostname))) throw new CliError(`feedbackUrl must be https (http only for localhost), got "${u.protocol}//${u.host}"`);
}

/**
 * Under `bun test` (NODE_ENV=test) a non-loopback URL is refused before any request, so no test can send real feedback
 * (or the real device token) to the live server, whatever the machine's config says.
 */
export function assertTestSafeUrl(url: string): void {
  if (process.env.NODE_ENV === "test" && !LOCAL.has(new URL(url).hostname)) throw new CliError(`refusing ${new URL(url).origin} under test: only localhost is allowed`);
}

/** Settings table row for `config list|get|set`. Owner-only: whoever sets the URL receives the device token. */
export const FEEDBACK_SETTINGS: readonly Setting[] = [
  { key: "feedbackUrl", type: "text", default: DEFAULT_FEEDBACK_URL, summary: "Server that receives `claude-manager feedback` reports (the device token is sent there)", applies: "now", get: feedbackUrl, check: checkUrl, ownerOnly: "the dashboard" },
];
