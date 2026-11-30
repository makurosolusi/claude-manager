import { dirname } from "node:path";
import { claudeStateFile } from "../app.paths.ts";
import { type LoadedSource, type ReadOpts, readSources } from "../claude/settings.read.ts";
import type { StatusLineMode } from "../config/config.store.ts";
import { previewStatusLine } from "./statusline.render.ts";
import { statusLineState } from "./statusline.service.ts";

// What the owner sees about the status line, and why it may not show. Reads only. Docs read 2026-11-30: `disableAllHooks`
// and `allowManagedHooksOnly` leave only a managed status line, and an untrusted folder shows none.

/** GET and PUT /api/statusline answer. */
export interface StatusLineView {
  /** What is in effect in the user settings. */
  mode: StatusLineMode;
  state: "ours" | "yours" | "none";
  installed: boolean;
  etag: string;
  preview: { standard: string[]; minimal: string[] };
  /** Why it may not show, in plain words. */
  notes: string[];
}

const MAX_STATE_BYTES = 32 * 1024 * 1024;
const SCOPE_NAME = { managed: "Your organization's settings", local: "The project's local settings", project: "The project's settings" } as const;

/** Whether the folder or one above it was trusted; null when Claude Code's state file doesn't say. */
async function trusted(cwd: string): Promise<boolean | null> {
  const file = Bun.file(claudeStateFile());
  if (!(await file.exists()) || file.size > MAX_STATE_BYTES) return null;
  let projects: Record<string, { hasTrustDialogAccepted?: unknown }> | undefined;
  try {
    projects = ((await file.json()) as { projects?: typeof projects } | null)?.projects;
  } catch {
    return null; // Claude Code may be writing it right now: say nothing instead of guessing
  }
  if (!projects || typeof projects !== "object") return null;
  for (let dir = cwd; ; dir = dirname(dir)) {
    if (projects[dir]?.hasTrustDialogAccepted === true) return true;
    if (dirname(dir) === dir) return false;
  }
}

function notesOf(sources: LoadedSource[]): string[] {
  const top = (key: string) => sources.findLast((s) => s.parsed?.[key] !== undefined);
  const notes: string[] = [];
  const line = top("statusLine");
  if (line && line.file.scope !== "user") notes.push(`${SCOPE_NAME[line.file.scope]} set another status line, which is shown instead.`);
  const off = top("disableAllHooks");
  if (off?.parsed!.disableAllHooks === true) notes.push(`Hidden: disableAllHooks is on (${off.file.scope} settings). Set it to false to show the status line.`);
  if (sources.some((s) => s.file.scope === "managed" && s.parsed?.allowManagedHooksOnly === true)) notes.push("Hidden: your organization allows only its own status line.");
  return notes;
}

/** The view for `cwd` (null = no project: user and managed settings only). */
export async function statusLineView(cwd: string | null, opts: ReadOpts & { privacy?: boolean } = {}): Promise<StatusLineView> {
  const [s, sources] = await Promise.all([statusLineState(), readSources(cwd, opts)]);
  const notes = notesOf(sources);
  if (cwd !== null && (await trusted(cwd)) === false) notes.push("Hidden in this folder until you accept Claude Code's trust question there.");
  return {
    mode: s.state !== "ours" ? "off" : s.mode === "minimal" ? "minimal" : "standard", state: s.state, installed: s.installed, etag: s.etag,
    preview: { standard: previewStatusLine("standard", opts.privacy), minimal: previewStatusLine("minimal", opts.privacy) },
    notes,
  };
}
