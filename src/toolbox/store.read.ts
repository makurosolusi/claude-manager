import { lstatSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { readHistory, recordedSha } from "./store.history.ts";
import { versionDir } from "./store.paths.ts";
import { checkFilePath, ENTRY_NAMES } from "./store.schema.ts";
import type { LoadedVersion } from "./store.types.ts";

/** SHA-256 over each file's relative path, length and bytes, in path order. */
export function hashFiles(files: Record<string, Uint8Array | string>): string {
  const hash = new Bun.CryptoHasher("sha256");
  for (const path of Object.keys(files).sort()) {
    const bytes = Buffer.from(files[path]!);
    hash.update(`${path}\0${bytes.length}\0`);
    hash.update(bytes);
  }
  return hash.digest("hex");
}

/** Every file under `dir` by relative path; links, odd files and unsafe names are refused. */
function readTree(dir: string, label: string, prefix = ""): Record<string, Buffer> {
  const out: Record<string, Buffer> = {};
  for (const name of readdirSync(join(dir, prefix))) {
    const path = prefix ? `${prefix}/${name}` : name;
    const info = lstatSync(join(dir, path));
    if (info.isSymbolicLink()) throw new Error(`${label}: ${path} is a symbolic link`);
    if (name === ".DS_Store" && info.isFile()) continue; // Finder leaves it behind; it is no part of the tool
    checkFilePath(path);
    if (info.isDirectory()) Object.assign(out, readTree(dir, label, path));
    else if (info.isFile()) out[path] = readFileSync(join(dir, path));
    else throw new Error(`${label}: ${path} is not a plain file`);
  }
  return out;
}

/** One version, only if its files are exactly what was recorded when it was written. */
export function loadVersion(id: string, version: number): LoadedVersion {
  const dir = versionDir(id, version);
  const label = `${id} v${version}`;
  const { events, broken } = readHistory(id);
  const recorded = recordedSha(events, version);
  if (!recorded) {
    const lines = broken.length ? ` (damaged history lines: ${broken.map((b) => b.line).join(", ")})` : "";
    throw new Error(`${label}: history has no record of this version${lines}`);
  }
  let bytes: Record<string, Buffer>;
  try {
    bytes = readTree(dir, label);
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === "ENOENT") throw new Error(`${label}: its folder or a file is missing`, { cause: err });
    throw err;
  }
  const sha256 = hashFiles(bytes);
  if (sha256 !== recorded) throw new Error(`${label}: files changed after it was written (sha256 mismatch), so it is not used`);
  const files = Object.fromEntries(Object.entries(bytes).map(([p, b]) => [p, b.toString("utf8")]));
  const entry = ENTRY_NAMES.find((n) => n in files);
  if (!entry || !files["tool.json"] || !files["cases.json"]) throw new Error(`${label}: tool.json, cases.json or the entry script is missing`);
  return { manifest: JSON.parse(files["tool.json"]), entry, files, cases: JSON.parse(files["cases.json"]), sha256, dir, broken };
}
