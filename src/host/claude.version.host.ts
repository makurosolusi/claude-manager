import { CliError } from "../cli.error.ts";
import { DEFAULT_CLAUDE_BIN, findClaudeBin, resolveClaudeBin } from "../claude/claude.bin.ts";
import { readNewest, writeNewest } from "../claude/claude.newest.ts";
import { installMethod, realOf, scanClaudeInstalls, type InstallMethod } from "../claude/claude.installs.ts";
import { CLAUDE_TESTED_FLOOR, versionBelow, versionRule, type VersionRule } from "../claude/claude.versions.ts";
import { binaryPath, CLAUDE_VERSION_REFRESH_MS, updateClaude, versionOf, type ClaudeRun, type ClaudeUpdateResult } from "./claude.update.ts";
import { childOld } from "./health.claude.ts";
import type { ClaudeInstallFact, HostFacts } from "./health.context.ts";
import type { ManagerRecord } from "./host.types.ts";

// The host's view of its `claude`: the one binary every chat, terminal and worker spawns (claude.bin.ts), its version, when
// it was checked, and every other install with its version. Read at start, every CLAUDE_VERSION_REFRESH_MS, right after
// `claude.update` and on demand (`claude.recheck`), so the banner follows the real version without a reload.

/** What `claude.status` and `claude.recheck` answer (Settings › Claude and the banner's "Last checked"). */
export interface ClaudeStatus {
  path: string | null;
  version: string | null;
  method: InstallMethod | null;
  /** The last check (ISO), whether or not it read a version. */
  checkedAt: string | null;
  /** Why the last check read no version; the version then is older than the check and no outdated banner shows. */
  error: string | null;
  /** The tested-versions row the version falls under; null = fine. */
  rule: VersionRule | null;
  floor: string;
  installs: ClaudeInstallFact[];
}

/** How long `claude.status` waits for the host's first check before answering without it. */
const FIRST_CHECK_WAIT_MS = 5000;

export interface ClaudeVersionDeps {
  facts: HostFacts;
  claudeBin: string[];
  /** test-only: replaces the version read. */
  read?: () => Promise<string | null>;
  /** test-only: replaces the spawn behind the updater and the version reads. */
  run?: ClaudeRun;
  /** test-only: the other installs to scan (default: PATH and the install folders, only for the default `claude`). */
  installs?: () => string[];
  refreshMs?: number;
  /** test-only: replaces FIRST_CHECK_WAIT_MS. */
  firstCheckWaitMs?: number;
  /** Called after every check (the host pushes fresh health); `before` is the version known until now. */
  onChange: (before: string | null) => void;
  log: (line: string) => void;
  now?: () => Date;
}

/**
 * Chats to move to the installed version: running chat children older than it, each once per installed version (a
 * child that still reports the old one after its restart is not restarted again). `done` remembers id → version.
 */
export function childrenToRestart(list: ManagerRecord[], installed: string | null, done: Map<string, string>): string[] {
  if (installed === null) return [];
  const ids = list.filter((m) => childOld(m, installed) && done.get(m.id) !== installed).map((m) => m.id);
  for (const id of ids) done.set(id, installed);
  return ids;
}

/** The chat note after a restart onto a new Claude Code version. */
export const versionRestartNote = (now: string, was: string | undefined): string => `Restarted to use Claude Code ${now}${was ? ` (was ${was})` : ""}`;

/** After each check: fresh health for every chat, and chats still on an older child restart on the new one once idle. */
export function afterClaudeCheck(o: { list: () => ManagerRecord[]; push: (m: ManagerRecord) => void; restart: (id: string, note: string) => Promise<string>; version: () => string | null; log: (line: string) => void }): () => void {
  const done = new Map<string, string>();
  return () => {
    const list = o.list();
    list.forEach(o.push);
    const v = o.version();
    for (const id of childrenToRestart(list, v, done)) {
      const was = list.find((m) => m.id === id)?.claudeVersion;
      o.restart(id, versionRestartNote(v!, was)).then((r) => o.log(`manager ${id}: moving to Claude Code ${v}: ${r}`), (err: unknown) => o.log(`manager ${id}: restart onto Claude Code ${v} failed: ${(err as Error).message}`));
    }
  };
}

