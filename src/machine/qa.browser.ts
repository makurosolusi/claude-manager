import { tmpdir } from "node:os";

// A headless Chrome a worker started for QA keeps its profile in a temp dir or under a repo's dist/qa/. The owner's own
// browser has no --headless, so it never reaches this check (see isHeadlessChrome in orphans.ts).

/** Temp roots beyond os.tmpdir(): Linux /tmp and macOS /var/folders (the per-user temp area). */
const TEMP_ROOTS = ["/tmp", "/private/tmp", "/var/folders", "/private/var/folders"];
const PROFILE = /--user-data-dir(?:=|\s+)("[^"]+"|'[^']+'|\S+)/;
const QA_DIR = /(?:^|\/)dist\/qa(?:\/|$)/;

const unquote = (s: string) => s.replace(/^(["'])(.*)\1$/, "$2");

/** The `--user-data-dir` value of a command line, or null when it has none. */
export function profileDir(command: string): string | null {
  const m = PROFILE.exec(command);
  return m ? unquote(m[1]!) : null;
}

/** True when the command's profile dir sits under a temp root or a `dist/qa/` folder; no profile dir means false. */
export function isQaProfile(command: string, tmpDirs: readonly string[] = [tmpdir(), ...TEMP_ROOTS]): boolean {
  const dir = profileDir(command);
  if (!dir?.startsWith("/")) return false;
  return QA_DIR.test(dir) || tmpDirs.some((t) => t.length > 1 && (dir === t || dir.startsWith(`${t.replace(/\/+$/, "")}/`)));
}
