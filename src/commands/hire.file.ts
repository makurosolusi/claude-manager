import { agentFileBuild, type AgentFilePlan, planAgentFile } from "../agentfile/agentfile.install.ts";
import { AGENT_FILE_FORMAT, AGENT_FILE_MAX_BYTES } from "../agentfile/agentfile.parse.ts";
import type { HirePreview } from "../agents/agents.hire.ts";
import { CliError } from "../cli.error.ts";
import { applyConfig } from "../config/config.apply.ts";
import { callerOf, terminalAsk, withOwnerYes } from "../control/control.caller.ts";
import type { CodePreview } from "../market/market.hire.ts";
import type { UpdateAction, UpdatePreview } from "../market/market.update.ts";

// `claude-manager hire <path>` for a `.agent` file (design: PLAN/plan.agent-file.md): preview, consent, install.

export interface FileHireFlags {
  as?: string; divisions?: string; yes: boolean; acceptCode: boolean; keep: boolean; take: boolean; acceptNewTools: boolean; allowDowngrade: boolean;
}

const SNIFF = new RegExp(`"format"\\s*:\\s*"${AGENT_FILE_FORMAT}"`);
const AGENT_EXT = /\.agent(\.txt)?$/i;

/** The text of `arg` when it is an agent file: any existing file that is not `.md`, or a `.md` whose content says so (the name is never trusted). */
export async function readAgentFileArg(arg: string): Promise<string | undefined> {
  const file = Bun.file(arg);
  if (!(await file.exists())) {
    if (AGENT_EXT.test(arg)) throw new CliError(`${arg}: file not found`, 1, "not_found");
    return undefined;
  }
  const md = arg.endsWith(".md");
  if (file.size > AGENT_FILE_MAX_BYTES) {
    if (md) return undefined;
    throw new CliError(`${arg}: larger than ${AGENT_FILE_MAX_BYTES / 1024 / 1024} MiB, not an agent file`);
  }
  const text = await file.text();
  return !md || SNIFF.test(text) ? text : undefined;
}

const toolList = (tools: HirePreview["tools"]) => (tools ? tools.map((t) => (t.risk === "high" ? `${t.name} [risky]` : t.name)).join(", ") : "all tools except Agent [risky]");

function codeLines(code: CodePreview | undefined): string[] {
  if (!code) return [];
  return [`  Contains code that runs on your machine: ${code.files.length} files, ${code.totalBytes} bytes`, ...code.files.map((f) => `    ${f.path}  ${f.size} bytes  ${f.mode}`)];
}

function updateLines(p: UpdatePreview): string[] {
  const c = p.codeChanged;
  const changes = c && (c.added.length || c.removed.length || c.changed.length)
    ? [`  skill files: ${[...c.added.map((x) => `+${x}`), ...c.removed.map((x) => `-${x}`), ...c.changed.map((x) => `~${x}`)].join(" ")}`] : [];
  return [
    `Update "${p.name}" ${p.from} -> ${p.to}`, `  tools: ${toolList(p.tools)}`,
    ...(p.toolsAdded.length ? [`  adds tools: ${p.toolsAdded.join(", ")} [risky]`] : []), ...changes, ...codeLines(p.code),
    ...(p.edited ? ["  your copy was edited: --keep keeps your text, --take uses the file's (yours is backed up)"] : []),
  ];
}

/** The lines the owner reviews before anything is installed. */
export function previewLines(plan: AgentFilePlan): string[] {
  const head = plan.signed ? `Signed by ${plan.signed.market} (${plan.signed.id}@${plan.signed.version})` : "Unverified: not reviewed by any market";
  const p = plan.preview;
  const body: string[] = [];
  if (p && "from" in p) body.push(...updateLines(p));
  else if (p) {
    body.push(`Hire "${p.name}" from the agent file ${plan.file.name}`, `  tier: ${p.tier}`, `  tools: ${toolList(p.tools)}`, `  prompt: ${p.promptWords} words`);
    if (p.dropped.length) body.push(`  not copied: ${p.dropped.join(", ")}`);
    if (p.droppedTools.length) body.push(`  unknown tools left out: ${p.droppedTools.join(", ")}`);
    body.push(...codeLines(p.code), "  Agents run with your tools. Review before hiring.");
  }
  return [head, ...body, ...(plan.message ? [plan.message] : []), ...(plan.hint ? [plan.hint] : []),
    ...(plan.needsSkills ? [`Needs skills you don't have: ${plan.needsSkills.join(", ")}`] : [])];
}

