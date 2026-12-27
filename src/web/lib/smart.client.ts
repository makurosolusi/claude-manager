import { useCallback, useEffect, useRef, useState } from "react";
import type { SmartSettings } from "../../config/config.smart.ts";
import type { ManagerRecord } from "../../host/host.types.ts";
import type { BudgetView, SavedOnly } from "../../server/smart.budget.api.ts";
import { heldKey, peek } from "./api.store.ts";
import { ApiWriteError, sendJson } from "./api.write.ts";
import { isPaused, todayCost, type BudgetCtl, type TodayCost } from "./budget.model.ts";
import { useHeld } from "./held.use.ts";
import { call, whyOf } from "./managers.client.ts";
import { LIST_POLL_MS } from "./managers.live.ts";
import { startVisiblePoll } from "./poll.visible.ts";
import { useManagersSocket } from "./use.managers.ts";
import type { Done } from "./workspace.commands.ts";
import { words } from "../../lang/lang.ts";

export type { BudgetView };

/** A PUT /api/smart body: only the keys being changed. */
export interface SmartPatch {
  routing?: SmartSettings["routing"];
  planGuard?: boolean;
  goOn?: Partial<SmartSettings["goOn"]>;
  budget?: { enabled?: boolean | null;dailyUsd?: number; weeklyUsd?: number | null; perManager?: SmartSettings["budget"]["perManager"] };
  confirm?: boolean;
}

const enc = encodeURIComponent;
export const getBudget = () => call<BudgetView>("GET", "/api/budget");
/** Saves smart settings; `etag` is the one GET /api/budget returned (a stale one answers 412). */
export const saveSmart = (patch: SmartPatch, etag: string) => sendJson<BudgetView | SavedOnly>("PUT", "/api/smart", patch, etag);
/** "+$5 today": adds one override step to today's global daily limit. */
export const addBudgetOverride = () => call<(BudgetView & { pushed: boolean }) | SavedOnly>("POST", "/api/budget/override", { confirm: true });
/** Sets a manager's model (a tier alias or full id); `null` clears it back to the role default. Applies from the next turn. */
export const setManagerModel = (id: string, model: string | null) => call<ManagerRecord>("POST", `/api/managers/${enc(id)}/model`, { model });
export type EffortLevel = "low" | "medium" | "high" | "xhigh" | "max";
/** Sets how hard a manager's Claude thinks; `null` = Claude's usual level. `next-start`: not until the chat starts again. */
export const setManagerEffort = (id: string, effort: EffortLevel | null) => call<{ manager: ManagerRecord; applied: "live" | "next-start" }>("POST", `/api/managers/${enc(id)}/effort`, { effort });

const SAY = words(
  { going: "The last change is still on its way. Try again in a moment.", modelFailed: (why: string) => `Model was not changed: ${why}` },
  { going: "Perubahan sebelumnya masih dikirim. Coba lagi sebentar.", modelFailed: (why) => `Model tidak bisa diubah: ${why}` },
);
export const modelFailed = (why: string): string => SAY().modelFailed(why);

const going = new Set<string>();
/** Never two writes of one kind for one chat at once: a second one is refused in words. `key`: kind and chat. */
export async function oneAtATime(key: string, run: () => Promise<Done>): Promise<Done> {
  if (going.has(key)) return { ok: false, why: SAY().going };
  going.add(key);
  try { return await run(); } finally { going.delete(key); }
}

const messageOf = (e: unknown): string => (e instanceof ApiWriteError ? e.serverMessage : e instanceof Error ? e.message : String(e));

const HELD_BUDGET = "page:budget";

export interface BudgetLive {
  view: BudgetView | undefined;
  /** `view` was read on this visit; until then it may be from an earlier one, and nothing is changed from it. */
  fresh: boolean;
  error: Error | undefined;
  reload: () => void;
  /** Replaces the view (a PUT or override answer already carries the fresh one; one that carries none loads it). */
  apply: (v: BudgetView | SavedOnly) => void;
}

