import { readdir } from "node:fs/promises";
import { join } from "node:path";
import { type Ran, runTool } from "../secrets/secrets.run.ts";

// Finds an app of this Mac by its name. The name is only compared with what the folders hold; it never becomes part of a path.

export type FoundApp = { name: string; path: string; bundleId: string } | { similar: string[] };
export interface AppsDeps {
  /** Folders with apps in them; `deep`: also one folder further down. */
  folders: { path: string; deep?: true }[];
  /** Single apps in a folder whose other programs are not for agents. */
  apps: string[];
  run(cmd: string[], stdin: string, timeoutMs: number): Promise<Ran>;
}

const DEFAULTS: AppsDeps = {
  folders: [{ path: "/Applications", deep: true }, { path: "/System/Applications" }, { path: "/System/Applications/Utilities" }],
  apps: ["/System/Library/CoreServices/Finder.app"],
  run: runTool,
};
const PLIST_TIMEOUT_MS = 5_000;
const SIMILAR_MAX = 5, SIMILAR_START = 3;
const APP = ".app";

/** A name as two apps are compared by: any case, with or without ".app". */
export const plainName = (name: string): string => {
  const s = name.normalize("NFC").trim().toLowerCase();
  return s.endsWith(APP) ? s.slice(0, -APP.length) : s;
};

async function entries(folder: string): Promise<string[]> {
  try {
    return (await readdir(folder)).filter((e) => !e.startsWith("."));
  } catch (err) {
    if (["ENOENT", "ENOTDIR", "EACCES", "EPERM"].includes((err as NodeJS.ErrnoException).code ?? "")) return []; // no apps for us there
    throw new Error(`look for apps in ${folder}`, { cause: err });
  }
}

async function installed(folders: AppsDeps["folders"]): Promise<string[]> {
  const lists = await Promise.all(folders.map(async ({ path, deep }) => {
    const paths = (await entries(path)).map((e) => join(path, e));
    const apps = paths.filter((p) => p.endsWith(APP));
    if (!deep) return apps;
    const below = await Promise.all(paths.filter((p) => !p.endsWith(APP)).map(async (p) => (await entries(p)).map((e) => join(p, e))));
    return [...apps, ...below.flat().filter((p) => p.endsWith(APP))];
  }));
  return lists.flat();
}

const nameAt = (path: string) => path.slice(path.lastIndexOf("/") + 1, -APP.length);

export async function findApp(name: string, deps: Partial<AppsDeps> = {}): Promise<FoundApp> {
  const { folders, apps, run } = { ...DEFAULTS, ...deps };
  const want = plainName(name);
  const all = [...(await installed(folders)), ...apps];
  const path = all.find((p) => plainName(nameAt(p)) === want);
  if (!path) {
    const near = (n: string) => n.includes(want) || want.includes(n) || n.slice(0, SIMILAR_START) === want.slice(0, SIMILAR_START);
    return { similar: want ? [...new Set(all.map(nameAt))].filter((n) => near(plainName(n))).sort().slice(0, SIMILAR_MAX) : [] };
  }
  const r = await run(["/usr/bin/plutil", "-extract", "CFBundleIdentifier", "raw", "-o", "-", join(path, "Contents", "Info.plist")], "", PLIST_TIMEOUT_MS);
  const bundleId = r.out.trim();
  if (r.code !== 0 || !bundleId) throw new Error(`read the bundle id of ${path}: exit ${r.code}: ${r.err.trim()}`);
  return { name: nameAt(path), path, bundleId };
}