/**
 * Shell-quotes one argument of the printed confirm command. Windows paths keep their single backslashes (JSON.stringify
 * would double them); cmd and PowerShell have no backslash escape inside double quotes.
 */
export function quote(s: string, platform: string = process.platform): string {
  if (platform === "win32") return /^[\w./:@+\\-]+$/.test(s) ? s : `"${s}"`;
  return /^[\w./:@+-]+$/.test(s) ? s : JSON.stringify(s);
}

/** Flags the install needs that were not given, from the preview. */
function needed(plan: AgentFilePlan, f: FileHireFlags): string[] {
  const p = plan.preview;
  const update = p && "from" in p ? p : undefined;
  const code = update ? update.codeConsent : !!p && "code" in p && !!p.code;
  return [
    ...(code && !f.acceptCode ? ["--accept-code"] : []),
    ...(update?.edited && !f.keep && !f.take ? ["--keep|--take"] : []),
    ...(update?.toolsAdded.length && !f.acceptNewTools ? ["--accept-new-tools"] : []),
    ...(plan.kind === "downgrade" && !f.allowDowngrade ? ["--allow-downgrade"] : []),
  ];
}

/** The command that confirms what the preview shows: the given flags, the missing ones, then --yes. */
function confirmCommand(path: string, f: FileHireFlags, missing: string[]): string {
  const given = [...(f.as ? ["--as", quote(f.as)] : []), ...(f.divisions ? ["--divisions", quote(f.divisions)] : [])];
  return ["claude-manager hire", quote(path), ...given, ...missing.map((m) => (m === "--keep|--take" ? "(--keep | --take)" : m)), "--yes"].join(" ");
}

/** Installs the agent file at `path` (text already read). Returns the exit code. */
export async function hireAgentFile(path: string, text: string, f: FileHireFlags): Promise<number> {
  if (f.keep && f.take) throw new CliError("--keep and --take exclude each other");
  const plan = await planAgentFile(text, { as: f.as });
  previewLines(plan).forEach((l) => console.log(l));
  if (plan.kind === "same") return 0;
  if (plan.kind === "conflict") throw new CliError(plan.message ?? `${plan.name}: nothing to install`, 1, "conflict");

  const caller = callerOf();
  const missing = needed(plan, f);
  const asker = caller.agent ? null : terminalAsk();
  let { acceptCode, acceptNewTools, allowDowngrade } = f;
  let action: UpdateAction | undefined = f.keep ? "keep" : f.take ? "take" : undefined;
  if (!f.yes) {
    // The owner's own file needs no general "are you sure"; an agent still gets the command to hand to the owner, and
    // flags the file needs (code, an edited copy) still have to be answered, on a terminal or with the printed command.
    if (caller.agent || (!asker && missing.length)) {
      console.log(`Nothing installed. To confirm, run: ${confirmCommand(path, f, missing)}`);
      return 1;
    }
    // Code is the one thing a general yes does not cover: it is asked about on its own, and only here, in the owner's terminal.
    if (asker && missing.includes("--accept-code")) {
      if (!asker("This agent carries code that runs on your machine. Accept it? [y/N]")) {
        console.log("Cancelled, nothing changed.");
        return 1;
      }
      acceptCode = true;
    }
    // An edited copy is settled here instead of failing in the build: yes keeps your text, no takes the file's (yours is backed up).
    if (asker && missing.includes("--keep|--take")) action = asker("Your copy was edited. Keep your edits? [y = keep yours, N = take the file's and back yours up first]") ? "keep" : "take";
    acceptNewTools ||= missing.includes("--accept-new-tools");
    allowDowngrade ||= plan.kind === "downgrade";
  }
  const { build, done } = agentFileBuild(plan, {
    as: f.as, divisions: f.divisions?.split(",").filter(Boolean), acceptCode, acceptCodeChange: acceptCode, action, acceptNewTools, allowDowngrade, caller,
  });
  const { applied } = await withOwnerYes(caller, undefined, () => applyConfig(build, { caller }));
  console.log(`${plan.kind.endsWith("hire") ? "hired" : "updated"} ${done.name}; re-applied ${applied} install(s)${done.backup || done.bundleBackup ? "; your copy was backed up" : ""}`);
  return 0;
}
