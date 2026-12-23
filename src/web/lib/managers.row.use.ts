import { CLAUDE_RECHECK_VERB, recheckClaude } from "./claude.version.client.ts";
import { useCallback, useState } from "react";
import { words } from "../../lang/lang.ts";
import type { ManagerRecord, RecoverHow } from "../../host/host.types.ts";
import { brainApi } from "./brain.client.ts";
import { continueAs, restartConnection, restartText, runHealthAction, type ContinueMode } from "./health.action.ts";
import { call, forget, listManagers, ManagersApiError, pin, recover, stop, updateClaudeCode } from "./managers.client.ts";
import { managerHash } from "./continue.session.ts";
import { otherMode, setMode } from "./managers.term.ts";
import { setManagerModel } from "./smart.client.ts";

const SAY = words(
  {
    makeDefault: "make it the default", removeDefault: "remove the default", renameIt: "rename the manager", changeModel: "change the model",
    done: "Done", undo: "Undo", undoOf: (what: string) => `undo: ${what}`, resumeIt: "resume the manager", resuming: "Resuming…",
    stopIt: "stop the manager", stopped: "Stopped", resume: "Resume", stopping: "Stopping…", forgetIt: "forget the manager", forgotten: "Manager forgotten", forgetting: "Forgetting…",
    switchMode: "switch mode", update: "update Claude Code", updating: "Updating Claude Code…", check: "check Claude Code", checking: "Checking…",
    failed: (what: string, why: string) => `Couldn't ${what}. ${why}.`,
    unreadable: (why: string) => `Still unreadable: ${why}`, checked: (version: string | null) => `Claude Code ${version ?? "not found"}, checked now`,
    checkpoint: "checkpoint", queued: "Checkpoint queued", continueIt: "continue the session", restart: "restart the manager", restarting: "Restarting…", runIt: "run that action",
  },
  {
    makeDefault: "menjadikannya bawaan", removeDefault: "menghapus bawaan", renameIt: "mengganti nama manager", changeModel: "mengganti model",
    done: "Selesai", undo: "Batalkan", undoOf: (what) => `membatalkan: ${what}`, resumeIt: "melanjutkan manager", resuming: "Melanjutkan…",
    stopIt: "menghentikan manager", stopped: "Dihentikan", resume: "Lanjutkan", stopping: "Menghentikan…", forgetIt: "melupakan manager", forgotten: "Manager dilupakan", forgetting: "Melupakan…",
    switchMode: "mengganti mode", update: "memperbarui Claude Code", updating: "Memperbarui Claude Code…", check: "memeriksa Claude Code", checking: "Memeriksa…",
    failed: (what, why) => `Tidak bisa ${what}. ${why.replace(/[.!\s]+$/, "")}.`,
    unreadable: (why) => `Masih tidak terbaca: ${why}`, checked: (version) => `Claude Code ${version ?? "tidak ditemukan"}, baru saja dicek`,
    checkpoint: "membuat checkpoint", queued: "Checkpoint diantrekan", continueIt: "melanjutkan sesi", restart: "memulai ulang manager", restarting: "Memulai ulang…", runIt: "menjalankan tindakan itu",
  },
);

/** Result line of a row action: "Done · Undo", "Stopped · Resume", or a failure. */
export interface RowNotice {
  tone: "success" | "danger";
  text: string;
  action?: { label: string; run: () => void };
}

/** POST /api/managers/:id/rename: `null` clears the name (the row falls back to the project folder). */
export const renameManager = (id: string, name: string | null) => call<ManagerRecord>("POST", `/api/managers/${encodeURIComponent(id)}/rename`, { name });

/** A change with the call that reverts it ("Done · Undo" restores exactly the previous value). */
export interface Change { what: string; doIt: () => Promise<unknown>; back: () => Promise<unknown> }
interface Api { pin: typeof pin; /** Id of the project's current default other than `m`, if any. */ prevDefault: (m: ManagerRecord) => Promise<string | undefined>; rename: typeof renameManager; model: typeof setManagerModel }
const prevDefault = async (m: ManagerRecord) => (await listManagers()).managers.find((x) => x.pinned && x.id !== m.id && x.projectKey === m.projectKey)?.id;
const API: Api = { pin, prevDefault, rename: renameManager, model: setManagerModel };

/** Making `m` the default unpins the project's old default, so Undo re-pins that one (which moves the default back). */
export const pinChange = (m: ManagerRecord, on: boolean, api: Api = API): Change => {
  let prev: string | undefined;
  return {
    what: on ? SAY().makeDefault : SAY().removeDefault,
    doIt: async () => { prev = on ? await api.prevDefault(m) : undefined; return api.pin(m.id, on); },
    back: () => (prev ? api.pin(prev, true) : api.pin(m.id, m.pinned)),
  };
};
export const renameChange = (m: ManagerRecord, name: string | null, api: Api = API): Change =>
  ({ what: SAY().renameIt, doIt: () => api.rename(m.id, name), back: () => api.rename(m.id, m.name ?? null) });
