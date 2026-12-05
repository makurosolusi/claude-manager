import { existsSync, mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { hidden } from "../machine/process.group.ts";
import type { ChangedFile } from "./shadow.types.ts";

/** The empty file for git config paths: Git for Windows maps `/dev/null` to NUL and refuses os.devNull (`\\.\nul`). */
export const GIT_NULL = "/dev/null";

// Shadow git for the Undo history: a private repo (`--git-dir` outside the project, `--work-tree` the project) that only
// ever records snapshots as trees. The user's own `.git` is never read for writing and never given to git as the git dir.

export interface RunResult { code: number; out: Uint8Array; err: string }
export interface RunOptions { env?: Record<string, string>; stdin?: string; cwd?: string }
/** Runs one command; injectable so tests can see exactly which binaries are started. */
export type Runner = (cmd: string[], o?: RunOptions) => Promise<RunResult>;

export const bunRunner: Runner = async (cmd, o = {}) => {
  const p = Bun.spawn(cmd, { env: o.env, cwd: o.cwd, stdin: o.stdin === undefined ? "ignore" : Buffer.from(o.stdin), stdout: "pipe", stderr: "pipe", ...hidden() });
  const [out, err, code] = await Promise.all([new Response(p.stdout).bytes(), new Response(p.stderr).text(), p.exited]);
  return { code, out, err };
};

export const GIT_MISSING_GUIDANCE = "Undo needs Apple's Command Line Tools. In Terminal run: xcode-select --install";
/** The same on Windows, where git comes with Git for Windows. */
export const GIT_MISSING_GUIDANCE_WIN = "Undo needs git. Install Git for Windows (https://git-scm.com/downloads/win), then restart claude-manager.";
/** What to tell the owner when git is missing on `platform`. */
export const gitMissingGuidance = (platform: string = process.platform) => (platform === "win32" ? GIT_MISSING_GUIDANCE_WIN : GIT_MISSING_GUIDANCE);
/** Texts above this are not read into a diff. */
export const DIFF_TEXT_MAX = 2 * 1024 * 1024;
const NUL_SCAN = 8 * 1024;

export interface GitProbe { which?: (name: string) => string | null; platform?: string; run?: Runner }

/**
 * The git binary to use, or null when there is none. On macOS `/usr/bin/git` is a shim that opens Apple's installer when the
 * Command Line Tools are missing, so it is never started unless `xcode-select -p` succeeds first.
 */
export async function findGit(p: GitProbe = {}): Promise<string | null> {
  const bin = (p.which ?? Bun.which)("git");
  if (!bin) return null;
  if ((p.platform ?? process.platform) !== "darwin" || bin !== "/usr/bin/git") return bin;
  const r = await (p.run ?? bunRunner)(["xcode-select", "-p"]);
  return r.code === 0 ? bin : null;
}

const text = (b: Uint8Array) => new TextDecoder().decode(b);
const split0 = (b: Uint8Array) => text(b).split("\0").filter(Boolean);

export type BlobText = { kind: "none" } | { kind: "big" } | { kind: "binary" } | { kind: "text"; text: string };

export class Shadow {
  private chain: Promise<unknown> = Promise.resolve();
  private ready = false;
  /** `dir` holds `shadow.git` and `index`; `root` is the project's real path. */
  constructor(readonly root: string, private readonly dir: string, private readonly git: string, private readonly run: Runner) {}

  private get gitDir() { return join(this.dir, "shadow.git"); }

  /** Runs git against the shadow repo with the user's git config out of the way; a non-zero exit throws with the command and stderr. */
  private async g(args: string[], stdin?: string): Promise<RunResult> {
    const env: Record<string, string> = {};
    for (const [k, v] of Object.entries(process.env)) if (v !== undefined && !k.startsWith("GIT_")) env[k] = v; // no inherited repo or index from a hook
    Object.assign(env, { GIT_CONFIG_GLOBAL: GIT_NULL, GIT_CONFIG_NOSYSTEM: "1", XDG_CONFIG_HOME: join(this.dir, "xdg"), GIT_INDEX_FILE: join(this.dir, "index"), GIT_LITERAL_PATHSPECS: "1", GIT_OPTIONAL_LOCKS: "0" });
    const r = await this.run([this.git, `--git-dir=${this.gitDir}`, `--work-tree=${this.root}`, ...args], { env, cwd: this.root, ...(stdin === undefined ? {} : { stdin }) });
    if (r.code !== 0) throw new Error(`git ${args[0]} in ${this.root} exited ${r.code}: ${r.err.trim().slice(0, 300)}`);
    return r;
  }

  /** Serialises everything that touches the shadow index, so two snapshots of one project never overlap. */
  serial<T>(f: () => Promise<T>): Promise<T> {
    const next = this.chain.then(f, f);
    this.chain = next.catch(() => undefined); // the caller sees the failure; the chain only has to move on
    return next;
  }

  private async init(): Promise<void> {
    if (this.ready) return;
    if (!existsSync(join(this.gitDir, "HEAD"))) {
      mkdirSync(this.dir, { recursive: true });
      await this.g(["init", "--quiet"]);
      await this.g(["config", "gc.auto", "0"]);
      await this.g(["config", "core.bare", "false"]);
      await this.g(["config", "core.excludesFile", GIT_NULL]); // the user's global ignore file would drop files from every snapshot, and so from Undo
      mkdirSync(join(this.gitDir, "info"), { recursive: true });
      writeFileSync(join(this.gitDir, "info", "exclude"), "node_modules/\n.DS_Store\n");
    }
    this.ready = true;
  }

  /** `git add -A` then `write-tree`: the tree sha of the project as it is now. */
  snap(): Promise<string> {
    return this.serial(async () => {
      await this.init();
      await this.g(["add", "-A", "--ignore-errors"]);
      return text((await this.g(["write-tree"])).out).trim();
    });
  }

  /** Paths that differ between two trees. */
  async names(a: string, b: string): Promise<string[]> {
    return split0((await this.g(["diff-tree", "-r", "-z", "--name-only", a, b])).out);
  }

  /** Files that differ between two trees, with line counts (`diff-tree --numstat`, so nothing is diffed in JS). */
  async changes(a: string, b: string): Promise<ChangedFile[]> {
    const st = split0((await this.g(["diff-tree", "-r", "-z", "--name-status", a, b])).out);
    const ns = split0((await this.g(["diff-tree", "-r", "-z", "--numstat", a, b])).out);
    const stat = new Map(ns.map((l) => { const [add, rem, ...p] = l.split("\t"); return [p.join("\t"), { add, rem }] as const; }));
    const out: ChangedFile[] = [];
    for (let i = 0; i + 1 < st.length; i += 2) {
      const s = st[i]![0];
      const path = st[i + 1]!;
      const n = stat.get(path);
      const binary = n?.add === "-";
      out.push({ path, status: s === "A" ? "added" : s === "D" ? "deleted" : "modified", added: binary ? 0 : Number(n?.add ?? 0), removed: binary ? 0 : Number(n?.rem ?? 0), binary });
    }
    return out;
  }

  /** A file's content in `tree`, capped; `none` when the path is not in it. */
  async blob(tree: string, path: string, cap = DIFF_TEXT_MAX): Promise<BlobText> {
    const ls = text((await this.g(["ls-tree", "-z", tree, "--", path])).out);
    const sha = /^\d+ blob (\w+)\t/.exec(ls)?.[1];
    if (!sha) return { kind: "none" };
    if (Number(text((await this.g(["cat-file", "-s", sha])).out)) > cap) return { kind: "big" };
    const bytes = (await this.g(["cat-file", "blob", sha])).out;
    return bytes.subarray(0, NUL_SCAN).includes(0) ? { kind: "binary" } : { kind: "text", text: text(bytes) };
  }

  /** Writes `paths` (they exist in `tree`) back into the project from `tree`. */
  restore(tree: string, paths: string[]): Promise<void> {
    return this.serial(async () => {
      await this.init();
      await this.g(["checkout", tree, "--pathspec-from-file=-", "--pathspec-file-nul"], paths.map((p) => `${p}\0`).join(""));
    });
  }
}
