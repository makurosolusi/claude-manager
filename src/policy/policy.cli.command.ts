import { join } from "node:path";
import { appDir } from "../app.paths.ts";

// The `claude-manager` command text hooks hand to agents (v2.1.1): agent shells often lack it on PATH (exit 127).

/** `claude-manager` when it resolves on PATH, else the absolute path of the installed binary. */
export const resolveAgentCli = (onPath: string | null): string => (onPath ? "claude-manager" : join(appDir(), "bin", "claude-manager"));

let cached: string | undefined;
/** The command agents should run, computed once per process (a PATH scan, no spawn). */
export const agentCli = (): string => (cached ??= resolveAgentCli(Bun.which("claude-manager")));
