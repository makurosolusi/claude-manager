import { existsSync, readdirSync, statSync } from "node:fs";
import { basename, join, relative, sep } from "node:path";
import { maskText } from "../claude/secret.mask.ts";
import { isSecretPath } from "../policy/policy.eval.paths.ts";
import { realPath } from "../storage/path.real.ts";
import { gitQuick } from "../tasks/tasks.git.ts";
import { DOC_BYTES_MAX } from "../tasks/tasks.types.ts";

// A project's documents: which files they are, and the pieces each is cut into. Reads the project, never writes to it.

/** A longer section is cut at its paragraphs. */
export const PIECE_CHARS = 1500;
const README = "README.md";
const PRIVATE_KEY = /-----BEGIN [A-Z ]*PRIVATE KEY-----/;

export interface Cut { title: string; text: string }

/** A private key can span pieces that each look harmless, so a whole text holding one is left out. */
export const holdsKey = (text: string): boolean => PRIVATE_KEY.test(text);
export const looksPrivate = (text: string): boolean => holdsKey(text) || maskText(text, { prose: true }).masked;

function walk(dir: string, rel: string, out: string[]): void {
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    if (entry.name.startsWith(".") || entry.name === "node_modules") continue;
    const path = `${rel}/${entry.name}`;
    if (entry.isDirectory()) walk(join(dir, entry.name), path, out);
    else if (entry.name.endsWith(".md")) out.push(path);
  }
}

/** The documents of the project at `root`, as paths from it; null when git could not say, so nothing is to be concluded. */
export async function listDocs(root: string): Promise<string[] | null> {
  if (existsSync(join(root, ".git"))) {
    const git = await gitQuick(root, ["ls-files", "-z", "-co", "--exclude-standard", "--", ":(glob)docs/**/*.md", README]);
    return git.code === 0 && !git.timedOut ? [...new Set(git.out.split("\0").filter(Boolean))] : null;
  }
  const out: string[] = [];
  if (existsSync(join(root, "docs")) && statSync(join(root, "docs")).isDirectory()) walk(join(root, "docs"), "docs", out);
  if (existsSync(join(root, README))) out.push(README);
  return out;
}

/** The file's time and size; null when it is not to be indexed: gone, secret by name, too big, or a link leaving the project. */
export function statDoc(realRoot: string, rel: string): { mtime: number; size: number } | null {
  if (isSecretPath(rel)) return null;
  let real: string;
  try {
    real = realPath(join(realRoot, rel));
  } catch (err) {
    if (["ENOENT", "ENOTDIR", "ELOOP"].includes((err as NodeJS.ErrnoException).code ?? "")) return null;
    throw new Error(`resolve ${rel} in ${realRoot}: ${(err as Error).message}`, { cause: err });
  }
  if (!real.startsWith(realRoot + sep) || isSecretPath(relative(realRoot, real))) return null;
  const st = statSync(real, { throwIfNoEntry: false });
  return st?.isFile() && st.size <= DOC_BYTES_MAX ? { mtime: Math.trunc(st.mtimeMs), size: st.size } : null;
}

/** Text cut into pieces of at most PIECE_CHARS, at paragraphs where it can be. */
export function cutText(text: string): string[] {
  const out: string[] = [];
  let piece = "";
  for (const paragraph of text.trim().split(/\n\s*\n/)) {
    if (piece && piece.length + paragraph.length + 2 > PIECE_CHARS) {
      out.push(piece);
      piece = "";
    }
    piece = piece ? `${piece}\n\n${paragraph}` : paragraph;
    while (piece.length > PIECE_CHARS) {
      out.push(piece.slice(0, PIECE_CHARS));
      piece = piece.slice(PIECE_CHARS);
    }
  }
  if (piece) out.push(piece);
  return out;
}

/** A document cut at its headings (fenced code has none); a piece's title is the document's title and the headings above it. */
export function cutDoc(rel: string, markdown: string): Cut[] {
  const sections: { path: { level: number; name: string }[]; lines: string[] }[] = [{ path: [], lines: [] }];
  let fence = "";
  let docTitle = "";
  for (const line of markdown.split(/\r?\n/)) {
    const mark = /^\s*(```|~~~)/.exec(line)?.[1];
    if (mark && (!fence || fence === mark)) fence = fence ? "" : mark;
    const heading = fence ? null : /^(#{1,6})\s+(.*?)(?:\s+#+)?\s*$/.exec(line);
    if (!heading) {
      sections.at(-1)!.lines.push(line);
      continue;
    }
    const level = heading[1]!.length;
    const name = heading[2]!;
    if (level === 1 && !docTitle) docTitle = name;
    sections.push({ path: [...sections.at(-1)!.path.filter((h) => h.level < level), { level, name }], lines: [] });
  }
  const top = docTitle || basename(rel, ".md");
  return sections.flatMap(({ path, lines }) => {
    const names = path.map((h) => h.name);
    const title = [top, ...(names[0] === docTitle ? names.slice(1) : names)].join(" › ");
    return cutText(lines.join("\n")).map((text) => ({ title, text }));
  });
}
