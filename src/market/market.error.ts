import { CliError, type ErrorReason } from "../cli.error.ts";
import { KEBAB } from "./contract/contract.check.ts";
import { MarketError, type MarketErrorCode } from "./market.types.ts";

/** Failures of the market itself (unreachable, refused, unverifiable) are 409s the owner can read; a bad URL is the caller's mistake. */
const REASON: Partial<Record<MarketErrorCode, ErrorReason>> = { "bad-url": "invalid", unsupported: "invalid" };

/** A MarketError as a CliError (CLI line, dashboard status); anything else passes through unchanged. */
export function asCliError(err: unknown): unknown {
  return err instanceof MarketError ? new CliError(err.message, 1, REASON[err.code] ?? "conflict") : err;
}

/** `author/slug`, each part kebab-case; ids go into URL paths, so nothing else is let through. */
export function assertAgentId(id: unknown): string {
  if (typeof id !== "string") throw new CliError("id: expected author/slug");
  const [author, slug, ...rest] = id.split("/");
  if (!author || !slug || rest.length || !KEBAB.test(author) || !KEBAB.test(slug)) throw new CliError(`id: "${id.slice(0, 80)}" is not author/slug`);
  return id;
}
