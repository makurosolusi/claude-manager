import { copyFileSync, constants, lstatSync, mkdirSync, readdirSync, rmSync, statSync } from "node:fs";
import { basename, extname, join, relative, sep } from "node:path";
import { CliError } from "../cli.error.ts";
import { FileError } from "./workspace.files.ts";
import { confine, touchesGit } from "./workspace.path.ts";

// Copy / Paste / Duplicate of the Workspace file tree: one item into a folder of the same project, under a free name.
// Same guards as the other writes (confine: no `..`, no symlink out, no .git); links inside a copied folder are skipped,
// never followed, so a copy cannot pull in what lies outside the root.

/** A folder copy stops (before anything is written) past this many entries or bytes. */
export const MAX_COPY_ENTRIES = 10_000;
export const MAX_COPY_BYTES = 256 * 1024 * 1024;
const STATUS = { badRequest: 400, notFound: 404, tooLarge: 413 } as const;
const MAX_SUFFIX = 1000;

export interface CopyOp { op: "copy"; from: string; /** The folder to copy into ("" = the project folder). */ dir: string }

const present = (p: string) => {
  try {
    lstatSync(p);
    return true;
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === "ENOENT") return false;
    throw err;
  }
};

/** `name`, or `name copy`, `name copy 2`, ... (before the extension of a file) until `taken` says it is free. */
export function freeName(name: string, isDir: boolean, taken: (candidate: string) => boolean): string {
  if (!taken(name)) return name;
  const ext = isDir ? "" : extname(name);
  const stem = ext && name.length > ext.length ? name.slice(0, -ext.length) : name;
  const suffix = ext && name.length > ext.length ? ext : "";
  for (let n = 1; n <= MAX_SUFFIX; n++) {
    const candidate = `${stem} copy${n > 1 ? ` ${n}` : ""}${suffix}`;
    if (!taken(candidate)) return candidate;
  }
  throw new FileError(`${name}: too many copies in this folder`, 409, "exists");
}

/** Entries and bytes under `abs`, skipping links and .git; throws 413 once past a limit so nothing is written. */
function measure(abs: string, seen = { entries: 0, bytes: 0 }): void {
  for (const e of readdirSync(abs, { withFileTypes: true })) {
    if (e.isSymbolicLink() || touchesGit(e.name)) continue;
    const p = join(abs, e.name);
    if (++seen.entries > MAX_COPY_ENTRIES) throw new FileError(`${basename(abs)}: over ${MAX_COPY_ENTRIES} items, too big to copy here`, STATUS.tooLarge, "too-large");
    if (e.isDirectory()) measure(p, seen);
    else if (e.isFile() && (seen.bytes += lstatSync(p).size) > MAX_COPY_BYTES) throw new FileError(`${basename(abs)}: over ${MAX_COPY_BYTES / 1024 / 1024} MB, too big to copy here`, STATUS.tooLarge, "too-large");
  }
}

function copyTree(from: string, to: string): void {
  mkdirSync(to);
  for (const e of readdirSync(from, { withFileTypes: true })) {
    if (e.isSymbolicLink() || touchesGit(e.name)) continue;
    if (e.isDirectory()) copyTree(join(from, e.name), join(to, e.name));
    else if (e.isFile()) copyFileSync(join(from, e.name), join(to, e.name), constants.COPYFILE_EXCL);
  }
}

/** Copies `from` into folder `dir` under a free name ("x copy.txt" when "x.txt" is taken) and returns the new path (409 never: the name is always new). */
export function copyItem(root: string, op: CopyOp): { path: string; created: true } {
  if (!op.from.replace(/[\\/.]+/g, "")) throw new FileError("path: the project folder itself cannot be copied", STATUS.badRequest);
  if (touchesGit(op.from)) throw new FileError(`${op.from}: .git is not copied here`, STATUS.badRequest);
  const src = confine(root, op.from, false);
  const dir = confine(root, op.dir, true);
  const own = present(src) ? lstatSync(src) : null;
  if (!own) throw new FileError(`${op.from}: not found`, STATUS.notFound);
  if (own.isSymbolicLink()) throw new FileError(`${op.from}: links are not copied`, STATUS.badRequest);
  if (!own.isFile() && !own.isDirectory()) throw new FileError(`${op.from}: only files and folders are copied`, STATUS.badRequest);
  const into = present(dir) ? statSync(dir, { throwIfNoEntry: false }) : undefined;
  if (!into?.isDirectory()) throw new FileError(`${op.dir || "."}: not a folder`, into ? STATUS.badRequest : STATUS.notFound);
  if (own.isDirectory() && `${dir}${sep}`.startsWith(`${src}${sep}`)) throw new FileError(`${op.from}: a folder cannot be copied into itself`, STATUS.badRequest);
  if (own.isDirectory()) measure(src);
  else if (own.size > MAX_COPY_BYTES) throw new FileError(`${op.from}: over ${MAX_COPY_BYTES / 1024 / 1024} MB, too big to copy here`, STATUS.tooLarge, "too-large");

  const name = freeName(basename(src), own.isDirectory(), (n) => present(join(dir, n)));
  const dest = confine(root, relative(root, join(dir, name)), true);
  try {
    if (own.isDirectory()) copyTree(src, dest);
    else copyFileSync(src, dest, constants.COPYFILE_EXCL);
  } catch (err) {
    const code = (err as NodeJS.ErrnoException).code;
    if (code === "EEXIST") throw new FileError(`${op.from}: the copy's name was taken meanwhile, try again`, 409, "exists"); // not ours to clean up
    rmSync(dest, { recursive: true, force: true }); // a half copy is worse than none (dest was free, so it is ours)
    if (err instanceof CliError || err instanceof FileError) throw err;
    throw new FileError(`copy ${op.from}: ${code ?? (err as Error).message}`, 500);
  }
  return { path: relative(root, dest).split(sep).join("/"), created: true };
}