export const modelChange = (m: ManagerRecord, model: string | null, api: Api = API): Change =>
  ({ what: SAY().changeModel, doIt: () => api.model(m.id, model), back: () => api.model(m.id, m.model ?? null) });

const whyOf = (e: unknown): string => (e instanceof ManagersApiError ? e.serverMessage : e instanceof Error ? e.message : String(e));

export interface RowCtl {
  busyId: string | null;
  /** Optimistic status label per manager id while stop / resume / forget runs ("Stopping…"). */
  pending: Readonly<Record<string, string>>;
  notice: RowNotice | null;
  clear: () => void;
  stop: (m: ManagerRecord) => void;
  resume: (m: ManagerRecord, how?: RecoverHow) => void;
  forget: (m: ManagerRecord) => void;
  pin: (m: ManagerRecord, on: boolean) => void;
  rename: (m: ManagerRecord, name: string | null) => void;
  model: (m: ManagerRecord, model: string | null) => void;
  mode: (m: ManagerRecord) => void;
  /** Runs a health warning's one button (Restore, Resume, Checkpoint now …). */
  health: (m: ManagerRecord, a: { verb: string; args: Record<string, unknown> }) => void;
}

/** Owner actions on list rows: one at a time, each ends in a notice (with Undo where the change can be reverted) and a list reload. */
export function useRowActions(reload: () => void): RowCtl {
  const [busyId, setBusyId] = useState<string | null>(null);
  const [notice, setNotice] = useState<RowNotice | null>(null);
  const [pending, setPending] = useState<Record<string, string>>({});

  /** `ok` may be built from fn's result ("Updated to 2.1.335"). */
  const go = useCallback(async <T,>(id: string, what: string, fn: () => Promise<T>, ok: RowNotice | null | ((r: T) => RowNotice), doing?: string) => {
    setBusyId(id);
    if (doing) {
      setPending((p) => ({ ...p, [id]: doing }));
      setNotice({ tone: "success", text: doing });
    }
    try {
      const r = await fn();
      setNotice(typeof ok === "function" ? ok(r) : ok);
    } catch (e) {
      setNotice({ tone: "danger", text: SAY().failed(what, whyOf(e)) });
    } finally {
      setPending(({ [id]: _, ...rest }) => rest);
      reload();
      setBusyId(null);
    }
  }, [reload]);

  /** Applies a change that can be undone: the notice's Undo runs `back` with no further Undo. */
  const undoable = (m: ManagerRecord, c: Change) =>
    void go(m.id, c.what, c.doIt, { tone: "success", text: SAY().done, action: { label: SAY().undo, run: () => void go(m.id, SAY().undoOf(c.what), c.back, null) } });
  const open = (id: string) => { location.hash = managerHash(id); };
  const resume = (m: ManagerRecord, how: RecoverHow = "resume") =>
    void go(m.id, SAY().resumeIt, async () => {
      const r = (await recover(m.id, how, how === "resume" && m.note ? true : undefined)) as ManagerRecord | null;
      if (r && r.id !== m.id) open(r.id);
    }, null, SAY().resuming);

  // Stable: the notice toast's auto-dismiss timer restarts whenever its onClose changes.
  const clear = useCallback(() => setNotice(null), []);

  return {
    busyId, pending, notice, clear,
    stop: (m) => void go(m.id, SAY().stopIt, () => stop(m.id), { tone: "success", text: SAY().stopped, action: { label: SAY().resume, run: () => resume(m) } }, SAY().stopping),
    resume,
    forget: (m) => void go(m.id, SAY().forgetIt, () => forget(m.id), { tone: "success", text: SAY().forgotten }, SAY().forgetting),
    pin: (m, on) => undoable(m, pinChange(m, on)),
    rename: (m, name) => undoable(m, renameChange(m, name)),
    model: (m, model) => undoable(m, modelChange(m, model)),
    mode: (m) => void go(m.id, SAY().switchMode, () => setMode(m.id, otherMode(m.mode)), { tone: "success", text: SAY().done }),
    health: (m, a) => {
      const t = SAY();
      if (a.verb === "claude.update") return void go(m.id, t.update, updateClaudeCode, (r) => ({ tone: r.ok ? "success" : "danger", text: r.message }), t.updating);
      if (a.verb === CLAUDE_RECHECK_VERB) return void go(m.id, t.check, recheckClaude, (r) => ({ tone: r.error ? "danger" : "success", text: r.error ? t.unreadable(r.error) : t.checked(r.version ?? null) }), t.checking);
      const checkpoint = () => void go(m.id, t.checkpoint, () => brainApi.checkpoint(m.id), { tone: "success", text: t.queued });
      const continueFrom = (sid: string, mode: ContinueMode) => void go(m.id, t.continueIt, async () => open(await continueAs(sid, mode)), null);
      const restart = () => void go(m.id, t.restart, () => restartConnection(m.id), (r) => ({ tone: "success", text: restartText(r.outcome) }), t.restarting);
      runHealthAction(a, { recover: (how, note) => void go(m.id, t.runIt, () => recover(m.id, how, note), null), continueFrom, checkpoint, restartConnection: restart });
    },
  };
}
