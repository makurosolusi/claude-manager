import { readFileSync } from "node:fs";
import { settingsFiles } from "../claude/claude.paths.ts";
import { entryEnv } from "../claude/connection.env.ts";
import type { ConnEntry } from "../claude/connections.types.ts";
import { entryFp } from "../claude/connection.fingerprint.ts";
import { compactWindow, readLimits, smallContext } from "./gateway.limits.ts";
import { gateway, routed } from "./gateway.server.ts";

// The child env for one list entry on every spawn path (host, dashboard, CLI). An entry that connects directly (Anthropic
// type without a model map) gets exactly `entryEnv`; a routed one (OpenAI type, or a model map) points Claude Code at
// this process's local gateway with its secret, so the provider key never enters the child env. Kept out of connection.env.ts: the hook path imports that file and must stay light.

type Env = Record<string, string | undefined>;

export { routed };

/** Claude Code's auto-compact window (https://code.claude.com/docs/en/model-config#set-the-auto-compact-window): over every setting, and capped at the model's own window. */
const WINDOW_ENV = "CLAUDE_CODE_AUTO_COMPACT_WINDOW";
/** The window Claude Code assumes for a model it does not know (https://code.claude.com/docs/en/model-config#which-ids-claude_code_max_context_tokens-applies-to). */
const CONTEXT_ENV = "CLAUDE_CODE_MAX_CONTEXT_TOKENS";
/** Where a chat condenses when the owner chose nothing. Every call reads the whole chat again, so a smaller window than a 1M model allows costs far less (docs/plans/token-use.md). */
export const CHAT_WINDOW = 200_000;
/** The main chat's cache lifetime; helpers have their own variable and keep the default (https://code.claude.com/docs/en/prompt-caching#choose-the-ttl-yourself). */
const TTL_ENV = "CLAUDE_CODE_PROMPT_CACHE_TTL";
/** Variables that say how long the cache lives; one the owner set is his choice. */
const OWN_TTL_ENV = [TTL_ENV, "ENABLE_PROMPT_CACHING_1H", "FORCE_PROMPT_CACHING_5M"];
/** Variables that say when to condense; one the owner set is his choice. */
const OWN_WINDOW_ENV = [WINDOW_ENV, "CLAUDE_AUTOCOMPACT_PCT_OVERRIDE"];
const OWN_OFF_ENV = ["DISABLE_COMPACT", "DISABLE_AUTO_COMPACT"];
const ABSENT = new Set(["ENOENT", "ENOTDIR"]);

export function routeEnv(env: Env, e: ConnEntry): Env {
  const out = entryEnv(env, e);
  if (!routed(e)) return out;
  const g = gateway();
  out.ANTHROPIC_BASE_URL = g.url(e.id);
  out.ANTHROPIC_AUTH_TOKEN = g.secret;
  // Compact before the provider's learned size limit; the owner's own value always wins.
  if (!env[WINDOW_ENV]) {
    const known = [readLimits(), e.id, entryFp(e), Date.now()] as const;
    const w = compactWindow(...known);
    if (w !== null) out[WINDOW_ENV] = String(w);
    const small = smallContext(...known);
    if (small !== null && !env[CONTEXT_ENV]) out[CONTEXT_ENV] = String(small);
  }
  return out;
}

/** What the owner chose himself about condensing: a `window` of his own, and `off` when a chat must not be condensed by itself. */
export interface OwnCondensing { window: boolean; off: boolean }

const isObject = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);
const on = (v: unknown) => !!v && v !== "0" && v !== "false";

/** Every Claude settings file that counts for `cwd`. Throws for one that can't be read or understood. */
function claudeSettings(cwd: string): Record<string, unknown>[] {
  return settingsFiles(cwd).flatMap(({ path }) => {
    try {
      const s: unknown = JSON.parse(readFileSync(path, "utf8"));
      return isObject(s) ? [s] : [];
    } catch (err) {
      if (ABSENT.has((err as NodeJS.ErrnoException).code ?? "")) return [];
      throw new Error(`read ${path} for the owner's compact settings and cache lifetime: ${(err as Error).message}`, { cause: err });
    }
  });
}

const ownCacheTtl = (env: Env, cwd: string) =>
  OWN_TTL_ENV.some((k) => !!env[k]) || claudeSettings(cwd).some((s) => s.promptCacheTtl !== undefined || OWN_TTL_ENV.some((k) => isObject(s.env) && !!s.env[k]));

/** Read from `env` and from every Claude settings file that counts for `cwd`. Throws for a file that can't be read or understood: then nothing says what he chose. */
export function ownCondensing(env: Env, cwd: string): OwnCondensing {
  const own: OwnCondensing = { window: OWN_WINDOW_ENV.some((k) => !!env[k]), off: OWN_OFF_ENV.some((k) => on(env[k])) };
  for (const s of claudeSettings(cwd)) {
    const set = isObject(s.env) ? s.env : {};
    const perModel = isObject(s.modelSettings) ? Object.values(s.modelSettings) : [];
    if ([s, ...perModel].some((x) => isObject(x) && x.autoCompactWindow !== undefined) || OWN_WINDOW_ENV.some((k) => !!set[k])) own.window = true;
    if (s.autoCompactEnabled === false || s.idleCompaction === false || OWN_OFF_ENV.some((k) => on(set[k]))) own.off = true;
  }
  return own;
}

function windowed(env: Env, out: Env, cwd: string): Env {
  if (!ownCondensing(env, cwd).window) return { ...out, [WINDOW_ENV]: String(Math.min(CHAT_WINDOW, Number(out[WINDOW_ENV]) || CHAT_WINDOW)) };
  if (env[WINDOW_ENV]) return out;
  const { [WINDOW_ENV]: _learned, ...rest } = out; // the variable would win over the setting he made
  return rest;
}

/**
 * `out` (the child env built from the host's `env`) with the window a chat condenses at (the smaller of CHAT_WINDOW and the
 * connection's learned limit) and a one-hour prompt cache, each only when the owner chose nothing himself. When his settings
 * can't be read, nothing is added.
 */
export function withChatWindow(env: Env, out: Env, cwd: string, log: (line: string) => void): Env {
  try {
    const next = windowed(env, out, cwd);
    return ownCacheTtl(env, cwd) ? next : { ...next, [TTL_ENV]: "1h" };
  } catch (err) {
    log(`no chat window or cache lifetime set: ${(err as Error).message}`);
    return out;
  }
}
