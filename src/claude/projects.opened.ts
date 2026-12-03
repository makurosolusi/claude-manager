import { existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { appDir } from "../app.paths.ts";

// Folders the owner added with Open Folder (`claude-manager projects add`): they are projects even before any chat ran there.

/** Most folders kept; the oldest fall off. */
export const MAX_OPENED_FOLDERS = 50;
const FILE_VERSION = 1;

export interface OpenedFolder { path: string; openedAt: string }

/** appDir()/workspace/folders.json, as `{version, folders}` newest first. */
export const openedFile = () => join(appDir(), "workspace", "folders.json");

/** The saved folders, newest first; a missing or broken file is an empty list (never moved or rewritten here). */
export function openedFolders(): OpenedFolder[] {
  const file = openedFile();
  if (!existsSync(file)) return [];
  try {
    const parsed = JSON.parse(readFileSync(file, "utf8")) as { folders?: unknown };
    if (!Array.isArray(parsed.folders)) return [];
    return parsed.folders.filter((f): f is OpenedFolder => typeof f?.path === "string" && typeof f?.openedAt === "string");
  } catch (err) {
    console.warn(`workspace: opened folders ignored, cannot read ${file}: ${(err as Error).message}`);
    return [];
  }
}

/** Saves `path` (a real, already validated path) as the newest folder; returns its `openedAt`. */
export function addOpenedFolder(path: string, now = new Date()): string {
  const openedAt = now.toISOString();
  const folders = [{ path, openedAt }, ...openedFolders().filter((f) => f.path !== path)].slice(0, MAX_OPENED_FOLDERS);
  const file = openedFile();
  const tmp = `${file}.${process.pid}.tmp`;
  try {
    mkdirSync(dirname(file), { recursive: true });
    writeFileSync(tmp, `${JSON.stringify({ version: FILE_VERSION, folders })}\n`);
    renameSync(tmp, file);
  } catch (err) {
    rmSync(tmp, { force: true });
    throw new Error(`save opened folder ${path} to ${file}: ${(err as Error).message}`, { cause: err });
  }
  return openedAt;
}
