import { lstatSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { claudeDir } from "../app.paths.ts";
import { CliError } from "../cli.error.ts";
import { sha256 } from "../storage/json.file.ts";
import { ContractError } from "./contract/contract.check.ts";
import { assertBundle, assertBundlePath, assertTextContent, sortFiles } from "./contract/contract.bundle.ts";
import { MAX_AGENT_FILE_BYTES, MAX_BUNDLE_FILES, type BundleFile } from "./contract/contract.types.ts";

// The Agent Skill folder bundled with an agent: ~/.claude/skills/<local name>/ when the agent lists its own name in
// `skills`. Every file is collected or the whole publish is refused: nothing is skipped silently.

/** A bundle file with its text, as uploaded. */
export interface PublishFile extends BundleFile { content: string }

const EXECUTABLE_BIT = 0o111;
/** OS litter that is never part of a skill: left out silently and listed as "ignored" in the dry run. */
const IGNORED_FILES = [".DS_Store", "Thumbs.db"];
const FRONT_NAME = /^name:[ \t]*.*$/m;

/** True when the agent's `skills` front matter names the skill that ships with it. */
export const bundlesOwnSkill = (skills: unknown, local: string): boolean => Array.isArray(skills) && skills.includes(local);

/**
 * `0755` or `0644` for a file. A POSIX file system says it with the executable bits; Windows has none (stat reports every
 * file as plain), so there a `#!` first line is what makes a script executable for whoever installs it elsewhere.
 */
export function modeOf(stMode: number, bytes: Uint8Array, platform: NodeJS.Platform = process.platform): "0644" | "0755" {
  const executable = platform === "win32" ? bytes[0] === 0x23 && bytes[1] === 0x21 : (stMode & EXECUTABLE_BIT) !== 0;
  return executable ? "0755" : "0644";
}

/** The `name:` of SKILL.md's front matter set to `slug` (the folder is installed under the listing slug). */
function renameSkill(md: string, slug: string): string {
  const m = /^(---\r?\n)([\s\S]*?)(\r?\n---)/.exec(md);
  if (!m || !FRONT_NAME.test(m[2]!)) return md;
  return md.replace(m[0], `${m[1]}${m[2]!.replace(FRONT_NAME, `name: ${slug}`)}${m[3]}`);
}

function walk(root: string, rel: string, out: string[], local: string, ignored: string[]): void {
  for (const name of readdirSync(join(root, rel)).sort()) {
    const path = rel ? `${rel}/${name}` : name;
    if (IGNORED_FILES.includes(name)) {
      ignored.push(path);
      continue;
    }
    const st = lstatSync(join(root, path));
    if (st.isSymbolicLink()) throw new CliError(`${local}: skill file ${path} is a symlink; replace it with a real file`, 1, "invalid", "bundle-symlink");
    if (st.isDirectory()) walk(root, path, out, local, ignored);
    else if (st.isFile()) out.push(path);
    else throw new CliError(`${local}: skill file ${path} is not a regular file`, 1, "invalid", "bundle-bad-file");
    if (out.length > MAX_BUNDLE_FILES) throw new CliError(`${local}: the skill has more than ${MAX_BUNDLE_FILES} files`, 1, "invalid", "bundle-too-big");
  }
}

/** The skill folder of `local` as sorted, contract-checked text files; throws a CliError naming the first problem. Skipped OS litter is added to `ignored`. */
export function collectSkillFiles(local: string, slug: string, ignored: string[] = []): PublishFile[] {
  const root = join(claudeDir(), "skills", local);
  try {
    const paths: string[] = [];
    if (!lstatSync(root).isDirectory()) throw new CliError(`${local}: ${root} is not a folder`, 1, "invalid", "bundle-missing");
    walk(root, "", paths, local, ignored);
    const files = paths.map((path): PublishFile => {
      assertBundlePath(path, path);
      const st = lstatSync(join(root, path));
      if (st.size > MAX_AGENT_FILE_BYTES) throw new ContractError(path, `over ${MAX_AGENT_FILE_BYTES} bytes`);
      const bytes = readFileSync(join(root, path));
      assertTextContent(bytes, path);
      let content = new TextDecoder().decode(bytes);
      if (path === "SKILL.md" && slug !== local) content = renameSkill(content, slug);
      const size = new TextEncoder().encode(content).length;
      if (size > MAX_AGENT_FILE_BYTES) throw new ContractError(path, `over ${MAX_AGENT_FILE_BYTES} bytes`);
      return { path, content, size, sha256: sha256(content), mode: modeOf(st.mode, bytes) };
    });
    assertBundle(files);
    return sortFiles(files) as PublishFile[];
  } catch (err) {
    if (err instanceof CliError) throw err;
    if (err instanceof ContractError) throw new CliError(`${local}: the skill folder cannot be published: ${err.message}`, 1, "invalid", "bundle-invalid");
    if ((err as NodeJS.ErrnoException).code === "ENOENT") throw new CliError(`${local}: skills lists "${local}" but ${root} does not exist`, 1, "invalid", "bundle-missing");
    throw new CliError(`${local}: reading the skill folder failed: ${(err as Error).message}`, 1, "invalid", "bundle-unreadable");
  }
}
