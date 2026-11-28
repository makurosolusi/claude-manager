import { tmpdir } from "node:os";
import { dirname, isAbsolute, join, relative, sep } from "node:path";
import type { HookInput, PolicyEnv, PolicyFs } from "./policy.types.ts";

// Claude Code's per-session scratchpad (docs: claude-directory "Session scratchpad directory"): macOS
// `/private/tmp/claude-<uid>/<project>/<session-id>/scratchpad/`, Linux `/tmp/…` or `$TMPDIR/…`, moved under
// CLAUDE_CODE_TMPDIR when set; `<project>` is the cwd with every non-letter/digit replaced by `-`. Hook fast path: no imports
// beyond node:os/node:path. ponytail: Windows (hashed `<project>`, no uid) gets no scratchpad rule; add it when the hook runs there.

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const SCRATCH = "scratchpad";

const uid = () => (typeof process.getuid === "function" ? process.getuid() : null);
const tmpBase = (env: PolicyEnv) => env.CLAUDE_CODE_TMPDIR || (process.platform === "darwin" ? "/tmp" : tmpdir());
/** Claude Code's `<project>` key for a cwd. */
export const cwdKey = (cwd: string) => cwd.replace(/[^A-Za-z0-9]/g, "-");

/** True when `dir` has the scratchpad shape for this session and user: absolute, `…/claude-<uid>/…/<session>/scratchpad`. */
function trusted(dir: string, session: string, user: number): boolean {
  const segs = dir.split(sep);
  return isAbsolute(dir) && segs.at(-1) === SCRATCH && segs.at(-2) === session && segs.includes(`claude-${user}`);
}

/**
 * This session's scratchpad, realpath'd; null when the session id isn't a UUID, the uid is unknown, the hook's
 * `scratchpad_dir` has the wrong shape, or the directory doesn't exist. Without `scratchpad_dir` the path is derived
 * exactly (never a wildcard over the temp dir).
 */
export function scratchRoot(input: HookInput, env: PolicyEnv, fs: PolicyFs): string | null {
  const session = input.session_id;
  const user = uid();
  if (typeof session !== "string" || !UUID_RE.test(session) || user === null) return null;
  let dir: string;
  if (input.scratchpad_dir !== undefined) {
    if (typeof input.scratchpad_dir !== "string" || !trusted(input.scratchpad_dir, session, user)) return null;
    dir = input.scratchpad_dir;
  } else {
    if (typeof input.cwd !== "string" || !isAbsolute(input.cwd)) return null;
    dir = join(tmpBase(env), `claude-${user}`, cwdKey(input.cwd), session, SCRATCH);
  }
  // The scratchpad itself must be a real directory: a `scratchpad` symlink would point the rule anywhere. Comparing with
  // the realpath'd parent is an lstat of the last component, done with PolicyFs (which has no lstat of its own).
  const real = fs.realpath(dir);
  const parent = fs.realpath(dirname(dir));
  return real !== null && parent !== null && real === join(parent, SCRATCH) ? real : null;
}

/** Every target (already canonical) is `root` or inside it; false for none, a null target or a null root. */
export function insideScratch(targets: (string | null)[], root: string | null): boolean {
  if (!root || !targets.length) return false;
  return targets.every((t) => {
    if (!t) return false;
    const rel = relative(root, t);
    return !rel.startsWith("..") && !isAbsolute(rel);
  });
}
