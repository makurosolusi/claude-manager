import { appendAlert } from "../alerts/alerts.queue.ts";
import { managersSettings } from "../config/config.managers.ts";
import { loadConfigSync } from "../config/config.store.ts";
import type { UiEvent } from "../host/chat.events.ts";
import { hostCall, hostSubscribe } from "../host/host.client.ts";
import type { HostCall } from "../host/host.types.ts";
import type { ManagerStatusView } from "../host/manager.types.ts";
import { listenLang } from "../telegram/telegram.lang.ts";
import type { AtOnceItem } from "../voice/at.once.types.ts";
import { readBoard } from "./at.once.records.ts";
import { atOnceFile, createAtOnceStore, type AtOnceStore } from "./at.once.store.ts";
import { createAtOnce, type AtOnceDeps, type SentMessage } from "./at.once.ts";
import { quickName, quickSettled } from "./quick.api.ts";

// "Answer at once" (docs/plans/answer-at-once-build-t2801.md, W2b): the one controller and store of this dashboard, with the real
// host, board, voice and alert queue behind them.

/** `voice.quick` answers when the sentence is made and sent. */
const SAY_TIMEOUT_MS = 10_000;
/** As in quick.facts.ts. */
const RUNNING: ReadonlySet<string> = new Set(["working", "needs_you", "stuck"]);
const ENDED: ReadonlySet<string> = new Set(["exited", "suspended"]);

const log = (line: string) => console.error(line);

/** Whether the turn in the host's ring is another one than his message `uuid` began. */
function otherTurn(events: UiEvent[], uuid: string | undefined): boolean {
  const from = events.findLastIndex((e) => e.type === "lifecycle" && e.state === "started");
  const turn = events.slice(Math.max(from, 0));
  if (!turn.length || turn.some((e) => e.type === "turn_end")) return false; // the turn before: the host has not begun his yet
  const first = turn[0]!;
  // A long turn has lost its first events; then his message in it says that it is his.
  return first.type === "lifecycle" && first.state === "started" ? first.commandUuid !== uuid : !turn.some((e) => e.type === "user" && e.uuid === uuid);
}

/** What the controller asks of the host. `lastSent`: the uuid of his newest message to that manager. */
export function hostDeps(lastSent: (managerId: string) => string | undefined, call = hostCall, subscribe = hostSubscribe): Pick<AtOnceDeps, "subscribe" | "state" | "say"> {
  return {
    subscribe: (managerId, onEvent, gone) =>
      subscribe(managerId, (e) => {
        if (e.type === "snapshot") for (const ev of e.events as UiEvent[]) onEvent(ev);
        else if (e.type === "ev") onEvent(e.ev as UiEvent);
        else if (e.type === "status" && ENDED.has(e.status)) gone();
      }, { quiet: true, onError: gone, onClose: gone }),
    async state(managerId) {
      const view = await call<ManagerStatusView>({ verb: "status", args: { managerId } });
      const { status } = view.manager;
      return {
        busy: RUNNING.has(status) && otherTurn(view.events, lastSent(managerId)),
        asks: status === "needs_you" || view.approvals.length > 0,
        helpers: view.workers.filter((w) => w.status === "running").length,
      };
    },
    async say(managerId, text, ownerAt) {
      const req = { verb: "voice.quick", args: { managerId, text, ...(ownerAt === undefined ? {} : { ownerAt }), ifSilent: true } } as unknown as HostCall;
      return (await call<{ spoken?: unknown } | null>(req, { timeoutMs: SAY_TIMEOUT_MS }))?.spoken === true;
    },
  };
}

export type WireDeps = Omit<AtOnceDeps, "store"> & { store: AtOnceStore };

const settings = () => managersSettings(loadConfigSync()).settings;
const enabled = (): boolean => settings().answerAtOnce;
/** Unset is English, as the page has it. hook.context.ts repeats this rule: it must not load this file. */
const lang = () => listenLang(settings().ownerLanguage?.trim() || "en") || null;
/** Whether it would say anything: else the small model has no second job to be started for. */
export function atOnceSpeaks(): boolean {
  return enabled() && lang() !== null;
}

function realDeps(lastSent: (managerId: string) => string | undefined): WireDeps {
  return {
    ...hostDeps(lastSent),
    now: () => Date.now(),
    after(ms, fn) {
      const timer = setTimeout(fn, ms);
      return () => clearTimeout(timer);
    },
    enabled,
    lang,
    board: (managerId, now) => readBoard(managerId, now),
    settled: quickSettled,
    name: quickName,
    store: createAtOnceStore({ file: atOnceFile(), log }),
    alert: (managerId, text) => void appendAlert(managerId, { kind: "voice", text }),
    log,
  };
}

export interface AtOnce {
  /** A message of his that the host took. */
  sent(m: SentMessage): void;
  takenBack(managerId: string, uuid: string): void;
  items(managerId: string): AtOnceItem[];
  /** Told at every change, with all sentences of that chat; returns the release. */
  on(cb: (managerId: string, items: AtOnceItem[]) => void): () => void;
  stop(): void;
}

/** Everything is made at first use. */
export function makeAtOnce(deps?: WireDeps): AtOnce {
  const lastSent = new Map<string, string>();
  let held: { store: AtOnceStore; controller: ReturnType<typeof createAtOnce> } | null = null;
  const made = () => {
    if (held) return held;
    const d = deps ?? realDeps((id) => lastSent.get(id));
    return (held = { store: d.store, controller: createAtOnce(d) });
  };
  return {
    sent(m) {
      lastSent.set(m.managerId, m.uuid);
      made().controller.sent(m);
    },
    takenBack: (managerId, uuid) => made().controller.takenBack(managerId, uuid),
    items: (managerId) => made().store.list(managerId),
    on: (cb) => made().store.on(cb),
    stop: () => held?.controller.stop(),
  };
}

export const atOnce: AtOnce = makeAtOnce();
