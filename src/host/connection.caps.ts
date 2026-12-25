import { readFileSync } from "node:fs";
import { join } from "node:path";
import { writeSecretFile } from "../claude/connection.file.ts";
import type { ConnEntry, Fingerprint } from "../claude/connections.types.ts";
import type { Tier } from "../gateway/gateway.models.ts";
import type { ConnectionsPort } from "./connections.port.ts";
import { hostDir } from "./host.paths.ts";

// What each entry and tier can do with images (plan §12.3). Kept in `<hostDir>/connection.caps.json`, keyed on the
// entry id, fingerprint, chat tier and mapped model, so a new token or a changed model map is a new key and the cap
// resets by itself. `vision: false` means the provider replaces images (e.g. DeepSeek's opus-tier model); `true` means
// it reads them; `null` is unknown (a probe that could not decide) and counts as capable, so nothing is wrongly avoided.

/** One stored answer: vision `false` (no images), `true` (images), or `null` (unknown yet, retried later). */
export interface CapRecord { vision: boolean | null; at: number }
export interface CapsState { version: 1; caps: Record<string, CapRecord> }
export interface CapsStore { load(): CapsState; save(s: CapsState): void }

/** Reads a caps store; any unexpected error logs and reads as empty, so a bad file never crashes a spawn, tick or notice. */
export function readCaps(store: CapsStore, log?: (line: string) => void): CapsState {
  try {
    return store.load();
  } catch (err) {
    log?.(`connection caps: state unreadable, using unknown vision: ${err instanceof Error ? err.message : String(err)}`);
    return { version: 1, caps: {} };
  }
}

/** The store file `<hostDir>/connection.caps.json`; a missing, unreadable or malformed file reads as empty. */
export function fileCapsStore(path: string = join(hostDir(), "connection.caps.json")): CapsStore {
  return {
    load() {
      try {
        const j = JSON.parse(readFileSync(path, "utf8")) as { caps?: unknown } | null;
        const caps = j && typeof j === "object" && !Array.isArray(j) ? j.caps : undefined;
        return { version: 1, caps: caps && typeof caps === "object" && !Array.isArray(caps) ? caps as Record<string, CapRecord> : {} };
      } catch {
        return { version: 1, caps: {} }; // unreadable or corrupt: start over, the worst case is a cap probed again
      }
    },
    save: (s) => writeSecretFile(path, JSON.stringify(s)),
  };
}

export const capKey = (entry: ConnEntry, fp: Fingerprint | null, tier: Tier, model: string | null): string =>
  `${entry.id}|${fp ?? ""}|${tier}|${model ?? ""}`;

/** The provider model a mapped entry answers a `tier` request with; null when the entry has no map (direct route). */
export const mappedModel = (entry: ConnEntry, tier: Tier): string | null => entry.models?.[tier] ?? null;

/** Static rule, no call: login entries and the api.anthropic.com host are vision-capable; null when it can't say. */
export function staticVision(entry: ConnEntry): boolean | null {
  if (entry.kind === "login") return true;
  if (!entry.baseUrl) return null;
  try {
    return new URL(entry.baseUrl).host === "api.anthropic.com" ? true : null;
  } catch {
    return null;
  }
}

/** The cap for (entry, tier): the stored answer, else the static rule, else null (unknown, counts as capable). */
export function visionFor(state: CapsState, entry: ConnEntry, fp: Fingerprint | null, tier: Tier): boolean | null {
  const stored = state.caps[capKey(entry, fp, tier, mappedModel(entry, tier))]?.vision;
  if (stored !== undefined) return stored;
  return staticVision(entry);
}

/**
 * Entry ids whose `tier` cannot read images, or undefined when nothing is avoided. Nothing is avoided unless some other
 * usable entry is not `false`: when every usable entry lacks vision there is no point avoiding (the notice says so instead).
 */
export function avoidWithoutVision(port: ConnectionsPort, state: CapsState, tier: Tier, now: Date): string[] | undefined {
  const entries = port.list().entries;
  const noVision = entries.filter((e) => visionFor(state, e, port.fp(e), tier) === false).map((e) => e.id);
  if (!noVision.length) return undefined;
  const someoneElse = entries.some((e) => !e.paused && !noVision.includes(e.id) && port.health(e, now).status === "ok");
  return someoneElse ? noVision : undefined;
}

/** The facts for a move notice (the entry's headline opus model and its vision cap); unknown vision is left out. */
export function entryFacts(entry: ConnEntry, fp: Fingerprint | null, state: CapsState): { model?: string; vision?: boolean } {
  const model = mappedModel(entry, "opus");
  const vision = visionFor(state, entry, fp, "opus");
  return { ...(model ? { model } : {}), ...(vision === null ? {} : { vision }) };
}
