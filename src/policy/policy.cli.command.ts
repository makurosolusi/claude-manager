import { join } from "node:path";
import { appDir } from "../app.paths.ts";

// The `claude-manager` command text hooks hand to agents (v2.1.1): agent shells often lack it on PATH (exit 127).

/** The command's name, as agents run it when it is on PATH. */
export const AGENT_CLI = "claude-manager";

/** `claude-manager` when it resolves on PATH, else the absolute path of the installed binary. */
export const resolveAgentCli = (onPath: string | null): string => (onPath ? AGENT_CLI : join(appDir(), "bin", AGENT_CLI));

let cached: string | undefined;
/** The command agents should run, computed once per process (a PATH scan, no spawn). */
export const agentCli = (): string => (cached ??= resolveAgentCli(Bun.which(AGENT_CLI)));
