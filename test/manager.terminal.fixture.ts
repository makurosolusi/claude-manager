import { mkdirSync, realpathSync } from "node:fs";
import { join } from "node:path";
import { appendTermLine, type TermLine } from "../src/commands/hook.term.ts";
import { MANAGERS_DEFAULTS, type ManagersSettings } from "../src/config/config.managers.ts";
import { Approvals } from "../src/host/approvals.ts";
import type { UiEvent } from "../src/host/chat.events.ts";
import type { HostEvent, HostState } from "../src/host/host.types.ts";
import { ManagerRegistry } from "../src/host/manager.registry.ts";
import { PtyProcess } from "../src/host/pty.process.ts";
import type { PolicySnapshot } from "../src/policy/policy.types.ts";

// Terminal-mode managers over a real registry (test-only): the fake TUI on a PTY, ledger lines written as the hook writes them.

const FAKE_CLAUDE = join(import.meta.dir, "fixtures", "fake-claude.ts");
const FAKE_TUI = join(import.meta.dir, "fixtures", "fake-tui.ts");
export const T0 = Date.parse("2026-11-28T10:00:00Z"); // test-only
export const MIN = 60_000;

export interface TermOpts {
  settings?: Partial<ManagersSettings>;
  state?: HostState;
  find?: (id: string) => string | null;
  /** Keep the real (debounced, then flushed) state save instead of the in-memory one. */
  realSave?: boolean;
  /** The policy snapshot the host reads (default: none, the policy is off). */
  snapshot?: PolicySnapshot;
}

/** A registry with the fake TUI; `regs` collects it for the caller's `afterEach` stopAll. */
export function termSetup(regs: ManagerRegistry[], homeDir: string, o: TermOpts = {}) {
  const events: HostEvent[] = [];
  const ptyCmds: string[][] = [];
  const ptyEnvs: Record<string, string | undefined>[] = [];
  const ptys: PtyProcess[] = [];
  const clock = { t: T0 };
  let out = "";
  let writesBeforeOutput = 0;
  let saved: HostState | null = null;
  const approvals = new Approvals({ timeoutMin: 0, audit: () => null });
  const reg = new ManagerRegistry({
    claudeBin: ["bun", FAKE_CLAUDE], approvals, env: { PATH: process.env.PATH ?? "", FAKE_CLAUDE_FIXTURE: "multi-turn" },
    onEvent: (e) => events.push(e), now: () => new Date(clock.t), settings: { ...MANAGERS_DEFAULTS, ...o.settings }, loadSnapshot: () => o.snapshot ?? null,
    ...(o.realSave ? {} : { save: (st: HostState) => void (saved = structuredClone(st)) }),
    state: o.state, log: () => undefined, findTranscript: o.find ?? (() => null),
    ptySpawn: (cmd, opts) => {
      ptyCmds.push(cmd);
      ptyEnvs.push(opts.env ?? {});
      const p = PtyProcess.spawn(["bun", FAKE_TUI], opts);
      let seen = false;
      p.onData((d) => ((seen = true), (out += new TextDecoder().decode(d))));
      const write = p.write.bind(p);
      p.write = (b) => ((writesBeforeOutput += seen ? 0 : 1), write(b));
      ptys.push(p);
      return p;
    },
  });
  regs.push(reg);
  const until = async <T>(get: () => T | undefined | false, what: string, ms = 5000): Promise<T> => {
    for (const deadline = Date.now() + ms; ; await Bun.sleep(10)) {
      const v = get();
      if (v !== undefined && v !== false) return v;
      if (Date.now() > deadline) throw new Error(`no ${what} within ${ms} ms; output ${JSON.stringify(out.slice(-300))}`);
    }
  };
  /** Everything the fake TUI received, decoded from its `IN <hex>` echoes. */
  const typed = () => Buffer.from([...out.matchAll(/IN ([0-9a-f]+)/g)].map((m) => m[1]).join(""), "hex").toString();
  const dir = join(homeDir, "proj");
  mkdirSync(dir, { recursive: true });
  /** A chat manager switched to terminal, its TUI painted. */
  const terminal = async () => {
    const m = await reg.start({ cwd: realpathSync(dir) });
    await reg.setMode(m.id, "terminal", "dev1");
    await until(() => out.includes("SIZE"), "first frame");
    return m;
  };
  const ledger = (id: string, ...lines: Omit<TermLine, "ts">[]) => {
    for (const l of lines) appendTermLine(id, { ts: new Date(clock.t).toISOString(), ...l });
    reg.ledgerTick();
  };
  const rec = (id: string) => reg.list().find((m) => m.id === id)!;
  const pending = () => approvals.pending();
  const evs = () => events.flatMap((e) => (e.type === "ev" ? [e.ev as UiEvent] : []));
  return {
    reg, events, ptyCmds, ptyEnvs, ptys, clock, approvals, until, typed, terminal, ledger, rec, pending, evs, dir,
    saved: () => saved, writesBeforeOutput: () => writesBeforeOutput,
  };
}
