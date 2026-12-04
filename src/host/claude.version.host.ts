import { CliError } from "../cli.error.ts";
import { CLAUDE_VERSION_REFRESH_MS, updateClaude, versionOf, type ClaudeRun, type ClaudeUpdateResult } from "./claude.update.ts";
import type { HostFacts } from "./health.context.ts";

// The host's view of its `claude` version: read at start, every CLAUDE_VERSION_REFRESH_MS and right after
// `claude.update`, so an update made while the host runs clears the claude-outdated warning without a restart.

export interface ClaudeVersionDeps {
  facts: HostFacts;
  claudeBin: string[];
  /** test-only: replaces the version read. */
  read?: () => Promise<string | null>;
  /** test-only: replaces the spawn behind `claude update` and the version reads. */
  run?: ClaudeRun;
  refreshMs?: number;
  /** Called when the known version changed (the host pushes fresh health). */
  onChange: () => void;
  log: (line: string) => void;
}

export class HostClaudeVersion {
  private updating: Promise<ClaudeUpdateResult> | null = null;
  private abort: AbortController | null = null;
  private closed = false;
  private timer: ReturnType<typeof setInterval> | undefined;

  constructor(private readonly d: ClaudeVersionDeps) {}

  start(): void {
    void this.refresh();
    this.timer = setInterval(() => void this.refresh(), this.d.refreshMs ?? CLAUDE_VERSION_REFRESH_MS);
  }

  /** A failed read keeps the last known version (and logs why); a missing claude is reported and clears it. */
  async refresh(): Promise<void> {
    try {
      const v = await (this.d.read ?? (() => versionOf(this.d.claudeBin, this.d.run)))();
      if (v === null && this.d.facts.claudeVersion !== null) this.d.log(`claude version: Claude Code is not found (${this.d.claudeBin.join(" ")}; checked config claudePath, CLAUDE_MANAGER_CLAUDE_BIN, PATH and the install folders)`);
      this.set(v);
    } catch (err) {
      this.d.log(`claude version unknown, keeping ${this.d.facts.claudeVersion ?? "none"}: ${(err as Error).message}`);
    }
  }

  private set(v: string | null): void {
    if (this.closed || v === this.d.facts.claudeVersion) return;
    this.d.facts.claudeVersion = v;
    this.d.onChange();
  }

  /** The `claude.update` verb: one at a time (409 while one runs), then the version is read again. */
  update(): Promise<ClaudeUpdateResult> {
    if (this.updating) throw new CliError("claude update is already running", 1, "conflict");
    if (this.closed) throw new CliError("the host is shutting down", 1, "conflict");
    this.abort = new AbortController();
    this.updating = updateClaude({ claudeBin: this.d.claudeBin, before: this.d.facts.claudeVersion, signal: this.abort.signal, ...(this.d.run ? { run: this.d.run } : {}) })
      .then(async (r) => (this.closed || (await this.refresh()), r))
      .finally(() => {
        this.updating = null;
        this.abort = null;
      });
    return this.updating;
  }

  /** Host shutdown: stops the timer, kills an update in flight and ignores any read that lands later. */
  dispose(): void {
    this.closed = true;
    clearInterval(this.timer);
    this.abort?.abort();
  }
}
