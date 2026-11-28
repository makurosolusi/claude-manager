import { homedir } from "node:os";
import { join } from "node:path";
import type { ClaudeProject, FileView, MdEntry } from "../server/claude.types.ts";
import { listCommands, listSkills } from "./md.catalog.ts";
import { canonicalMemoryPaths, listMemoryFiles, MAX_MD_VIEW_BYTES } from "./memory.read.ts";
import { SECRET_REASON } from "./memory.write.ts";
import { maskText } from "./secret.mask.ts";
import { etagOf, readTextCapped } from "./text.file.ts";

// Opaque id -> file. The browser never sends a path: every request re-lists the memory, skill and command catalogs for the
// project and matches the id (PLAN/17 §7.3).

/** A listed file; `canonical` is true for the four files PUT /memory may write. */
export interface ResolvedFile { path: string; entry: MdEntry; canonical: boolean }

const home = () => process.env.HOME || homedir();
const VIEW_ONLY_REASON = "view only here; edit it in your editor";

/** The listed file with this id, or undefined when no catalog lists it for this project. */
export async function resolveFile(project: ClaudeProject | null, id: string): Promise<ResolvedFile | undefined> {
  const canonical = new Set(canonicalMemoryPaths(project?.cwd ?? null));
  const memory = (await listMemoryFiles(project?.cwd ?? null)).find((f) => f.entry.id === id);
  if (memory) return { ...memory, canonical: canonical.has(memory.path) };
  // md.catalog lists carry no paths, only the same sha256(path) ids and display paths; their files are re-read by display path.
  for (const list of [listSkills, listCommands]) {
    const entry = (await list(project)).find((e) => e.id === id);
    if (entry) return { path: entry.path_display.startsWith("~/") ? join(home(), entry.path_display.slice(2)) : entry.path_display, entry, canonical: false };
  }
  return undefined;
}

/** The masked text of a resolved file with its etag; `editable` only for a canonical file that needed no masking. */
export async function fileView(file: ResolvedFile): Promise<FileView> {
  const raw = await readTextCapped(file.path, MAX_MD_VIEW_BYTES);
  const { text, masked } = maskText(raw ?? "", { prose: true });
  const editable = file.canonical && !masked;
  return { id: file.entry.id, text, etag: etagOf(raw), editable, masked, reason: masked ? SECRET_REASON : file.canonical ? null : VIEW_ONLY_REASON };
}
