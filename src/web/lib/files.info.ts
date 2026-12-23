import { apiJson } from "./workspace.files.ts";

// Client calls of the Info panel (server: src/server/files.info.ts).

const BASE = "/api/workspace/files";

export interface FileInfo {
  path: string; name: string; type: "file" | "dir" | "symlink" | "other"; size: number; mode: number; rwx: string; octal: string;
  uid: number | null; gid: number | null; owner: string | null; group: string | null;
  created: string; modified: string; accessed: string; mime: string; target: string | null; git: string | null; lastCommit: { author: string; at: string } | null; items: number | null; canChmod: boolean;
}
export interface DirSize { bytes: number; entries: number; complete: boolean }

const q = (root: string, path: string) => new URLSearchParams({ root, path }).toString();

export const getInfo = (root: string, path: string) => apiJson<FileInfo>("GET", `${BASE}/info?${q(root, path)}`);
export const getDirSize = (root: string, path: string) => apiJson<DirSize>("GET", `${BASE}/size?${q(root, path)}`);
export const setMode = (root: string, path: string, mode: string) => apiJson<FileInfo>("POST", `${BASE}/chmod?${new URLSearchParams({ root })}`, { json: { path, mode } });

const BITS = 9;
/** Octal text ("644") from nine rwx flags in the order r w x for owner, group, others. */
export const octalOf = (flags: readonly boolean[]): string =>
  [0, 3, 6].map((i) => (flags[i] ? 4 : 0) + (flags[i + 1] ? 2 : 0) + (flags[i + 2] ? 1 : 0)).join("");
/** Nine rwx flags from octal text; null when it is not three octal digits. */
export function flagsOf(octal: string): boolean[] | null {
  if (!/^[0-7]{3}$/.test(octal)) return null;
  return Array.from({ length: BITS }, (_, i) => (Number(octal[Math.floor(i / 3)]) & (4 >> i % 3)) !== 0);
}
