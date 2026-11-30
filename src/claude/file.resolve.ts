import { homedir } from "node:os";
import { join } from "node:path";
import { claudeDir } from "../app.paths.ts";
import type { ClaudeProject, FileView, MdEntry } from "../server/claude.types.ts";
import { listCommands, listSkills } from "./md.catalog.ts";
import { enabledPluginRoots } from "./md.plugins.ts";
import { canonicalMemoryPaths, listMemoryFiles, MAX_MD_VIEW_BYTES, OUTSIDE_FLAG, readableFile } from "./memory.read.ts";
import { SECRET_REASON } from "./memory.write.ts";
import { maskDeep, maskText } from "./secret.mask.ts";
import { etagOf, identityOf, readPinned, readTextCapped, type FileIdentity } from "./text.file.ts";

// Opaque id -> file. The browser never sends a path: every request re-lists the memory, skill and command catalogs for the
// project and matches the id (PLAN/17 §7.3).

/**
 * A listed file; `canonical` is true for the four files PUT /memory may write. `servable` is false when its real path is
 * outside the project, claudeDir() and enabled plugin roots (or it looks like a secret): GET /file answers 404 for it.
 */
export interface ResolvedFile { path: string; entry: MdEntry; canonical: boolean; servable: boolean; id?: FileIdentity }

const home = () => process.env.HOME || homedir();
const VIEW_ONLY_REASON = "view only here; edit it in your editor";

/** Kinds PUT /file edits (PLAN/18 §9); CLAUDE.md files go through PUT /memory, imports and auto memory are view-only. */
export const MD_EDIT_KINDS: readonly MdEntry["kind"][] = ["skill", "command", "rule"];

/** True when PUT /file may write this file: an editable user or project skill, command or rule that is served. */
export const mdEditable = (f: ResolvedFile): boolean =>
  MD_EDIT_KINDS.includes(f.entry.kind) && (f.entry.scope === "user" || f.entry.scope === "project") && f.entry.editable && f.servable;

/** The listed file with this id, or undefined when no catalog lists it for this project. */
export async function resolveFile(project: ClaudeProject | null, id: string): Promise<ResolvedFile | undefined> {
  const canonical = new Set(canonicalMemoryPaths(project?.cwd ?? null));
  const memory = (await listMemoryFiles(project?.cwd ?? null)).find((f) => f.entry.id === id);
  // listMemoryFiles already applied the root and secret checks; a canonical file that failed them carries OUTSIDE_FLAG.
  if (memory) return { ...memory, canonical: canonical.has(memory.path), servable: !memory.entry.flags.includes(OUTSIDE_FLAG) };
  // md.catalog lists carry no paths, only the same sha256(path) ids and display paths; their files are re-read by display path.
  for (const list of [listSkills, listCommands]) {
    const entry = (await list(project)).find((e) => e.id === id);
    if (!entry) continue;
    const path = entry.path_display.startsWith("~/") ? join(home(), entry.path_display.slice(2)) : entry.path_display;
    const roots = [claudeDir(), ...(project ? [project.root, project.cwd] : []), ...(await enabledPluginRoots(project)).map((p) => p.installPath)];
    // Pinned before the check and the same after it, so the pinned file is the one that was checked; no pin, no read.
    const pin = identityOf(path);
    const servable = pin !== undefined && readableFile(path, roots) && Bun.deepEquals(identityOf(path), pin);
    return { path, entry, canonical: false, servable, id: servable ? pin : undefined };
  }
  return undefined;
}

/** A JSON object or array in `raw`, else undefined (prose, or not JSON). */
function jsonOf(raw: string | undefined): object | undefined {
  try {
    const v: unknown = JSON.parse(raw ?? "");
    return typeof v === "object" && v !== null ? v : undefined;
  } catch {
    return undefined; // not JSON: the caller masks it as prose
  }
}

/**
 * The masked text of a resolved file with its etag; `editable` only for a canonical file that needed no masking. JSON
 * (an `@package.json` import) goes through maskDeep, which catches the short key-named secrets prose masking lets by, and
 * is always shown masked and read-only.
 */
export async function fileView(file: ResolvedFile, beforeOpen?: () => void): Promise<FileView> {
  // A skill link is read through the realpath that was checked, pinned by descriptor (no second walk through the link).
  const raw = file.id ? await readPinned(file.id, MAX_MD_VIEW_BYTES, beforeOpen) : await readTextCapped(file.path, MAX_MD_VIEW_BYTES);
  const json = jsonOf(raw);
  const { text, masked } = json ? { text: `${JSON.stringify(maskDeep(json), null, 2)}\n`, masked: true } : maskText(raw ?? "", { prose: true });
  const editable = (file.canonical || mdEditable(file)) && !masked;
  return { id: file.entry.id, text, etag: etagOf(raw), editable, masked, reason: masked ? SECRET_REASON : editable ? null : VIEW_ONLY_REASON };
}