/** The budget view: fetched on load, and its `state` follows the host's `budget` socket event. */
export function useBudget(): BudgetLive {
  const socket = useManagersSocket();
  const { data: view, hold } = useHeld<BudgetView>(HELD_BUDGET);
  const [fresh, setFresh] = useState(false);
  const [error, setError] = useState<Error>();
  const enabled = useRef<boolean>(undefined);
  enabled.current = view?.settings.enabled;
  const take = useCallback((v: BudgetView) => { hold(v); setFresh(true); setError(undefined); }, [hold]);
  const reload = useCallback(() => {
    getBudget().then(take, (e: unknown) => setError(e instanceof Error ? e : new Error(String(e))));
  }, [take]);
  // A failed read is tried again with the pages' normal refresh, so it never stays unanswered.
  const failed = !!error;
  useEffect(() => (failed ? startVisiblePoll(reload, LIST_POLL_MS) : undefined), [failed, reload]);
  useEffect(() => {
    reload();
    return socket.on("budget", (f: { state: BudgetView["state"] }) => {
      // The event has no settings: a limit that pauses, on a page that knows of none, was set somewhere else since.
      if (isPaused(f.state.level) && enabled.current === false) reload();
      const known = peek(heldKey(HELD_BUDGET))?.data as BudgetView | undefined;
      if (known) hold({ ...known, state: f.state });
    });
  }, [socket, reload, hold]);
  const apply = useCallback((v: BudgetView | SavedOnly) => { if (v.state) take(v); else reload(); }, [reload, take]);
  return { view, fresh, error, reload, apply };
}

/** The bar's controls; undefined while loading, when the budget is off, or when the view is unavailable. */
export function useBudgetCtl({ view, fresh, apply }: Pick<BudgetLive, "view" | "fresh" | "apply">): BudgetCtl | undefined {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const onOverride = () => {
    setBusy(true);
    addBudgetOverride().then((v) => { apply(v); setError(null); }, (e: unknown) => setError(messageOf(e))).finally(() => setBusy(false));
  };
  return view?.settings.enabled ? { state: view.state, busy: busy || !fresh, error, onOverride } : undefined;
}

/** What the session header needs: the budget bar controls and the model switch. */
export interface SessionSmart { budget?: BudgetCtl; /** Today's spend, as Home shows it. */ spentTodayUsd?: number; /** All chats together today; `limitUsd` only while a limit pauses. */ today?: TodayCost; /** What he added to today's limit. */ extraTodayUsd?: number; modelBusy: boolean; modelError: string | null; onModel: (model: string | null) => void; /** The same for a caller that says the outcome itself; `tell`: a failure is also kept in `modelError`. */ setModel: (model: string | null, tell?: boolean) => Promise<Done>; clearModelError: () => void }

export function useSessionSmart(managerId: string): SessionSmart {
  const live = useBudget();
  const budget = useBudgetCtl(live);
  // The pick is tagged with its chat: an answer that comes after he opened another one is never shown there.
  const [pick, setPick] = useState<{ id: string; busy: boolean; error: string | null }>({ id: managerId, busy: false, error: null });
  const own = pick.id === managerId;
  const setModel = (model: string | null, tell = false): Promise<Done> => oneAtATime(`model:${managerId}`, async () => {
    setPick({ id: managerId, busy: true, error: null });
    const done = (error: string | null) => setPick((p) => (p.id === managerId ? { id: managerId, busy: false, error } : p));
    try {
      await setManagerModel(managerId, model);
      done(null);
      return { ok: true };
    } catch (e) {
      console.warn(`model of chat ${managerId} not set: ${whyOf(e)}`);
      done(tell ? whyOf(e) : null);
      return { ok: false, why: modelFailed(whyOf(e)) };
    }
  });
  const onModel = (model: string | null) => void setModel(model, true);
  const clearModelError = () => setPick((p) => ({ ...p, error: null }));
  const { view } = live;
  return { ...(budget ? { budget } : {}), ...(view ? { today: todayCost(view.state, view.settings.enabled), extraTodayUsd: view.override.extraUsd } : {}), spentTodayUsd: view?.state.perManager[managerId]?.spentTodayUsd, modelBusy: own && pick.busy, modelError: own ? pick.error : null, onModel, setModel, clearModelError };
}

export interface SaveFailure { text: string; reload: boolean }
/** A 412 (settings changed elsewhere) becomes a Reload prompt; any other failure shows its message. */
export function failureOf(e: unknown): SaveFailure {
  const stale = e instanceof ApiWriteError && e.status === 412;
  return { text: stale ? "Settings changed since this page loaded." : messageOf(e), reload: stale };
}
/** Saves settings with the view's etag: a 412 becomes a Reload prompt, any other failure its message. */
export function useSmartSave(live: BudgetLive) {
  const [busy, setBusy] = useState(false);
  const [failure, setFailure] = useState<SaveFailure | null>(null);
  const [warnings, setWarnings] = useState<string[]>([]);
  const save = async (patch: SmartPatch): Promise<boolean> => {
    if (!live.view) return false;
    setBusy(true);
    try {
      const next = await saveSmart(patch, live.view.etag);
      live.apply(next);
      setFailure(null);
      setWarnings(next.warnings);
      return true;
    } catch (e) {
      setFailure(failureOf(e));
      return false;
    } finally {
      setBusy(false);
    }
  };
  const reload = () => { setFailure(null); live.reload(); };
  return { busy, failure, warnings, save, reload };
}