export class HostClaudeVersion {
  private updating: Promise<ClaudeUpdateResult> | null = null;
  private abort: AbortController | null = null;
  private closed = false;
  /** Bumped by each check and each update result: a check that started earlier never overwrites a later one. */
  private gen = 0;
  private timer: ReturnType<typeof setInterval> | undefined;
  private first: Promise<void> | undefined;

  constructor(private readonly d: ClaudeVersionDeps) {}

  start(): void {
    this.first = this.refresh();
    this.timer = setInterval(() => void this.refresh(), this.d.refreshMs ?? CLAUDE_VERSION_REFRESH_MS);
  }

  private get isDefault(): boolean {
    return this.d.claudeBin.length === 1 && this.d.claudeBin[0] === DEFAULT_CLAUDE_BIN;
  }

  /**
   * One check: the path is resolved afresh, the version read (with a retry). A failed read keeps the old version but
   * records the error, so no outdated banner is shown from a value older than this check; a missing claude clears it.
   */
  async refresh(): Promise<void> {
    const gen = ++this.gen;
    if (this.isDefault) resolveClaudeBin(true);
    const f = this.d.facts;
    const before = f.claudeVersion;
    const path = this.d.claudeBin.length === 1 ? binaryPath(this.d.claudeBin[0]!) : this.d.claudeBin.join(" ");
    let version = before;
    let error: string | null = null;
    try {
      version = await (this.d.read ?? (() => versionOf(this.d.claudeBin, this.d.run)))();
      if (version === null && before !== null) this.d.log(`claude version: Claude Code is not found (${this.d.claudeBin.join(" ")}; checked config claudePath, CLAUDE_MANAGER_CLAUDE_BIN, PATH and the install folders)`);
    } catch (err) {
      error = (err as Error).message;
      this.d.log(`claude version unknown, keeping ${before ?? "none"} but no outdated warning from it: ${error}`);
    }
    const installs = await this.scan(path, version);
    if (this.closed || gen !== this.gen) return; // a later check (timer, Re-check, update) holds the newer answer
    if (this.isDefault && this.pickNewest(installs)) return this.refresh();
    Object.assign(f, { claudeVersion: version, claudePath: path, claudeCheckedAt: (this.d.now?.() ?? new Date()).toISOString(), claudeReadError: error, claudeInstalls: installs, claudeNewest: readNewest() });
    this.d.onChange(before);
  }

  /**
   * Picks the newest install that answered `--version` when it is newer than PATH's (or PATH's does not answer), unless
   * the owner chose a location himself or undid this. True when the choice changed.
   */
  private pickNewest(installs: ClaudeInstallFact[]): boolean {
    const choice = readNewest();
    const source = resolveClaudeBin().source;
    if ((choice && "off" in choice) || source === "config" || source === "env") return false;
    const usual = findClaudeBin();
    const usualVersion = installs.find((i) => realOf(i.path) === realOf(usual.path))?.version ?? null;
    const best = installs.filter((i) => i.version).sort((a, b) => (versionBelow(a.version!, b.version!) ? 1 : -1))[0];
    const better = usual.found && !!best && (usualVersion === null || versionBelow(usualVersion, best.version!));
    const want = better ? { path: best.path, from: usual.path, fromVersion: usualVersion } : null;
    if ((choice?.path ?? null) === (want?.path ?? null)) return false;
    writeNewest(want && { ...want, at: (this.d.now?.() ?? new Date()).toISOString() });
    this.d.log(want ? `claude version: running ${want.path} (${best!.version}), newer than ${want.from} on PATH (${want.fromVersion ?? "no version"})` : `claude version: back to the one on PATH (${usual.path})`);
    return true;
  }

  /** The `claude.newest.undo` verb: PATH's Claude Code runs again, and stays. */
  async undoNewest(): Promise<ClaudeStatus> {
    writeNewest({ off: true });
    return this.recheck();
  }

  /** Records a version read outside a check (the update's own) as the newest answer, and pushes fresh health. */
  private apply(p: Pick<HostFacts, "claudeVersion" | "claudeReadError">): void {
    this.gen++;
    const before = this.d.facts.claudeVersion;
    Object.assign(this.d.facts, { ...p, claudeCheckedAt: (this.d.now?.() ?? new Date()).toISOString() });
    this.d.onChange(before);
  }

