import { existsSync } from "node:fs";
import { join } from "node:path";
import { claudeDir } from "../app.paths.ts";
import { CliError } from "../cli.error.ts";
import { withConfigLock } from "../config/config.apply.ts";
import type { ClaudeProject, FileView } from "../server/claude.types.ts";
import { HttpError } from "../server/filter.params.ts";
import { sha256 } from "../storage/json.file.ts";
import { fileView, MD_EDIT_KINDS, mdEditable, resolveFile } from "./file.resolve.ts";
import { SECRET_REASON, writeMemoryFile } from "./memory.write.ts";
import { isUserSkillLink, LINK_OUTSIDE_MESSAGE, writeTextAtomic } from "./text.file.ts";

// Edits of user and project skills, commands and rules (PUT /file) and new skills and commands from a fixed template
// (POST /skills/new), PLAN/18 §9. Paths come from the catalogs and the project, never from the browser.

/** A new skill or command name. */
export const MD_NAME_RE = /^[a-z0-9][a-z0-9-]{0,63}$/;
export type NewKind = "skill" | "command";
const HTTP_NOT_FOUND = 404;
/** PUT on a skill linked in from outside ~/.claude (e.g. ~/.agents). */
export const LINKED_VIEW_ONLY_MESSAGE = "Linked from outside ~/.claude; view only";
const ID_CHARS = 16;
const conflict = (message: string) => new CliError(message, 1, "conflict");

/** The write root of a scope: the user Claude dir, or the project root (project skills live in `<root>/.claude`). */
function scopeRoot(scope: string, project: ClaudeProject | null): string {
  if (scope === "user") return claudeDir();
  if (!project) throw new CliError("project scope needs ?project=");
  return project.root;
}

/**
 * PUT /file: 404 for an id no catalog lists; 409 for a plugin, ancestor or other non-editable kind, a file linked out
 * of its roots, or one that needed masking. Then writeMemoryFile (60 KiB cap, If-Match 412, backup, atomic write).
 */
export async function editMdFile(project: ClaudeProject | null, id: string, text: string, ifMatch: string): Promise<FileView> {
  const file = await resolveFile(project, id);
  if (!file) throw new HttpError(HTTP_NOT_FOUND, "unknown file id for this project");
  const { kind, scope } = file.entry;
  if (!MD_EDIT_KINDS.includes(kind) || (scope !== "user" && scope !== "project")) {
    throw conflict(`${scope} ${kind} files can't be edited here; edit it in your editor`);
  }
  if (!file.servable) throw conflict(LINK_OUTSIDE_MESSAGE);
  if (isUserSkillLink(file.path)) throw conflict(LINKED_VIEW_ONLY_MESSAGE);
  if (!mdEditable(file)) throw conflict(SECRET_REASON);
  await writeMemoryFile(file.path, ifMatch, text, scope, [scopeRoot(scope, project)]);
  // The atomic write replaced the inode, so the pinned identity from before it is stale: resolve again.
  return fileView((await resolveFile(project, id)) ?? file);
}

/** The fixed template: `name` and `description` frontmatter and a placeholder body. */
export const mdTemplate = (kind: NewKind, name: string): string =>
  `---\nname: ${name}\ndescription: Describe when Claude should use this ${kind}.\n---\n\nWrite the instructions for this ${kind} here.\n`;

/** POST /skills/new: writes the template to `<root>/skills/<name>/SKILL.md` or `<root>/commands/<name>.md`; 409 when the name exists. */
export async function createMd(project: ClaudeProject | null, body: Record<string, unknown>): Promise<{ id: string }> {
  const { kind, scope, name } = body;
  if (kind !== "skill" && kind !== "command") throw new CliError('kind: expected "skill" or "command"');
  if (scope !== "user" && scope !== "project") throw new CliError('scope: expected "user" or "project"');
  if (typeof name !== "string" || !MD_NAME_RE.test(name)) throw new CliError("name: lowercase letters, digits and -, at most 64, not starting with -");
  const root = scopeRoot(scope, project);
  const base = scope === "user" ? root : join(root, ".claude");
  const target = kind === "skill" ? join(base, "skills", name) : join(base, "commands", `${name}.md`);
  const path = kind === "skill" ? join(target, "SKILL.md") : target;
  return withConfigLock(async () => {
    if (existsSync(target)) throw conflict(`a ${kind} named ${name} already exists in ${scope} scope`);
    await writeTextAtomic(path, mdTemplate(kind, name), [root]);
    return { id: sha256(path).slice(0, ID_CHARS) };
  });
}
