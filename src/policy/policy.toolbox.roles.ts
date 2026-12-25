import { homedir } from "node:os";
import { basename, dirname, join } from "node:path";
import { appDir, claudeDir } from "../app.paths.ts";
import { record, refuse, type ToolVerdict } from "./policy.toolbox.verbs.ts";
import type { PolicyEnv, PolicyFs } from "./policy.types.ts";

// Only the reviewer and toolsmith claude-manager installed judge or propose shared tools: every agent file that defines
// the role must hold what the install manifest recorded for a `<role>.md`, wherever the copy lies (another worktree holds
// the same install), and one must exist (the host starts managers with `--agent <name>`, so their agents come from files).
// Not seen: a file changed back or removed after the session loaded it, an agent given with `--agents`, managed settings.
// Limits: this proves who judges, not what it was told. A brief or a lesson can still steer a reviewer; a refused permit
// may be used by another agent with exactly the same words and folder within its short life; a script file that goes
// online is not seen (policy.toolbox.online.ts).
// Hook fast path: light imports only, the manifest as plain JSON.

/** More folder entries than this under the agents folders and the role counts as shadowed. */
const MAX_AGENT_ENTRIES = 500;
/** A longer agent file, or a longer line in its frontmatter, is not read: who it defines cannot be told, so it counts as the role. */
const MAX_AGENT_CHARS = 64 * 1024;
const MAX_LINE_CHARS = 4 * 1024;

const sha256 = (text: string) => new Bun.CryptoHasher("sha256").update(text).digest("hex");

/**
 * The YAML after the opening `---`, cut both ways: at a line that is `---` (an indented one is text of a block value),
 * and at the first `---` wherever it stands, as Claude Code does. Empty when the file has no frontmatter; an unclosed
 * block runs to the end of the file.
 */
function frontmatters(text: string): string[] {
  const [, rest] = /^﻿?\s*---[^\S\n]*\n([\s\S]*)$/.exec(text.replace(/\r\n?/g, "\n")) ?? [];
  return rest === undefined ? [] : [...new Set([rest.split(/^---[^\S\n]*$/m)[0]!, rest.split("---")[0]!])];
}

/** `name` as a key, with its value on the line: plain, quoted, tagged or after `? `. A key with an escape may spell it. */
const NAME_KEY = /^\s*(?:\?\s+)?(?:[!&]\S*\s+)*(?:name|"name"|'name'|"[^"\\]*\\.*")\s*:(.*)$/;
const NAME_ALONE = /^\s*\?\s+(?:[!&]\S*\s+)*(?:name|"name"|'name')\s*(?:#.*)?$/;
/** A key that is not spelled on its line (a block, an alias, a list) or that brings in other keys (`<<`). */
const ODD_KEY = /^\s*(?:\?\s*(?:[|>&!*"'#[]|$)|\*\S+\s*:|\[.*\]\s*:|["']?<<["']?\s*:)/;
const FLOW = /^\s*(?:[!&]\S*\s+)*\{/;

/** A value without comment, tag, anchor, block sign, quotes and case; empty when it stands on a later line. */
const plain = (value: string) => value.replace(/(?:^|\s)#.*$/, "").replace(/^\s*:(?=\s|$)/, "").trim().replace(/^(?:[!&]\S*(?:\s+|$))+/, "")
  .replace(/^[|>][-+\d]*$/, "").replace(/^["'[\s]+/, "").replace(/(?<!["'\]\s])["'\]\s]+$/, "").toLowerCase();

/** What the `name` keys of the text say, read by line; `role` for one that could spell it. `top`: outermost keys only. */
function nameKeys(yaml: string, role: string, top: boolean): string[] {
  const lines = yaml.split("\n");
  const first = lines.find((l) => /^\s*(?:[!&]\S*\s+)*[^\s#!&]/.test(l)) ?? "";
  const flow = top ? FLOW.test(first) : lines.some((l) => FLOW.test(l));
  const indent = /^\s*/.exec(first)![0];
  const parts = flow ? yaml.split(/[\n{},]/) : lines;
  const mentioned = yaml.toLowerCase().includes(role) || yaml.includes("\\");
  return parts.flatMap((part, i) => {
    if (top && !flow && !(part.startsWith(indent) && /^\S/.test(part.slice(indent.length)))) return [];
    const key = NAME_KEY.exec(part);
    if (!key && !NAME_ALONE.test(part)) return ODD_KEY.test(part) && mentioned ? [role] : [];
    let value = plain(key?.[1] ?? "");
    if (!value) {
      const next = plain(parts.slice(i + 1).find((p) => plain(p)) ?? "");
      value = /:(?:\s|$)/.test(next) ? "" : next; // another key: this one has no value
    }
    return value.includes("\\") || (value.startsWith("*") && mentioned) ? [role] : value ? [value] : [];
  });
}

/** True when an agent file defines `role`: by a name either cut gives, or by its file name when a cut gives none. */
function definesRole(file: string, text: string, role: string): boolean {
  const byFile = basename(file).toLowerCase() === `${role}.md`;
  if (text.length > MAX_AGENT_CHARS) return true;
  const cuts = frontmatters(text);
  if (cuts.some((yaml) => yaml.split("\n").some((line) => line.length > MAX_LINE_CHARS))) return true;
  if (!cuts.length) return byFile;
  return cuts.some((yaml) => {
    let parsed: unknown;
    try {
      parsed = Bun.YAML.parse(yaml);
    } catch (err) {
      if (!(err instanceof SyntaxError)) throw err;
    }
    const top = nameKeys(yaml, role, true);
    // Unreadable here (or several documents), yet Claude Code may repair it: every `name` key counts, no other text.
    if (parsed === undefined || Array.isArray(parsed)) return nameKeys(yaml, role, false).includes(role) || (byFile && !top.length);
    const name = String(record(parsed).name ?? "").trim().toLowerCase();
    // The parser keeps one of several `name` keys, Claude Code maybe another.
    return name === role || ((!name || top.length > 1) && top.includes(role)) || (byFile && !name);
  });
}

/** The content the install manifest recorded for this role, in any install. */
function installedHashes(role: string, fs: PolicyFs): Set<unknown> {
  const manifest = record(JSON.parse(fs.readText(join(appDir(), "manifest.json")) ?? "{}"));
  return new Set(Object.values(record(manifest.installs)).flatMap((i) => Object.entries(record(record(i).files)))
    .filter(([path]) => basename(path) === `${role}.md`).map(([, file]) => record(file).sha256));
}

/** The refusal unless every definition of `role` this session can load is the one claude-manager installed; else null. */
export function shadowed(role: string, cwd: string | undefined, env: PolicyEnv, fs: PolicyFs): ToolVerdict | null {
  const deny = (why: string) => refuse("shadow", `${why}. Only the ${role} that claude-manager installed may judge or propose shared tools. The tool stays usable as a draft in this project, so go on with your work.`);
  let at = join(appDir(), "manifest.json");
  try {
    const installed = installedHashes(role, fs);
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
          if (!installed.has(sha256(text))) return deny(`${path} defines a ${role} that claude-manager did not install, or was edited since`);
          found = true;
        }
      }
    }
    return found ? null : deny(`no installed ${role}.md was found`);
  } catch (err) {
    return deny(`${at} cannot be read (${(err as NodeJS.ErrnoException).code ?? (err as Error).name})`);
  }
}
