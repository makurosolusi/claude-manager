import { CliError } from "../cli.error.ts";
import { DROPPED_KEYS, MAPPED_KEYS } from "./agents.hire.ts";
import { frontmatterMap, parseAgentFile } from "./agent.frontmatter.ts";

/** Front-matter values `agents create|edit --prompt <file>` takes from the file; a flag given with the command wins. */
export interface PromptFile { prompt: string; description?: string; tools?: string[]; skills?: string[]; model?: { tier: string } | { pin: string } }

const TIER_BY_ALIAS: Record<string, string> = { opus: "think", sonnet: "work", haiku: "basic" };
/** Keys this import reads. `name` is not one: the name comes from the command. */
const USED_KEYS = ["description", "tools", "skills", "model"];
const list = (v: string) => v.split(",").map((s) => s.trim()).filter(Boolean);

/**
 * Splits an agent file: a leading `---` block gives description, tools, skills and model, the rest is the prompt.
 * Keys that run code or widen trust (hooks, mcpServers, ...) and unknown keys are refused; keys the hire maps but this import
 * does not (color, effort, ...) are reported through `warn` and left out.
 */
export function splitPromptFile(text: string, warn: (message: string) => void = (m) => console.error(m)): PromptFile {
  const { body, warning } = parseAgentFile(text);
  if (warning) throw new CliError(`--prompt: ${warning}`);
  const raw = frontmatterMap(text);
  if (!Object.keys(raw).length && body === text.trim()) return { prompt: text };
  const refused = Object.keys(raw).filter((k) => DROPPED_KEYS.includes(k) || !(USED_KEYS.includes(k) || MAPPED_KEYS.includes(k)));
  if (refused.length) throw new CliError(`--prompt: front matter key(s) not accepted: ${refused.join(", ")}`);
  const left = Object.keys(raw).filter((k) => k !== "name" && !USED_KEYS.includes(k));
  if (left.length) warn(`--prompt: front matter key(s) ignored: ${left.join(", ")} (hire the file instead to keep them)`);
  const out: PromptFile = { prompt: body };
  if (raw.description) out.description = raw.description;
  if (raw.tools) out.tools = list(raw.tools);
  if (raw.skills) out.skills = list(raw.skills);
  if (raw.model) out.model = raw.model in TIER_BY_ALIAS ? { tier: TIER_BY_ALIAS[raw.model]! } : { pin: raw.model };
  return out;
}
