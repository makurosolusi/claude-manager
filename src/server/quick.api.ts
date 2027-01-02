import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { appendAlert } from "../alerts/alerts.queue.ts";
import { resolveClaudeBin } from "../claude/claude.bin.ts";
import { ONESHOT_ENV } from "../claude/claude.oneshot.ts";
import { spawnEnv } from "../claude/connections.spawn.ts";
import { BRAIN_RUN_ENV } from "../claude/run.env.ts";
import { loadConfigSync } from "../config/config.store.ts";
import { badAppName } from "../desktop/desktop.gate.ts";
import { hostCall } from "../host/host.client.ts";
import type { HostCall } from "../host/host.types.ts";
import { machineName } from "../host/manager.label.ts";
import { ownerOnly } from "../policy/policy.owner.ts";
import { availableMemory, memoryPressure } from "../storage/machine.memory.ts";
import { AT_ONCE_SYSTEM } from "../voice/at.once.words.ts";
import type { QuickCall } from "../voice/quick.types.ts";
import { QUICK_SYSTEM } from "../voice/quick.words.ts";
import { callerOfRequest } from "./access.guard.ts";
import type { ApiModule } from "./api.routes.ts";
import { atOnceSpeaks } from "./at.once.wire.ts";
import { desktop } from "./desktop.broker.ts";
import { fail, STATUS, trim } from "./policy.api.ts";
import { gatherFacts } from "./quick.facts.ts";
import { quickMode, type QuickModeStore } from "./quick.mode.ts";
import { createQuickPast, quickPastFile, type QuickPastStore } from "./quick.past.ts";
import { createQuickSession } from "./quick.session.ts";
import { createQuickSteps } from "./quick.steps.ts";
import { createQuickTurns, type QuickTurns as Turns } from "./quick.turns.ts";
import { hostFailure, localOnly, ownerPlace } from "./telegram.api.guard.ts";
import { checkRead, checkWrite } from "./write.guard.ts";

// POST /api/quick QuickCall -> QuickOut : early spoken words as a sentence, steps on this Mac, or "the manager does it".
// Owner only, from this computer or his own tunnel: it moves his Mac and speaks to him.
// GET /api/quick?manager=<id> -> { orders: QuickPast[], open, mode: QuickMode | null } : ended orders for his chat; the same owner only, it holds what he said.

export const QUICK_PATH = "/api/quick";
const TEXT_MAX = 2_000;
/** As the alert queue takes a manager's id. */
const ID = /^[A-Za-z0-9_-]{1,100}$/;
/** `voice.quick` answers when the sentence is made and sent. */
const SAY_TIMEOUT_MS = 10_000;
/** Claude Code then attaches no file that the words or the screen happen to name (claude.oneshot.ts does the same). */
const NO_ATTACHMENTS_ENV = "CLAUDE_CODE_DISABLE_ATTACHMENTS";
const DOES: readonly string[] = ["start", "hint", "go", "more", "drop", "leave", "stop", "told", "untold", "words", "on", "off", "ready"] satisfies QuickCall["do"][];
/** The child takes about 180 MB; with less than this available it is started for spoken words only. */
const ROOM_BYTES = 700 * 1024 ** 2;

/** The two jobs of the same child: a message that begins with [answer-at-once] is the second. */
export const CHILD_SYSTEM = `${QUICK_SYSTEM}\n\n${AT_ONCE_SYSTEM}`;

/** What the module needs; without the second job (`name`, `settled`) it has nothing to say there. */
export type QuickTurns = Pick<Turns, "handle" | "open" | "stop"> & Partial<Turns>;

/** Whether the machine has room for a child nobody has spoken to yet. What can't be read counts as room. */
export function hasRoom(bytes: () => number = availableMemory, pressure: () => string = memoryPressure): boolean {
  try {
    return !(bytes() < ROOM_BYTES) && pressure() !== "critical";
  } catch (err) {
    console.error(`quick: the memory could not be read: ${(err as Error).message}`);
    return true;
  }
}

function childEnv(): Record<string, string> {
  const set = Object.entries(spawnEnv(process.env)).filter((e): e is [string, string] => e[1] !== undefined);
  return { ...Object.fromEntries(set), [ONESHOT_ENV]: "1", [BRAIN_RUN_ENV]: "1", [NO_ATTACHMENTS_ENV]: "1" };
}

const log = (line: string) => console.error(line);
const realPast = (): QuickPastStore => createQuickPast({ file: quickPastFile(), log });

function realTurns(past: QuickPastStore): QuickTurns {
  const after = (ms: number, fn: () => void) => {
    const timer = setTimeout(fn, ms);
    return () => clearTimeout(timer);
  };
  let folder: string | null = null;
  const session = createQuickSession({
    claudeBin: () => resolveClaudeBin().path,
    model: () => loadConfigSync().tiers.work,
    system: CHILD_SYSTEM,
    cwd: () => (folder ??= mkdtempSync(join(tmpdir(), "cm-quick-"))), // no project CLAUDE.md, hooks or .mcp.json load from here
    env: childEnv,
    log,
  });
  return createQuickTurns({
    session,
    room: () => hasRoom(),
    speaks: atOnceSpeaks,
    past,
    mode: quickMode,
    steps: createQuickSteps({ broker: desktop, mac: () => machineName(), after }),
    facts: gatherFacts,
    async say(managerId, text, ownerAt) {
      const req = { verb: "voice.quick", args: { managerId, text, ownerAt } } as unknown as HostCall;
      return ((await hostCall(req, { timeoutMs: SAY_TIMEOUT_MS })) as { spoken?: unknown } | null)?.spoken === true;
    },
    alert: (managerId, text) => void appendAlert(managerId, { kind: "voice", text }),
    mac: () => machineName(),
    now: () => Date.now(),
    after,
    log,
  });
}

