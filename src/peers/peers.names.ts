import type { Database } from "bun:sqlite";
import { basename, dirname } from "node:path";
import { home } from "../app.paths.ts";
import { knownFolders } from "../claude/claude.projects.ts";
import { openDb } from "../db/db.schema.ts";
import { loadState } from "../host/host.state.ts";
import { projectPart } from "../host/manager.label.ts";
import { projectRootOf } from "../host/pins.ts";
import { stripInvisible } from "../nodes/nodes.text.ts";
import { getContact } from "./peers.contacts.ts";
import { buildDirectory, deviceOfHandle, localManagers } from "./peers.directory.ts";
import { mayReach } from "./peers.perms.ts";
import type { Identity } from "./peers.types.ts";

// What a manager writes to a friend in a message turn (#323). It knows projects that friend may not see, Central knows all of them, and
// the friend's own words asked for the answer. So a text that names one is refused. Only names, folders and paths: a paraphrase passes.

/** A project this device knows; `root` is its folder, when it has one. */
interface Known { name: string; root: string | null }

/** Folder names that are ordinary words: alone they name no project, only as part of a path. The home folder's own name is one too. */
const COMMON = new Set(("admin api app apps archive assets backend backup bin blog bot build central chat claude client cli code common config core data demo desktop dev dist docs documents "
  + "downloads example examples files frontend game games hello help home info lab lib main manager master misc mobile new news notes office old packages personal playground private project projects "
  + "public repo repos sandbox scripts server services shared site sites src staging team temp test tests tmp tools ui user users utils web website work workspace").split(" "));
const SHORT_MAX = 2;
/** From this many letters on, a name in parts is also found with spaces between them ("gudang pusat"). */
const SPACED_MIN = 6;

const words = (s: string): string[] => s.normalize("NFKC").toLowerCase().split(/[^\p{L}\p{N}]+/u).filter(Boolean);
/** `source` as a whole: no letter or digit right before or after it. */
const whole = (source: string): RegExp => new RegExp(`(?<![\\p{L}\\p{N}])${source}(?![\\p{L}\\p{N}])`, "giu");
const named = (parts: readonly string[]): string => parts.join(parts.join("").length >= SPACED_MIN ? "[-_.\\s]?" : "[-_.]?");
const isCommon = (parts: readonly string[]): boolean => parts.join("").length <= SHORT_MAX || (parts.length === 1 && (COMMON.has(parts[0]!) || parts[0] === words(basename(home())).join("")));

/** A common name counts only behind the folder that holds it, as in "Projects/web" or "~/web". */
function pathOf(root: string | null, parts: readonly string[]): RegExp | null {
  if (!root) return null;
  const parent = words(basename(dirname(root)));
  const holders = [...(parent.length ? [`(?<![\\p{L}\\p{N}])${named(parent)}`] : []), ...(dirname(root) === home() ? ["~"] : [])];
  return holders.length ? new RegExp(`(?:${holders.join("|")})[/\\\\]${named(parts)}(?![\\p{L}\\p{N}])`, "iu") : null;
}

/** Every project this device knows: its managers' ones and the folders it has worked in. Throws when either list can't be read. */
function knownHere(): { known: Known[]; managers: ReturnType<typeof localManagers> } {
  const records = loadState().managers.filter((m) => !!m && typeof m.cwd === "string").map((m) => ({ ...m }));
  const db = openDb();
  try {
    const roots = new Set([...records.map((m) => m.cwd), ...knownFolders(db)].map(projectRootOf));
    return { known: [...roots].flatMap((root) => [...new Set([projectPart(root), basename(root)])].map((name) => ({ name, root }))), managers: localManagers(records) };
  } finally {
    db.close();
  }
}

/**
 * The first project `text` names that a friend among `members` may not see: hidden, denied, or in no list he gets (as Central's own, or
 * a folder without a manager). Null when there is none, or when everybody in the conversation is the owner's.
 */
export function unseenProject(db: Database, me: Identity, members: readonly string[], text: string): string | null {
  const friends = [...new Set(members.map(deviceOfHandle))].filter((d) => d !== me.deviceId).map((d) => getContact(db, d)).filter((c) => c?.trust !== "mine");
  if (!friends.length) return null;
  const { known, managers } = knownHere();
  const plain = stripInvisible(text).normalize("NFKC");
  for (const c of friends) {
    const seen = new Map(buildDirectory(me, managers, true, (p) => mayReach(c, p, "dir")).projects.map((p) => [words(p.project).join(" "), words(p.project)]));
    const all: Known[] = [...known, ...[...me.hiddenProjects, ...(c?.perms?.deny ?? [])].map((name) => ({ name, root: null }))];
    for (const k of all) {
      const parts = words(k.name);
      if (!parts.length || seen.has(parts.join(" "))) continue;
      const common = isCommon(parts);
      const hit = common ? pathOf(k.root, parts) : whole(named(parts));
      if (!hit) continue;
      // A project he may see can hold this name in its own ("shop" in "shop-admin"): naming that one is fine.
      const rest = common ? plain : [...seen.values()].filter((s) => whole(named(parts)).test(s.join("-"))).reduce((t, s) => t.replace(whole(named(s)), " "), plain);
      if (hit.test(rest)) return k.name;
    }
  }
  return null;
}
