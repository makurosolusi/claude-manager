import { baseName, type Call, shellCalls } from "./policy.shell.ts";
import type { HookInput, PolicyResult } from "./policy.types.ts";

// A worker changes files through the Edit and Write tools only, so every change is tracked, diffed and audited (owner order
// 2026-12-18). The hook denies a worker's shell command that writes a file: `sed -i`, `> f`, `tee f`, an inline script that
// opens a file for writing, also one fed on stdin (`python3 - <<EOF`). A seat belt: a script file a worker wrote and runs
// is not seen. The main manager session
// is never checked (the caller skips it). Hook fast path: light imports only.

export const WORKER_WRITE_RULE = "worker:shell-write";
export const WORKER_WRITE_REASON = "claude-manager: Edit/Write only; shell writes are blocked (python/node/heredoc too). Use the Edit/Write tools for file changes (scratch files go under /tmp/claude).";

/** The deny for a worker's shell write. */
export const workerWriteDeny = (row: string): PolicyResult => ({ decision: "deny", row, cap: null, rule: WORKER_WRITE_RULE, reason: WORKER_WRITE_REASON });

const SHELLS = ["Bash", "Monitor", "PowerShell"];
/** Streams a redirect may name. */
const STREAMS = ["/dev/null", "/dev/stderr", "/dev/stdout"];
/** The worker scratch folders: /tmp/claude*, /private/tmp/claude*, `$TMPDIR` (as typed; the hook does not expand variables). */
const SCRATCH = /^(?:(?:\/private)?\/tmp\/claude(?:-\d+)?|\$TMPDIR|\$\{TMPDIR\})\//;
/** In-place editors: `sed -i`, `sed --in-place`, `perl -pi`, `ruby -i` (clustered flags before the `i`; `-MFile::Spec` is no match). */
const INPLACE_FLAGS = /^-[pnalswEr0-9]*i|^--in-place\b/;
/** Interpreters that run a string given inline, with that option. */
const INLINE: Record<string, RegExp> = {
  python: /^-\w*c$/, node: /^(?:-\w*[ep]|--eval|--print)$/, bun: /^(?:-\w*[ep]|--eval|--print)$/, deno: /^eval$/, ruby: /^-\w*e$/, perl: /^-\w*[eE]$/, php: /^-r$/,
};
/** Code that opens a file for writing: Python `open(f, 'w')`, `.write_text`, Node `writeFileSync`, Bun.write, Ruby `File.write`, Perl `open(F, ">f")`. */
const WRITES_CODE = new RegExp([
  String.raw`\bopen\s*\([^)]*['"][rwax]*[wax]\+?[bt]?['"]`, String.raw`\.write_(?:text|bytes)\b`, String.raw`\b(?:writeFile|writeFileSync|appendFile|appendFileSync|createWriteStream|copyFile|copyFileSync)\b`,
  String.raw`\bBun\.write\b`, String.raw`\bFile\.(?:write|binwrite|open\([^)]*['"][wa])`, String.raw`\bopen\s*\(?\s*\w*\s*,\s*['"]\s*\+?>`, String.raw`\bfile_put_contents\b`,
  // Moves, deletes and other changes to files: Python os/shutil/pathlib, Node fs, Deno, Ruby File/FileUtils, Perl, PHP fopen.
  String.raw`\bos\.(?:rename|renames|replace|remove|unlink|rmdir|removedirs|mkdir|makedirs|truncate|chmod|symlink|link)\b`, String.raw`\bshutil\.`,
  String.raw`\.(?:unlink|rename|touch|mkdir|rmdir|symlink_to|hardlink_to)\s*\(`, String.raw`\b(?:rename|renameSync|unlink|unlinkSync|rm|rmSync|rmdir|rmdirSync|mkdir|mkdirSync|truncate|truncateSync|symlinkSync|chmodSync)\s*\(`,
  String.raw`\bfs\.promises\b`, String.raw`\bDeno\.(?:write\w*|remove\w*|rename\w*|mkdir\w*)`, String.raw`\.writer\s*\(`, String.raw`\b(?:File\.(?:rename|delete|unlink|chmod)|FileUtils\.|IO\.write)`,
  String.raw`\bfopen\s*\([^)]*['"][wax]`, String.raw`\bsed\s+(?:-\w*\s+)*-\w*i\b`,
].join("|"));
/** A script fed on stdin: `-` as operand, or no operand at all with a heredoc in the command text. */
const stdinFed = (args: string[], text: string, c: Call) => args.includes("-") || (operands(c).length === 0 && c.ins.length === 0 && text.includes("<<"));

const isScratch = (p: string) => SCRATCH.test(p) && !p.split("/").includes("..");
const allowedTarget = (p: string) => STREAMS.includes(p) || isScratch(p);

/** The interpreter key of a program name (`python3.12` is `python`), or null. */
const interpreter = (name: string): string | null => {
  const key = name.replace(/[\d.]+$/, "");
  return Object.hasOwn(INLINE, key) ? key : null;
};

/** Words after the program that are not options: the files (and, for `sed`, the script) of an in-place edit. */
const operands = (c: Call) => c.argv.slice(1).filter((w) => !w.startsWith("-"));

/** True when one call writes a file outside the allowed targets. */
function writes(c: Call, text: string): boolean {
  if (c.outs.some((p) => !allowedTarget(p))) return true;
  const name = baseName(c.argv[0] ?? "");
  const args = c.argv.slice(1);
  switch (name) {
    case "tee": return operands(c).some((p) => !allowedTarget(p));
    case "dd": return args.some((w) => w.startsWith("of=") && !allowedTarget(w.slice(3)));
    case "install": case "cp": return args.includes("/dev/stdin");
    case "awk": case "gawk": return args.some((w, i) => /^-i\s*inplace$|^--inplace$/.test(w) || (w === "-i" && args[i + 1] === "inplace") || /^--include=?inplace$/.test(w));
    default: break;
  }
  if ((name === "sed" || name === "perl" || name === "ruby") && args.some((w) => INPLACE_FLAGS.test(w))) return !operands(c).slice(-1).every(isScratch);
  const key = interpreter(name);
  if (!key) return false;
  const at = args.findIndex((w) => INLINE[key]!.test(w));
  if (at >= 0) return args.slice(at + 1).some((code) => WRITES_CODE.test(code));
  // Code on stdin (`python3 - <<EOF`, `cat x | node -`): the shell reader drops heredoc bodies, so read the command text.
  return stdinFed(args, text, c) && WRITES_CODE.test(text);
}

/** True when a worker's shell call writes a file by shell (not the Edit/Write tools); the caller leaves the main session alone. */
export function writesByShell(input: HookInput): boolean {
  const tool = typeof input.tool_name === "string" ? input.tool_name : "";
  const ti = input.tool_input && typeof input.tool_input === "object" && !Array.isArray(input.tool_input) ? (input.tool_input as Record<string, unknown>) : {};
  if (!SHELLS.includes(tool) || typeof ti.command !== "string") return false;
  return shellCalls(ti.command, tool === "PowerShell" ? "ps" : "sh").some((c) => writes(c, ti.command as string));
}
