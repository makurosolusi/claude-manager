import { homedir } from "node:os";
import { basename, dirname, join } from "node:path";
import { appDir, claudeDir } from "../app.paths.ts";
import { record, refuse, type ToolVerdict } from "./policy.toolbox.verbs.ts";
import type { PolicyEnv, PolicyFs } from "./policy.types.ts";

// Only the reviewer and toolsmith claude-manager installed judge or propose shared tools: every agent file that defines
// the role must hold what the install manifest recorded for that path, and one must exist (the host starts managers with
// `--agent <name>`, so their agents come from files). Not seen: a file changed back or removed after the session loaded
// it, an agent given with `--agents`, managed settings. Hook fast path: light imports only, the manifest as plain JSON.

/** More folder entries than this under the agents folders and the role counts as shadowed. */
const MAX_AGENT_ENTRIES = 500;

const sha256 = (text: string) => new Bun.CryptoHasher("sha256").update(text).digest("hex");

/** The YAML between the `---` lines; null when the file has none. An unclosed block runs to the end of the file. */
function frontmatter(text: string): string | null {
  const [, rest] = /^﻿?\s*---[^\S\n]*\n([\s\S]*)$/.exec(text.replaceAll("\r\n", "\n")) ?? [];
  // An indented `---` is text of a block value, not the end.
  return rest === undefined ? null : rest.split(/^---[^\S\n]*$/m)[0]!;
}

/** True when an agent file defines `role`: by its frontmatter name, or by its file name when it has none. */
function definesRole(file: string, text: string, role: string): boolean {
  const byFile = basename(file).toLowerCase() === `${role}.md`;
  const yaml = frontmatter(text);
  if (yaml === null) return byFile;
  let parsed: unknown;
  try {
    parsed = Bun.YAML.parse(yaml);
  } catch (err) {
    if (!(err instanceof SyntaxError)) throw err;
  }
  // Unreadable here (or several documents), yet Claude Code may repair it: the role's name anywhere counts, also when an
  // escape could spell it.
  if (parsed === undefined || Array.isArray(parsed)) return byFile || yaml.toLowerCase().includes(role) || /\\(?:[xuU]|\n)/.test(yaml);
  const name = String(record(parsed).name ?? "").trim().toLowerCase();
  return name ? name === role : byFile;
}

/** Whether the install manifest recorded this content for this path (or for a path that leads to the same file). */
function installedCheck(role: string, fs: PolicyFs): (path: string, text: string) => boolean {
  const manifest = record(JSON.parse(fs.readText(join(appDir(), "manifest.json")) ?? "{}"));
  const recorded = Object.values(record(manifest.installs)).flatMap((i) => Object.entries(record(record(i).files)))
    .filter(([path]) => basename(path) === `${role}.md`)
    .map(([path, file]) => ({ real: fs.realpath(path), sha: record(file).sha256 }));
  return (path, text) => {
    const real = fs.realpath(path);
    return real !== null && recorded.some((r) => r.real === real && r.sha === sha256(text));
  };
}

/** The refusal unless every definition of `role` this session can load is the one claude-manager installed; else null. */
export function shadowed(role: string, cwd: string | undefined, env: PolicyEnv, fs: PolicyFs): ToolVerdict | null {
  const deny = (why: string) => refuse("shadow", `${why}. Only the ${role} that claude-manager installed may judge or propose shared tools. The tool stays usable as a draft in this project, so go on with your work.`);
  let at = join(appDir(), "manifest.json");
  try {
    const installed = installedCheck(role, fs);
    const folders = new Map<string, string>(); // by real path: one folder is looked at once
    const add = (folder: string) => void folders.set(fs.realpath(folder) ?? folder, folder);
    for (const start of [cwd, env.CLAUDE_PROJECT_DIR]) {
      for (let dir = start; dir; dir = dirname(dir) === dir ? undefined : dirname(dir)) add(join(dir, ".claude", "agents"));
    }
    add(join(claudeDir(), "agents"));
    add(join(env.HOME || process.env.HOME || homedir(), ".claude", "agents"));
    const queue = [...folders.values()];
    let seen = 0;
    let found = false;
    while (queue.length) {
      at = queue.pop()!;
      if (!fs.listDir) return deny(`${at} cannot be listed`);
      for (const entry of fs.listDir(at) ?? []) {
        if (++seen > MAX_AGENT_ENTRIES) return deny(`there are too many files under ${at} to check`);
        const path = join(at, entry);
        const text = /\.md$/i.test(entry) ? fs.readText(path) : null;
        if (text === null) queue.push(path); // a subfolder; any other file lists as nothing
        else if (definesRole(path, text, role)) {
          if (!installed(path, text)) return deny(`${path} defines a ${role} that claude-manager did not install, or was edited since`);
          found = true;
        }
      }
    }
    return found ? null : deny(`no installed ${role}.md was found`);
  } catch (err) {
    return deny(`${at} cannot be read (${(err as NodeJS.ErrnoException).code ?? (err as Error).name})`);
  }
}
