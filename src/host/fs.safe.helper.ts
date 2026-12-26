// The fs.safe helper: a child process that runs filesystem calls for the host, one at a time, in the order they arrive.
// It is started with `bun -e` from the source of `helperMain` (see fs.safe.ts), so `helperMain` must stay self-contained:
// no imports, no outer names, built-in modules through process.getBuiltinModule only. It never open()s a path: realpath
// walks segments with lstat/readlink (as storage/path.real.ts does), and readdir opens folders only (O_DIRECTORY).

/** What a path is, as fs.safe reports it. */
export type FsKind = "file" | "dir" | "link" | "fifo" | "other";
/** The plain stat fields fs.safe hands back (a Stats object does not survive the IPC channel). */
export interface FsInfo { kind: FsKind; size: number; mtimeMs: number; mode: number }
/** One readdir entry; `kind` is of the entry itself, a symlink stays "link". */
export interface FsEntry { name: string; kind: FsKind }
export type FsOp = "lstat" | "stat" | "readlink" | "readdir" | "realpath" | "exists" | "read" | "identity";
export interface HelperRequest { id: number; op: FsOp; path: string }
export type HelperReply = { id: number; ok: true; value: unknown } | { id: number; ok: false; code: string };

/** The helper's whole program. Runs in the child only. */
export function helperMain(): void {
  const fs = process.getBuiltinModule("node:fs");
  const P = process.getBuiltinModule("node:path");
  const MAX_SYMLINKS = 40;
  const READ_MAX = 1_048_576;
  const kindOf = (s: { isSymbolicLink(): boolean; isDirectory(): boolean; isFile(): boolean; isFIFO(): boolean }): FsKind =>
    s.isSymbolicLink() ? "link" : s.isDirectory() ? "dir" : s.isFile() ? "file" : s.isFIFO() ? "fifo" : "other";
  const info = (s: ReturnType<typeof fs.lstatSync> & object): FsInfo => ({ kind: kindOf(s), size: Number(s.size), mtimeMs: Number(s.mtimeMs), mode: Number(s.mode) });
  const err = (code: string, p: string) => Object.assign(new Error(`${code}: '${p}'`), { code });
  const partsOf = (p: string) => p.slice(P.parse(p).root.length).split(/[\\/]/).filter(Boolean);
  const rootOf = (p: string) => P.parse(p).root.replace(/[\\/]+$/, "");
  function realpath(p: string): string {
    const full = P.resolve(p);
    const queue = partsOf(full);
    let out = rootOf(full);
    let links = 0;
    while (queue.length) {
      const seg = queue.shift()!;
      if (seg === ".") continue;
      if (seg === "..") {
        if (out.includes(P.sep)) out = out.slice(0, out.lastIndexOf(P.sep));
        continue;
      }
      const next = `${out}${P.sep}${seg}`;
      const st = fs.lstatSync(next);
      if (st.isSymbolicLink()) {
        if (++links > MAX_SYMLINKS) throw err("ELOOP", p);
        const target = fs.readlinkSync(next);
        if (P.isAbsolute(target)) out = rootOf(target);
        queue.unshift(...partsOf(target));
        continue;
      }
      if (queue.length && !st.isDirectory()) throw err("ENOTDIR", p);
      out = next;
    }
    return out.includes(P.sep) ? out : out + P.sep;
  }
  function run(op: FsOp, p: string): unknown {
    if (op === "lstat") return info(fs.lstatSync(p));
    if (op === "stat" || op === "identity") {
      const s = fs.statSync(p, { bigint: op === "identity" }); // bigint: an inode above 2^53 stays exact
      return op === "stat" ? info(s as ReturnType<typeof fs.lstatSync> & object) : `${s.dev}:${s.ino}`;
    }
    if (op === "readlink") return fs.readlinkSync(p);
    if (op === "realpath") return realpath(p);
    if (op === "exists") return fs.statSync(p, { throwIfNoEntry: false }) !== undefined;
    if (op === "read") {
      // Plain files only (lstat: a FIFO or a link is refused before anything opens it), and never a huge one.
      const s = fs.lstatSync(p);
      if (!s.isFile() || s.size > READ_MAX) throw err(s.isFile() ? "EFBIG" : "EINVAL", p);
      return fs.readFileSync(p, "utf8");
    }
    return fs.readdirSync(p, { withFileTypes: true }).map((d) => ({ name: d.name, kind: kindOf(d) }));
  }
  process.on("message", (m: HelperRequest) => {
    let reply: HelperReply;
    try {
      reply = { id: m.id, ok: true, value: run(m.op, m.path) };
    } catch (e) {
      reply = { id: m.id, ok: false, code: String((e as NodeJS.ErrnoException).code ?? "EUNKNOWN") };
    }
    process.send!(reply);
  });
}
