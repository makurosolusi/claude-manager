import { join } from "node:path";
import { within } from "../host/chat.lines.ts";
import type { HandlerContext } from "../host/host.socket.ts";
import { endLeftBehind, removeMark } from "./confine.survivors.ts";
import { appendEvent } from "./store.history.ts";
import { checkCases, checkFiles, checkManifest } from "./store.schema.ts";
import { writeVersion } from "./store.write.ts";
import { listVersions } from "./store.paths.ts";
import { recordHistory } from "./toolbox.history.state.ts";
import { actorOf, checkHistory, checkStart, claim, Refused, toolProject, type Start } from "./toolbox.host.checks.ts";
import { execRun, execTest, Stopped, type Exec } from "./toolbox.host.exec.ts";
import { decide, requireOwner } from "./toolbox.host.owner.ts";
import { checkNotSentBack, review } from "./toolbox.host.review.ts";
import type { ToolProposeArgs, ToolRefusal, ToolsVerbs } from "./toolbox.host.types.ts";
import { need } from "./toolbox.need.ts";
import { refreshOffers, withOffers } from "./toolbox.offers.ts";
import type { Permit } from "./toolbox.permit.ts";
import { runTool } from "./toolbox.run.ts";
import { appendRun, codeOf, dropMark, makeRunDir, maskArgs, openRuns, removeRunCode, runsDir, savedMarks, saveMark, sweepRuns, type RunLine } from "./toolbox.runs.ts";
import { shareAll, tryShare } from "./toolbox.share.ts";
import { sweepDaily, sweepUnused } from "./toolbox.sweep.ts";
import { checkNoTwin } from "./toolbox.twin.ts";
import type { ToolWords } from "../tools/tools.types.ts";

// The host's side of `claude-manager tools run|test|propose|review|need`: it starts a tool for nobody without a permit.
// `tools.owner` is not a command; it needs the dashboard key.

const MAX_RUNS = 4;
const MAX_RUNS_PER_SESSION = 2;
const TEST_MS = 600_000;
export const TOOLBOX_STOP_TIMEOUT_MS = 3_000;

export interface ToolboxHostDeps {
  log: (line: string) => void;
  /** This boot's; without it `tools.owner` refuses everybody. */
  dashboardKey?: string;
  run?: typeof runTool;
  testMs?: number;
  sweepMs?: { first: number; every: number };
}

type Handler<V extends keyof ToolsVerbs> = (args: ToolsVerbs[V]["args"], ctx: Pick<HandlerContext, "onClose">) => Promise<ToolsVerbs[V]["result"]>;

/** `hidden`: only that there are some, as a tool may choose how many it leaves. */
const countOf = (pids: number[], hidden = false): Pick<ToolRefusal, "survivors"> => (pids.length ? { survivors: hidden || pids.length } : {});
const notEnded = (runId: string, pids: number[]) => `toolbox: run ${runId}: processes that could not be ended: ${pids.join(", ")}`;

async function orRefused<T>(fn: () => Promise<T> | T): Promise<T | ToolRefusal> {
  try {
    return await fn();
  } catch (err) {
    if (err instanceof Stopped) return { refused: err.message, ran: true, ...(err.mayChange ? { mayChange: true } : {}), ...err.left };
    if (err instanceof Refused) return { refused: err.message };
    throw err;
  }
}