  /** Every other install with its version; the host's own binary is first and marked `wins`. */
  private async scan(path: string | null, version: string | null): Promise<ClaudeInstallFact[]> {
    const own: ClaudeInstallFact[] = path ? [{ path, method: this.d.claudeBin.length === 1 ? installMethod(path) : "unknown", version, wins: true }] : [];
    const list = this.d.installs ? this.d.installs() : this.isDefault ? scanClaudeInstalls().map((i) => i.path) : [];
    const ownReal = path ? realOf(path) : null;
    const others = list.filter((p) => realOf(p) !== ownReal);
    const read = (p: string) => versionOf([p], this.d.run).catch((err: unknown) => (this.d.log(`claude version of ${p}: ${(err as Error).message}`), null));
    return [...own, ...(await Promise.all(others.map(async (p) => ({ path: p, method: installMethod(p), version: await read(p), wins: false }))))];
  }

  /** The `claude.status` verb. */
  status(): ClaudeStatus {
    const f = this.d.facts;
    return {
      path: f.claudePath ?? null, version: f.claudeVersion, method: f.claudeInstalls?.find((i) => i.wins)?.method ?? null, checkedAt: f.claudeCheckedAt ?? null,
      error: f.claudeReadError ?? null, rule: f.claudeReadError ? null : versionRule(f.claudeVersion), floor: CLAUDE_TESTED_FLOOR, installs: f.claudeInstalls ?? [],
    };
  }

  /** `status()`, after the first check when it still runs, so a call right after start does not answer "nothing found". */
  private async statusAfterFirstCheck(): Promise<ClaudeStatus> {
    if (!this.d.facts.claudeCheckedAt && this.first) {
      let timer: ReturnType<typeof setTimeout> | undefined;
      const limit = new Promise<void>((done) => (timer = setTimeout(done, this.d.firstCheckWaitMs ?? FIRST_CHECK_WAIT_MS)));
      await Promise.race([this.first, limit]).finally(() => clearTimeout(timer));
    }
    return this.status();
  }

  /** The `claude.recheck` verb (Re-check button): a fresh check now, answered with the new status. */
  async recheck(): Promise<ClaudeStatus> {
    if (this.closed) throw new CliError("the host is shutting down", 1, "conflict");
    await this.refresh();
    return this.status();
  }

  /** The `claude.update` verb: one at a time (409 while one runs), then the version is read again. */
  update(): Promise<ClaudeUpdateResult> {
    if (this.updating) throw new CliError("claude update is already running", 1, "conflict");
    if (this.closed) throw new CliError("the host is shutting down", 1, "conflict");
    this.abort = new AbortController();
    const others = this.d.installs?.();
    this.updating = updateClaude({ claudeBin: this.d.claudeBin, before: this.d.facts.claudeVersion, signal: this.abort.signal, log: this.d.log, ...(this.d.run ? { run: this.d.run } : {}), ...(others ? { others } : this.isDefault ? {} : { others: [] }) })
      .then((r) => {
        if (this.closed) return r;
        // The update's own read shows at once; the full check (path, other installs) follows in the background, so the
        // call stays within its budget (host.client.ts CLAUDE_UPDATE_CALL_MS).
        if (r.after !== null) this.apply({ claudeVersion: r.after, claudeReadError: null });
        void this.refresh();
        return r;
      })
      .finally(() => {
        this.updating = null;
        this.abort = null;
      });
    return this.updating;
  }

  /** Host verbs: `claude.update`, `claude.recheck`, `claude.status`, `claude.newest.undo`. */
  handlers() {
    return { "claude.newest.undo": () => this.undoNewest(), "claude.update": () => this.update(), "claude.recheck": () => this.recheck(), "claude.status": () => this.statusAfterFirstCheck() };
  }

  /** Host shutdown: stops the timer, kills an update in flight and ignores any read that lands later. */
  dispose(): void {
    this.closed = true;
    clearInterval(this.timer);
    this.abort?.abort();
  }
}
