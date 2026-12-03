import { File, FileArchive, FileBraces, FileCode, FileCog, FileImage, FileLock, FileTerminal, FileText, FileType, Folder, FolderOpen, Lock, type LucideIcon } from "lucide-react";

type Kind = { icon: LucideIcon; tone: string };

const CODE_TS: Kind = { icon: FileCode, tone: "text-sky-600 dark:text-sky-400" };
const CODE_JS: Kind = { icon: FileCode, tone: "text-amber-600 dark:text-amber-300" };
const CODE: Kind = { icon: FileCode, tone: "text-violet-600 dark:text-violet-400" };
const STYLE: Kind = { icon: FileType, tone: "text-pink-600 dark:text-pink-400" };
const DATA: Kind = { icon: FileBraces, tone: "text-yellow-600 dark:text-yellow-400" };
const DOC: Kind = { icon: FileText, tone: "text-blue-600 dark:text-blue-400" };
const IMAGE: Kind = { icon: FileImage, tone: "text-emerald-600 dark:text-emerald-400" };
const SHELL: Kind = { icon: FileTerminal, tone: "text-lime-700 dark:text-lime-400" };
const CONFIG: Kind = { icon: FileCog, tone: "text-slate-500 dark:text-slate-400" };
const LOCK: Kind = { icon: FileLock, tone: "text-muted-foreground" };
const ARCHIVE: Kind = { icon: FileArchive, tone: "text-orange-600 dark:text-orange-400" };
const PLAIN: Kind = { icon: File, tone: "text-muted-foreground" };

const BY_EXT: Record<string, Kind> = {
  ts: CODE_TS, tsx: CODE_TS, mts: CODE_TS, cts: CODE_TS, js: CODE_JS, jsx: CODE_JS, mjs: CODE_JS, cjs: CODE_JS,
  py: CODE, go: CODE, rs: CODE, java: CODE, rb: CODE, php: CODE, c: CODE, h: CODE, cpp: CODE, cs: CODE, swift: CODE, kt: CODE, sql: CODE, html: CODE, vue: CODE, svelte: CODE,
  css: STYLE, scss: STYLE, sass: STYLE, less: STYLE,
  json: DATA, jsonc: DATA, yaml: DATA, yml: DATA, toml: DATA, xml: DATA, csv: DATA,
  md: DOC, mdx: DOC, txt: DOC, rst: DOC,
  png: IMAGE, jpg: IMAGE, jpeg: IMAGE, gif: IMAGE, webp: IMAGE, svg: IMAGE, ico: IMAGE,
  sh: SHELL, bash: SHELL, zsh: SHELL, fish: SHELL,
  env: CONFIG, ini: CONFIG, conf: CONFIG, lock: LOCK, zip: ARCHIVE, gz: ARCHIVE, tgz: ARCHIVE, tar: ARCHIVE,
};
const BY_NAME: Record<string, Kind> = { dockerfile: CONFIG, makefile: SHELL, "bun.lock": LOCK, "bun.lockb": LOCK, ".gitignore": CONFIG, ".env": CONFIG };

/** The icon and colour a file name gets in the tree and in editor tabs (by full name, then by extension). */
export function fileKind(name: string): Kind {
  const lower = name.toLowerCase();
  if (BY_NAME[lower]) return BY_NAME[lower];
  if (lower.startsWith(".env")) return CONFIG;
  const dot = lower.lastIndexOf(".");
  return (dot >= 0 && BY_EXT[lower.slice(dot + 1)]) || PLAIN;
}

/** A 16 px file-type, folder or lock icon; decorative (the row says the name). */
export function FileIcon({ name, kind = "file", open = false, muted = false }: { name: string; kind?: "file" | "dir" | "blocked"; open?: boolean; muted?: boolean }) {
  const cls = "size-4 shrink-0";
  if (kind === "blocked") return <Lock aria-hidden className={`${cls} text-muted-foreground`} />;
  if (kind === "dir") {
    const Icon = open ? FolderOpen : Folder;
    return <Icon aria-hidden className={`${cls} ${muted ? "text-muted-foreground/70" : "text-sky-700/80 dark:text-sky-300/80"}`} />;
  }
  const k = fileKind(name);
  return <k.icon aria-hidden className={`${cls} ${muted ? "text-muted-foreground/70" : k.tone}`} />;
}
