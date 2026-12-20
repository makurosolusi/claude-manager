import { entryEnv } from "../claude/connection.env.ts";
import type { ConnEntry } from "../claude/connections.types.ts";
import { gateway, routed } from "./gateway.server.ts";

// The child env for one list entry on every spawn path (host, dashboard, CLI). An entry that connects directly (Anthropic
// type without a model map) gets exactly `entryEnv`; a routed one (OpenAI type, or a model map) points Claude Code at
// this process's local gateway with its secret, so the provider key never enters the child env. Kept out of connection.env.ts: the hook path imports that file and must stay light.

type Env = Record<string, string | undefined>;

export { routed };

export function routeEnv(env: Env, e: ConnEntry): Env {
  const out = entryEnv(env, e);
  if (!routed(e)) return out;
  const g = gateway();
  out.ANTHROPIC_BASE_URL = g.url(e.id);
  out.ANTHROPIC_AUTH_TOKEN = g.secret;
  return out;
}
