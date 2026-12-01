/** Heading that starts the block every preset worker shares (`WORKER_RULES` in roles/prompts/shared.rules.ts). */
export const SHARED_HEADING = "## Working rules";
/** Word range the presets are written to; shown as a hint, never enforced. */
export const PROMPT_WORDS_HINT = "300–900 words works best for workers";
/** Rough English tokens per word. */
const TOKENS_PER_WORD = 1.3;

export const wordCount = (text: string): number => text.split(/\s+/).filter(Boolean).length;
/** Rough token estimate (words × 1.3); good enough for a size hint. */
export const tokenEstimate = (text: string): number => Math.round(wordCount(text) * TOKENS_PER_WORD);

/** Splits off the shared "Working rules" + "Report" block (everything from its heading); `shared` is "" when the prompt has none. */
export function splitShared(prompt: string): { own: string; shared: string } {
  const at = prompt.startsWith(SHARED_HEADING) ? 0 : prompt.indexOf(`\n${SHARED_HEADING}`) + 1;
  if (at <= 0 && !prompt.startsWith(SHARED_HEADING)) return { own: prompt, shared: "" };
  return { own: prompt.slice(0, at).trimEnd(), shared: prompt.slice(at) };
}

export interface OutlineItem { title: string; id: string }
/** The `##` headings of a prompt, with anchor ids unique within it. */
export function outlineOf(prompt: string, prefix = "prompt"): OutlineItem[] {
  const seen = new Map<string, number>();
  return prompt.split("\n").filter((l) => /^## +\S/.test(l)).map((l) => {
    const title = l.replace(/^## +/, "").trim();
    const slug = title.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "") || "section";
    const n = seen.get(slug) ?? 0;
    seen.set(slug, n + 1);
    return { title, id: `${prefix}-${slug}${n ? `-${n}` : ""}` };
  });
}

const TOOL_GROUPS: [string, string[]][] = [
  ["Read", ["Read", "Grep", "Glob", "LS", "NotebookRead"]],
  ["Edit", ["Edit", "Write", "MultiEdit", "NotebookEdit"]],
  ["Run", ["Bash", "BashOutput", "KillShell", "TodoWrite"]],
  ["Web", ["WebFetch", "WebSearch"]],
  ["Agents", ["Agent", "Task", "SendMessage"]],
];
const CAN: Record<string, string> = { Read: "read files", Edit: "edit files", Run: "run commands", Web: "use the web", Agents: "hand work to other agents" };
export interface ToolGroup { group: string; tools: string[] }

/** Tools sorted into Read, Edit, Run, Web, Agents and "Other" (MCP and unknown tools); empty groups are dropped. */
export function groupTools(tools: readonly string[]): ToolGroup[] {
  const groups: ToolGroup[] = [...TOOL_GROUPS.map(([group]) => ({ group, tools: [] as string[] })), { group: "Other", tools: [] }];
  for (const t of tools) {
    const at = TOOL_GROUPS.findIndex(([, names]) => names.includes(t));
    groups[at < 0 ? groups.length - 1 : at]!.tools.push(t);
  }
  return groups.filter((g) => g.tools.length);
}

/** One plain sentence for what a tool set can do ("Can read files and run commands, can't edit files."). */
export function toolsSentence(tools: readonly string[]): string {
  const has = new Set(groupTools(tools).map((g) => g.group));
  const can = Object.keys(CAN).filter((g) => has.has(g)).map((g) => CAN[g]!);
  if (!can.length) return "Has no built-in tools.";
  const list = can.length > 1 ? `${can.slice(0, -1).join(", ")} and ${can.at(-1)}` : can[0]!;
  return `Can ${list}${has.has("Edit") ? "" : ", can't edit files"}.`;
}
