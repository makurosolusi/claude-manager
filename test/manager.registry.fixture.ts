import { mkdirSync, realpathSync } from "node:fs";
import { join } from "node:path";
import { MANAGERS_DEFAULTS, type ManagersSettings } from "../src/config/config.managers.ts";
import { Approvals, type Approval } from "../src/host/approvals.ts";
import type { UiEvent } from "../src/host/chat.events.ts";
import { ChatProcess, type ChatTimeouts } from "../src/host/chat.process.ts";
import type { HostEvent, HostState, ManagerRecord } from "../src/host/host.types.ts";
import { ManagerRegistry } from "../src/host/manager.registry.ts";
import type { PolicySnapshot } from "../src/policy/policy.types.ts";

export const FAKE = join(import.meta.dir, "fixtures", "fake-claude.ts");
export const T0 = Date.parse("2026-11-28T10:00:00Z"); // test-only
export const MIN = 60_000;
/** Registries to stop; each test file drains this from its own `afterEach`. */
export const regs: ManagerRegistry[] = [];

export interface Opts {
  fixture?: string; settings?: Partial<ManagersSettings>; snapshot?: PolicySnapshot | null; state?: HostState; find?: (id: string) => string | null;
  /** Replaces the child command (a stand-in process). */
  childCmd?: string[];
  /** Another stand-in `claude` script than FAKE; it gets the real arguments. */
  bin?: string;
  restoreDelayMs?: number;
  save?: (s: HostState) => void;
  timeouts?: Partial<ChatTimeouts>;
  keepPromptText?: () => boolean;
  firstTurn?: (rec: ManagerRecord, text: string) => string;
  /** The host's spending pause, as the wiring passes it. */
  paused?: (id: string) => boolean;
  /** The approval timeout; 0 (never) unless a test is about it. */
  timeoutMin?: number;
}

export function setup(o: Opts = {}) {
  const env: Record<string, string> = { PATH: process.env.PATH ?? "", FAKE_CLAUDE_FIXTURE: o.fixture ?? "multi-turn" };
  const events: HostEvent[] = [];
  const order: string[] = [];
  const cmds: string[][] = [];
  const children: ChatProcess[] = [];
  const clock = { t: T0 };
  const approvals = new Approvals({ timeoutMin: o.timeoutMin ?? 0, audit: () => null });
  const reg = new ManagerRegistry({
    claudeBin: ["bun", o.bin ?? FAKE], approvals, env, onEvent: (e) => events.push(e), now: () => new Date(clock.t),
    settings: { ...MANAGERS_DEFAULTS, ...o.settings }, loadSnapshot: () => o.snapshot ?? null, save: o.save ?? (() => undefined),
    ...(o.paused ? { budget: { remainingUsd: () => null, paused: o.paused } } : {}),
    state: o.state, log: () => undefined, findTranscript: o.find ?? (() => null), ...(o.keepPromptText ? { keepPromptText: o.keepPromptText } : {}), ...(o.firstTurn ? { firstTurn: o.firstTurn } : {}),
    restore: async (id) => {
      order.push(`restore ${id}`);
      if (o.restoreDelayMs) await Bun.sleep(o.restoreDelayMs);
    },
    timeouts: { sigintAfterMs: 2000, sigtermAfterMs: 1000, sigkillAfterMs: 1000, interruptAckMs: 500, ...o.timeouts },
    spawn: (cmd, opts) => {
      order.push("spawn");
      cmds.push(cmd);
      const child = ChatProcess.spawn(o.childCmd ?? cmd, opts);
      children.push(child);
      return child;
    },
  });
  regs.push(reg);
  const until = async <T>(get: () => T | undefined, what: string, ms = 5000): Promise<T> => {
    for (const deadline = Date.now() + ms; ; await Bun.sleep(10)) {
      const v = get();
      if (v !== undefined) return v;
      if (Date.now() > deadline) throw new Error(`no ${what} within ${ms} ms`);
    }
  };
  const evs = () => events.flatMap((e) => (e.type === "ev" ? [e.ev as UiEvent] : []));
  const turnEnd = (uuid?: string) =>
    until(() => evs().find((e) => e.type === "turn_end" && (!uuid || e.userMessageUuid === uuid)), `turn_end ${uuid ?? ""}`);
  const approval = () => until(() => events.find((e) => e.type === "approval")?.approval as Approval | undefined, "approval");
  /** True once every child spawned so far has exited. */
  const allExited = () => within(Promise.all(children.map((c) => c.exited)), 5000);
  return { reg, env, events, order, cmds, children, clock, approvals, until, evs, turnEnd, approval, allExited };
}

const within = async (p: Promise<unknown>, ms: number) => (await Promise.race([p.then(() => true), Bun.sleep(ms).then(() => false)]));

/** A fresh project dir under `homeDir` (realpath, so sleep-mode matching sees the same path). */
export function projectIn(homeDir: string, name = "proj"): string {
  const dir = join(homeDir, name);
  mkdirSync(dir, { recursive: true });
  return realpathSync(dir);
}

export const one = (reg: ManagerRegistry, id: string) => reg.list().find((m) => m.id === id)!;
