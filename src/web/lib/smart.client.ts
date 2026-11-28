import { useCallback, useEffect, useState } from "react";
import type { SmartSettings } from "../../config/config.smart.ts";
import type { ManagerRecord } from "../../host/host.types.ts";
import type { BudgetView } from "../../server/smart.budget.api.ts";
import type { TriageStats } from "../../server/smart.api.ts";
import { ApiWriteError, sendJson } from "./api.write.ts";
import type { BudgetCtl } from "./budget.model.ts";
import { call } from "./managers.client.ts";
import { useManagersSocket } from "./use.managers.ts";

export type { BudgetView, TriageStats };

/** A PUT /api/smart body: only the keys being changed; `confirm: true` is required for triage auto. */
export interface SmartPatch {
  routing?: SmartSettings["routing"];
  planGuard?: boolean;
  budget?: { enabled?: boolean; dailyUsd?: number; weeklyUsd?: number | null; perManager?: SmartSettings["budget"]["perManager"] };
  triage?: { mode?: SmartSettings["triage"]["mode"]; dailyCap?: number };
  confirm?: boolean;
}

const enc = encodeURIComponent;
export const getBudget = () => call<BudgetView>("GET", "/api/budget");
export const getTriageStats = () => call<TriageStats>("GET", "/api/triage/stats");
/** Saves smart settings; `etag` is the one GET /api/budget returned (a stale one answers 412). */
export const saveSmart = (patch: SmartPatch, etag: string) => sendJson<BudgetView>("PUT", "/api/smart", patch, etag);
/** "+$5 today": adds one override step to today's global daily limit. */
export const addBudgetOverride = () => call<BudgetView & { pushed: boolean }>("POST", "/api/budget/override", { confirm: true });
/** Sets a manager's model (a tier alias or full id); `null` clears it back to the role default. Applies from the next turn. */
export const setManagerModel = (id: string, model: string | null) => call<ManagerRecord>("POST", `/api/managers/${enc(id)}/model`, { model });

const messageOf = (e: unknown): string => (e instanceof ApiWriteError ? e.serverMessage : e instanceof Error ? e.message : String(e));

export interface BudgetLive {
  view: BudgetView | undefined;
  error: Error | undefined;
  reload: () => void;
  /** Replaces the view (a PUT or override answer already carries the fresh one). */
  apply: (v: BudgetView) => void;
}

/** The budget view: fetched on load, and its `state` follows the host's `budget` socket event. */
export function useBudget(): BudgetLive {
  const socket = useManagersSocket();
  const [view, setView] = useState<BudgetView>();
  const [error, setError] = useState<Error>();
  const reload = useCallback(() => {
    getBudget().then((v) => { setView(v); setError(undefined); }, (e: unknown) => setError(e instanceof Error ? e : new Error(String(e))));
  }, []);
  useEffect(() => {
    reload();
    return socket.on("budget", (f: { state: BudgetView["state"] }) => setView((v) => (v ? { ...v, state: f.state } : v)));
  }, [socket, reload]);
  return { view, error, reload, apply: setView };
}

/** The bar's controls; undefined while loading, when the budget is off, or when the view is unavailable. */
export function useBudgetCtl(): BudgetCtl | undefined {
  const { view, apply } = useBudget();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const onOverride = () => {
    setBusy(true);
    addBudgetOverride().then((v) => { apply(v); setError(null); }, (e: unknown) => setError(messageOf(e))).finally(() => setBusy(false));
  };
  return view?.settings.enabled ? { state: view.state, busy, error, onOverride } : undefined;
}

/** What the session header needs: the budget bar controls and the model switch. */
export interface SessionSmart { budget?: BudgetCtl; modelBusy: boolean; modelError: string | null; onModel: (model: string | null) => void }

export function useSessionSmart(managerId: string): SessionSmart {
  const budget = useBudgetCtl();
  const [modelBusy, setBusy] = useState(false);
  const [modelError, setError] = useState<string | null>(null);
  const onModel = (model: string | null) => {
    setBusy(true);
    setManagerModel(managerId, model).then(() => setError(null), (e: unknown) => setError(messageOf(e))).finally(() => setBusy(false));
  };
  return { ...(budget ? { budget } : {}), modelBusy, modelError, onModel };
}

/** Enabling triage auto: the server also demands `confirm: true` and re-checks the stats, so this is never sent silently. */
export const AUTO_PATCH: SmartPatch = { triage: { mode: "auto" }, confirm: true };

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