const isId = (v: unknown): v is string => typeof v === "string" && ID.test(v);

/** The call, or what is wrong with it. */
function callOf(body: unknown): QuickCall | string {
  if (typeof body !== "object" || body === null || Array.isArray(body)) return "body must be a JSON object";
  const b = body as Record<string, unknown>;
  if (typeof b.do !== "string" || !DOES.includes(b.do)) return `do: use one of ${DOES.join(", ")}`;
  if (!isId(b.managerId)) return "managerId: send the manager he talks to";
  if (!isId(b.page)) return "page: send the id of this open page";
  if (typeof b.turn !== "number" || !Number.isSafeInteger(b.turn) || b.turn < 0) return "turn: send the number of the hint";
  if (b.text !== undefined && typeof b.text !== "string") return "text: send his words as text";
  if (b.text !== undefined && b.text.length > TEXT_MAX) return `text: at most ${TEXT_MAX} characters`;
  const text = b.text?.trim();
  if ((b.do === "hint" || b.do === "words") && !text) return "text: send his words";
  // Only a hint about the room: a value nobody can use is left out, his words must still get an answer.
  const otherMs = typeof b.otherMs === "number" && Number.isFinite(b.otherMs) && b.otherMs >= 0 ? b.otherMs : undefined;
  // So is a name no program can have.
  const app = badAppName(b.app) === null ? (b.app as string).trim() : undefined;
  return {
    do: b.do as QuickCall["do"], managerId: b.managerId, page: b.page, turn: b.turn, ...(text ? { text } : {}), ...(otherMs === undefined ? {} : { otherMs }),
    ...(b.typed === true ? { typed: true } : {}), ...(app ? { app } : {}),
  };
}

/** The module; `turns` is made at the first call, so a dashboard nobody speaks to starts nothing. The store is apart: a read needs no turns. */
export function makeQuickModule(make: (past: QuickPastStore) => QuickTurns = realTurns, makePast = realPast, mode: Pick<QuickModeStore, "of"> = quickMode): ApiModule & Pick<Turns, "name" | "settled" | "stop"> {
  let turns: QuickTurns | null = null;
  let stopped = false;
  let past: QuickPastStore | null = null;
  const store = () => (past ??= makePast());
  const isQuick = (method: string, p: string) => method === "POST" && trim(p) === QUICK_PATH;
  return {
    matches: (p) => trim(p) === QUICK_PATH,
    isWrite: isQuick,
    async read(_db, url, req, session, port) {
      const denied = checkRead(req, session);
      if (denied) return denied;
      try {
        ownerOnly(callerOfRequest(req!), "read what the owner said by voice"); // checkRead refused a missing request
        if (port === undefined || !ownerPlace(req!, port)) return localOnly();
        const managerId = url.searchParams.get("manager");
        if (!isId(managerId)) return fail(STATUS.badRequest, "manager: send the manager whose chat is shown");
        return Response.json({ orders: store().list(managerId), open: turns?.open(managerId) ?? false, mode: mode.of(managerId) });
      } catch (err) {
        return hostFailure(err, `GET ${QUICK_PATH}`);
      }
    },
    async write(req, _db, pathname, session, port) {
      const checked = await checkWrite(req, { ...session, port, isWriteRoute: isQuick(req.method, pathname) });
      if (!checked.ok) return checked.res;
      try {
        ownerOnly(callerOfRequest(req), "answer the owner's spoken words and move his Mac");
        if (!ownerPlace(req, port)) return localOnly();
        const call = callOf(checked.body);
        if (typeof call === "string") return fail(STATUS.badRequest, call);
        return Response.json(await (turns ??= make(store())).handle(call, req.signal));
      } catch (err) {
        return hostFailure(err, `POST ${QUICK_PATH}`);
      }
    },
    name: async (managerId, prompt, ms) => (stopped ? null : ((await (turns ??= make(store())).name?.(managerId, prompt, ms)) ?? null)),
    settled: async (managerId, text) => (await turns?.settled?.(managerId, text)) ?? false,
    async stop() {
      stopped = true;
      await turns?.stop();
    },
  };
}

export const quickModule = makeQuickModule();
/** For the dashboard's end: a running order is cancelled and told. */
export const stopQuick = (): Promise<void> => quickModule.stop();
/** "Answer at once" (T-2801): what the waiting child answers to `prompt` within `ms`, or null. Never in the way of spoken words. */
export const quickName = (managerId: string, prompt: string, ms: number): Promise<string | null> => quickModule.name(managerId, prompt, ms);
/** Whether spoken or typed words were already answered by a sentence or by steps on this Mac. */
export const quickSettled = (managerId: string, text: string): Promise<boolean> => quickModule.settled(managerId, text);