export function toolboxHost({ log, dashboardKey, run = runTool, testMs = TEST_MS, sweepMs }: ToolboxHostDeps) {
  const active = new Map<string, { id: string; session: string; abort: AbortController; done: PromiseWithResolvers<void> }>();
  let stopping = false;

  const sweep = () => {
    try {
      sweepRuns(new Set(active.keys()), log);
    } catch (err) {
      log(`toolbox: run folders not cleaned: ${(err as Error).message}`);
    }
  };

  /** Ends what the last host left running when it crashed, one run after the other, and closes the lines of its runs. */
  const recover = async () => {
    try {
      // Both are read before the first await, so no run of this host is among them.
      const marks = savedMarks(log);
      let open = new Map<string, RunLine>();
      try {
        open = openRuns();
      } catch (err) {
        log(`toolbox: open runs not closed: ${(err as Error).message}`); // what still runs is ended all the same
      }
      for (const runId of new Set([...marks.keys(), ...open.keys()])) {
        if (stopping) return; // the rest is left as it is for the next host
        try {
          await closeRun(runId, marks.get(runId), open.get(runId));
        } catch (err) {
          log(`toolbox: run ${runId}: not cleaned up after the last host, tried again at the next start: ${(err as Error).message}`);
        }
      }
    } catch (err) {
      log(`toolbox: the runs of the last host not cleaned up: ${(err as Error).message}`);
    } finally {
      sweep();
    }
  };

  async function closeRun(runId: string, mark: string | undefined, start: RunLine | undefined): Promise<void> {
    const left = mark === undefined ? [] : await endLeftBehind(mark);
    if (!left) log(`toolbox: run ${runId}: its mark is gone or damaged, so what it may have left running cannot be looked for`);
    else if (left.length) log(notEnded(runId, left));
    if (start) appendRun({ runId, id: start.id, version: start.version, at: new Date().toISOString(), phase: "end", ok: false, interrupted: true, ...countOf(left ?? []) });
    if (mark === undefined) return;
    if (left) await removeMark(mark);
    dropMark(join(runsDir(), runId));
  }

  // Not awaited: a boot never waits for it.
  const recovered = recover();
  const busy = (id: string) => [...active.values()].some((r) => r.id === id);
  const stopSweep = sweepDaily(() => {
    if (sweepUnused({ log, busy })) refreshOffers(log);
  }, sweepMs);
  shareAll(log);
  refreshOffers(log);

  /** Takes a slot, makes the run folder, records start and end, and cleans up whatever happens. */
  async function slot<T extends object>(
    permit: Permit, start: Start, onClose: HandlerContext["onClose"],
    body: (exec: Exec, runId: string, runDir: string) => Promise<{ reply: T; end: Partial<RunLine> }>,
  ): Promise<T> {
    // No await between the count and the claim of a slot.
    if (stopping) throw new Refused("the claude-manager host is stopping.");
    if (active.size >= MAX_RUNS) throw new Refused(`${MAX_RUNS} tools are already running; try again when one ends.`);
    if ([...active.values()].filter((r) => r.session === permit.session).length >= MAX_RUNS_PER_SESSION) {
      throw new Refused(`this chat already runs ${MAX_RUNS_PER_SESSION} tools; try again when one ends.`);
    }
    const runId = crypto.randomUUID();
    const abort = new AbortController();
    const done = Promise.withResolvers<void>();
    active.set(runId, { id: start.id, session: permit.session, abort, done });
    let runDir: string | undefined;
    const line = { runId, id: start.id, version: start.version };
    try {
      // Fires at once when the caller left while its role was being read.
      onClose(() => abort.abort());
      if (abort.signal.aborted) throw new Refused("the command was closed before the tool started.");
      const dir = (runDir = makeRunDir(runId));
      appendRun({
        ...line, at: new Date().toISOString(), phase: "start", verb: permit.verb as "run" | "test", session: permit.session,
        managerId: permit.managerId, agentType: permit.agentType, agentId: permit.agentId, project: start.project, args: maskArgs(start.args),
      });
      const seen: Exec["seen"] = { ran: false, survivors: [] };
      const left = () => countOf(seen.survivors, start.hidden);
      const end = (more: Partial<RunLine>) => {
        if (seen.survivors.length) log(notEnded(runId, seen.survivors));
        appendRun({ ...line, ...more, ...left(), at: new Date().toISOString(), phase: "end" });
      };
      let out: Awaited<ReturnType<typeof body>>;
      try {
        out = await body({ run, signal: abort.signal, testMs, seen, onMark: (mark) => saveMark(dir, mark) }, runId, dir);
      } catch (err) {
        end({ ok: false, refused: maskArgs([(err as Error).message]), ...(seen.ran ? { ran: true } : {}) });
        // A test only ever gets a scratch project.
        if (err instanceof Refused && seen.ran) throw new Stopped(err.message, permit.verb === "run" && start.reach.project === "change", left());
        throw err;
      }
      end(out.end); // outside the try: when this fails, no second end is written
      return { ...out.reply, ...left() };
    } finally {
      try {
        if (runDir) {
          dropMark(runDir);
          removeRunCode(runDir);
        }
      } catch (err) {
        log(`toolbox: run ${runId}: could not clean its folder: ${codeOf(err)}`);
      }
      active.delete(runId);
      done.resolve();
      sweep();
    }
  }

  const runVerb: Handler<"tools.run"> = (args, ctx) => orRefused(async () => {
    const { permit, words } = claim("run", args.argv, args.cwd);
    const start = await checkStart(permit, words);
    return slot(permit, start, ctx.onClose, async (exec, runId, runDir) => {
      const reply = await execRun(exec, runId, runDir, start);
      return { reply, end: { ok: reply.exitCode === 0 && !reply.timedOut, exitCode: reply.exitCode, ms: reply.ms, timedOut: reply.timedOut } };
    });
  });

  const testVerb: Handler<"tools.test"> = (args, ctx) => orRefused(async () => {
    const { permit, words } = claim("test", args.argv, args.cwd);
    const start = await checkStart(permit, words);
    return slot(permit, start, ctx.onClose, async (exec, runId, runDir) => {
      const cases = await execTest(exec, runDir, start);
      const ok = cases.every((c) => c.ok);
      const { id, version, reach, project, loaded } = start;
      recordHistory(id, (announce) => appendEvent({ id, version, event: "tested", by: actorOf(permit), project, why: "ran its test cases", sha256: loaded.sha256, reach, ok }, announce));
      return { reply: { runId, id, version, ok, cases, ...(start.hidden ? { hidden: true as const } : {}) }, end: { ok } };
    });
  });

  function propose(args: ToolProposeArgs) {
    const { permit, words } = claim("propose", args.argv, args.cwd);
    if (!permit.agentId || permit.agentType !== "toolsmith") throw new Refused("only a toolsmith worker may propose a tool.");
    if (stopping) throw new Refused("the claude-manager host is stopping.");
    const { manifest, files, cases } = args;
    const why = words[3];
    if (words.length !== 4 || words[2] !== "--why" || !why) throw new Refused("the command is not in the form `tools propose <absolute folder> --why \"<text>\"`.");
    try {
      checkManifest(manifest as never);
      checkCases(cases);
      if (!files || typeof files !== "object" || !Object.values(files).every((v) => typeof v === "string")) throw new Error("the files could not be read");
      checkFiles(files);
      const id = manifest.id;
      const project = toolProject(permit.cwd);
      if (listVersions(id).length) checkNotSentBack(checkHistory(id), project, manifest as never, files, cases);
      checkNoTwin(id, (manifest.purpose as ToolWords).en, files, project, log);
      const made = recordHistory(id, (announce) => writeVersion({ manifest: manifest as never, files, cases, by: actorOf(permit), project, why }, announce));
      return { id, version: made.version, sha256: made.sha256 };
    } catch (err) {
      if (err instanceof Refused) throw err;
      throw new Refused(`the tool was not stored: ${maskArgs([(err as Error).message])}.`);
    }
  }

  const proposeVerb: Handler<"tools.propose"> = (args) => orRefused(() => propose(args));

  const reviewVerb: Handler<"tools.review"> = (args) => orRefused(() => {
    if (stopping) throw new Refused("the claude-manager host is stopping.");
    const verdict = review(args.argv, args.cwd);
    if (verdict.ok) tryShare(verdict.id, log);
    return verdict;
  });

  const needVerb: Handler<"tools.need"> = (args) => orRefused(() => {
    if (stopping) throw new Refused("the claude-manager host is stopping.");
    return need(args.argv, args.cwd, log);
  });

  const ownerVerb: Handler<"tools.owner"> = (args) => orRefused(() => {
    requireOwner(dashboardKey, args);
    if (stopping) throw new Refused("the claude-manager host is stopping.");
    return decide(args);
  });

  return {
    handlers: {
      "tools.run": runVerb, "tools.need": needVerb, "tools.test": withOffers(log, testVerb), "tools.propose": withOffers(log, proposeVerb),
      "tools.review": withOffers(log, reviewVerb), "tools.owner": withOffers(log, ownerVerb),
    },
    /** Ends every run (their processes are killed) and refuses new ones. */
    dispose(): void {
      stopping = true;
      stopSweep();
      for (const r of active.values()) r.abort.abort();
    },
    /**
     * Resolves once the runs in flight and those of a crashed host have been cleaned up, at the latest after `ms`:
     * `dispose` has already killed them, and a stop or handoff, with every chat, must not wait for one that will not end.
     * Its mark stays saved, so the next host ends it.
     */
    async settled(ms = TOOLBOX_STOP_TIMEOUT_MS): Promise<void> {
      const done = Promise.all([recovered, ...[...active.values()].map((r) => r.done.promise)]);
      if ((await within(done, ms)) === "timeout") log(`toolbox: runs did not end within ${ms} ms; left for the next host`);
    },
  };
}
