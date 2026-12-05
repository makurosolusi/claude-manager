import { mkdir, rm, rmdir } from "node:fs/promises";
import { existsSync, lstatSync } from "node:fs";
import { dirname } from "node:path";
import { sha256 } from "../storage/json.file.ts";

// One file claude-manager writes into ~/.claude beside the owner's own (the skill, the /division command). Never replaces
// a file it didn't write, and keeps one the owner edited: install leaves it alone and uninstall keeps it.

/** What `install` recorded about the file; `madeRoot` = it also made the `root` folder (`skills`, `commands`). */
export interface OwnedFileRecord { path: string; sha256: string; madeRoot?: true }
export type OwnedFileOp = { path: string; op: "create" | "update" | "unchanged" | "remove" | "keep-modified" };

const read = async (path: string) => ((await Bun.file(path).exists()) ? Bun.file(path).text() : undefined);
/** The folders between the file and `root` are ours (a skill's own folder); the file itself when it sits in `root`. */
const claim = (path: string, root: string) => (dirname(path) === root ? path : dirname(path));
/** A file, folder or link the owner made there: anything in the spot that isn't the file we recorded. */
const occupied = (spot: string) => lstatSync(spot, { throwIfNoEntry: false }) !== undefined;

/** What writing `text` to `path` (somewhere under `root`) would do now; `write` is absent when nothing is written. */
export async function planOwnedFile(path: string, root: string, text: string, prior: OwnedFileRecord | undefined): Promise<{ op: OwnedFileOp; record?: OwnedFileRecord; write?: () => Promise<void> }> {
  const onDisk = await read(path);
  const madeRoot = prior ? prior.madeRoot : !existsSync(root) || undefined;
  const record: OwnedFileRecord = { path, sha256: sha256(text), ...(madeRoot ? { madeRoot } : {}) };
  if (onDisk === text && prior) return { op: { path, op: "unchanged" }, record };
  const ours = prior !== undefined && onDisk !== undefined && sha256(onDisk) === prior.sha256;
  if (!ours && (onDisk !== undefined || occupied(claim(path, root)))) return { op: { path, op: "keep-modified" }, ...(prior ? { record: prior } : {}) };
  return {
    op: { path, op: ours ? "update" : "create" }, record,
    write: async () => {
      await mkdir(dirname(path), { recursive: true });
      await Bun.write(path, text);
    },
  };
}

/** Removes the recorded file, its own folder and the root it made when that leaves them empty; one the owner edited is kept. */
export async function planRemoveOwnedFile(rec: OwnedFileRecord, root: string): Promise<{ op: OwnedFileOp; write?: () => Promise<void> } | undefined> {
  const onDisk = await read(rec.path);
  if (onDisk === undefined) return undefined;
  if (sha256(onDisk) !== rec.sha256) return { op: { path: rec.path, op: "keep-modified" } };
  const dirs = [...(dirname(rec.path) !== root ? [dirname(rec.path)] : []), ...(rec.madeRoot ? [root] : [])];
  return {
    op: { path: rec.path, op: "remove" },
    write: async () => {
      await rm(rec.path, { force: true });
      for (const dir of dirs) {
        if (!existsSync(dir)) continue;
        await rmdir(dir).catch((err: NodeJS.ErrnoException) => {
          if (err.code !== "ENOTEMPTY" && err.code !== "EEXIST") throw new Error(`remove folder ${dir}: ${err.message}`, { cause: err });
        });
      }
    },
  };
}
