import { useCallback, useEffect, useRef, useState } from "react";
import { ChevronsUpDown } from "lucide-react";
import type { SyncMeta } from "../../server/dashboard.types.ts";
import { ConfirmDialog } from "@/components/confirm.dialog.tsx";
import type { EngineInfo, SystemAction } from "@/components/shell.system.details.tsx";
import { lazyPage } from "@/lib/lazy.page.tsx";
import { NoticeBar } from "@/components/notice.bar.tsx";
import { Toast } from "@/components/toaster.tsx";
import { Popover } from "@/components/ui/popover.tsx";
import { Tooltip } from "@/components/ui/tooltip.tsx";
import { cn } from "@/lib/cn.ts";
import { TONE_CLASSES } from "@/lib/color.tokens.ts";
import { sendJson } from "@/lib/api.write.ts";
import { tabSafe } from "@/lib/build.watch.ts";
import { uploadsBusy } from "@/lib/uploads.busy.ts";
import { bindNote } from "@/lib/app.bind.ts";
import { fmtInt } from "@/lib/format.ts";
import { useLine } from "@/lib/line.ts";
import { words } from "../../lang/lang.ts";
import { SHELL_ICON } from "@/lib/icon.map.ts";
import type { RestartStatus, RestartView } from "../../server/host.restart.api.ts";
import { getRestartStatus, listManagers, restartHost, startHost, whyOf } from "@/lib/managers.client.ts";
import { SECOND_TICK_MS, useNow } from "@/lib/now.ts";
import { startVisiblePoll } from "@/lib/poll.visible.ts";
import { pollService, runService, settled } from "@/lib/service.client.ts";
import { refreshMeta } from "@/lib/sync.meta.ts";
import { awayStatus, hostState, isAway, syncState, syncSummary, systemStatus } from "@/lib/system.status.ts";
import { refreshInbox, useInbox, useManagersSocket } from "@/lib/use.managers.ts";

/** The popover's content, downloaded after first paint. */
const SystemDetails = lazyPage("SystemDetails", () => import("@/components/shell.system.details.tsx").then((m) => m.SystemDetails), { quiet: true });

/** "Checking the sync…" goes away on its own; the result shows in the card. */
const INFO_TOAST_MS = 4000;
const FOCUS = "focus-ring-inset";

/** How often the card asks how a restart is going, and how long it waits before giving up on it. */
export const RESTART_POLL_MS = 1000;
export const RESTART_WAIT_MS = 120_000;
/** How often the card reads the restart view (a restart started elsewhere, a waiting update), and while one runs. */
export const RESTART_VIEW_POLL_MS = 15_000;
export const RESTART_VIEW_FAST_MS = 500;
/** After the managers feed re-syncs (the socket reconnects, or a host restart re-sends a chat's snapshot), the card polls fast this long. */
export const RESTART_BURST_MS = 10_000;

/** Wait before the next read of the restart view: fast while a restart runs (here or from the terminal) or during a burst. */
export const restartViewDelay = (running: boolean, fastUntil: number, now: number): number => (running || now < fastUntil ? RESTART_VIEW_FAST_MS : RESTART_VIEW_POLL_MS);
const SAY = words(
  {
    /** The calm card install leaves when it did not restart the dashboard for the owner's open terminals. */
    updateReady: "Updates by itself when your terminals are done", restartDash: "Restart dashboard", started: "Engine started", checking: "Checking the sync…",
    noBack: "the engine did not come back", still: (s: number) => `still restarting after ${s}s; check it on Machine`,
    restarted: (lost: number) => `Restarted · work lost ${lost}`, restarting: "Restarting…",
    failed: (action: string, why: string) => `${action} failed: ${why}`,
    dashRestarting: "Restarting the dashboard… this page reloads when it is back.",
    dashLost: "The dashboard did not come back within 30 s. Check Machine › Background, or reload this page.",
    label: (state: string, summary: string | null) => `System: ${state}. ${summary === null ? "" : `${summary}. `}Show details`, status: (state: string) => `System ${state}`,
    popover: "System status", address: "Address", engineTitle: "Restart the managers engine?",
    engineBody: "Running chats and their helpers keep going; the engine is back in a few seconds. Use this when the engine or the sync is stuck.",
    restartEngine: "Restart engine", dashTitle: "Restart the dashboard?", dashBody: (shells: string) => `${shells} Managers and their chats keep running.`,
    shells: (n: number) => (n === 0 ? "No terminals are open in the dashboard." : `${n} open terminal${n === 1 ? "" : "s"} in the dashboard will close.`),
  },
  {
    updateReady: "Diperbarui sendiri saat terminal Anda sudah selesai", restartDash: "Mulai ulang dashboard", started: "Layanan latar belakang berjalan", checking: "Memeriksa sinkron…",
    noBack: "layanan latar belakang tidak kembali", still: (s) => `masih dimulai ulang setelah ${fmtInt(s)} dtk; periksa di Machine`,
    restarted: (lost) => `Dimulai ulang · pekerjaan hilang ${fmtInt(lost)}`, restarting: "Memulai ulang…",
    failed: (action, why) => `${action} gagal: ${why}`,
    dashRestarting: "Memulai ulang dashboard… halaman ini dimuat ulang saat sudah kembali.",
    dashLost: "Dashboard tidak kembali dalam 30 dtk. Periksa Machine › Latar belakang, atau muat ulang halaman ini.",
    label: (state, summary) => `Sistem: ${state}. ${summary === null ? "" : `${summary}. `}Lihat rincian`, status: (state) => `Sistem ${state}`,
    popover: "Keadaan sistem", address: "Alamat", engineTitle: "Mulai ulang layanan latar belakang?",
    engineBody: "Chat yang berjalan dan helper-nya terus bekerja; layanan latar belakang kembali dalam beberapa detik. Pakai saat layanan atau sinkron macet.",
    restartEngine: "Mulai ulang layanan latar belakang", dashTitle: "Mulai ulang dashboard?", dashBody: (shells) => `${shells} Manager dan chat mereka tetap berjalan.`,
    shells: (n) => (n === 0 ? "Tidak ada terminal yang terbuka di dashboard." : `${fmtInt(n)} terminal yang terbuka di dashboard akan ditutup.`),
  },
);
/** Above this many characters the status word is dropped from the row (the age stays; the tooltip has both). */
const ROW_TEXT_MAX = 24;

/** The client calls an action may make; tests pass fakes. */
export const SYSTEM_CALLS = { startHost, restartHost, getRestartStatus, refreshMeta, sleep: (ms: number) => new Promise<void>((r) => setTimeout(r, ms)) };

/** Starts a restart (answered at once) and polls it until the engine is back or the restart failed; returns the final status. */
async function restartAndWait(calls: typeof SYSTEM_CALLS): Promise<RestartStatus> {
  const first = await calls.restartHost();
  if (first.state === "done") return first;
  for (let waited = 0; waited < RESTART_WAIT_MS; waited += RESTART_POLL_MS) {
    await calls.sleep(RESTART_POLL_MS);
    const s = await calls.getRestartStatus();
    if (s.state === "done") return s;
    if (s.state === "failed") throw new Error(s.error ?? SAY().noBack);
  }
  throw new Error(SAY().still(RESTART_WAIT_MS / 1000));
}

type Note = { tone: "success" | "warning" | "danger" | "info"; text: string };

/** A finished restart in the owner's words: its report line; any work lost turns it into a warning, never hidden. */
export function restartNote(s: RestartStatus): Note {
  if (!s.report) return { tone: "success", text: SAY().started }; // none was running
  return { tone: s.report.workLost > 0 ? "warning" : "success", text: s.line ?? SAY().restarted(s.report.workLost) };
}

/** Runs a popover action's call; resolves to the toast. */
export async function runSystemAction(a: SystemAction, calls: typeof SYSTEM_CALLS = SYSTEM_CALLS): Promise<Note> {
  if (a.run === "startHost") { await calls.startHost(); return { tone: "success", text: SAY().started }; }
  if (a.run === "restartHost") return restartNote(await restartAndWait(calls));
  calls.refreshMeta();
  return { tone: "info", text: SAY().checking };
}

/**
 * The restart view, read on mount and polled while the tab is visible: fast while a restart runs and for a burst after the
 * managers feed re-syncs, so a restart from the terminal shows its line within a second, else every 15 s.
 */
function useRestartView(): RestartView | null {
  const socket = useManagersSocket();
  const [view, setView] = useState<RestartView | null>(null);
  const running = useRef(false);
  const fastUntil = useRef(0);
  useEffect(() => {
    const load = () => getRestartStatus().then(
      (v) => { running.current = v.hostRestarting || v.state === "restarting"; setView(v); },
      (e: unknown) => console.warn(`system card: restart status unavailable: ${whyOf(e)}`),
    );
    let stop = () => {};
    const poll = () => { stop(); stop = startVisiblePoll(load, () => restartViewDelay(running.current, fastUntil.current, Date.now())); };
    const burst = () => { fastUntil.current = Date.now() + RESTART_BURST_MS; void load(); poll(); };
    void load();
    poll();
    const offs = (["connection", "snapshot"] as const).map((e) => socket.on(e, burst));
    return () => { stop(); for (const off of offs) off(); };
  }, [socket]);
  return view;
}

/** How often a busy tab renews its hold on the dashboard's own restart (the server's lasts 3 minutes). */
export const HOLD_BEAT_MS = 60_000;
/** How often a tab looks whether it became busy or idle. */
const HOLD_CHECK_MS = 5000;

/** Posts on becoming busy, once a beat while busy, and once on becoming idle. */
export function holdBeat(post: (busy: boolean) => void, now: () => number = Date.now): (busy: boolean) => void {
  let sent: number | null = null;
  return (busy) => {
    if (busy && (sent === null || now() - sent >= HOLD_BEAT_MS)) { sent = now(); post(true); }
    else if (!busy && sent !== null) { sent = null; post(false); }
  };
}

let holding = false;

/** Tells the dashboard, for as long as the page lives, while a restart would cut something in this tab. */
function startHolding(): void {
  if (holding) return;
  holding = true;
  const tab = `${Date.now().toString(16)}-${Math.random().toString(16).slice(2, 10)}`; // randomUUID needs https
  const beat = holdBeat((busy) => {
    sendJson("POST", "/api/update/hold", { tab, busy }, "*").catch((e: unknown) => console.warn(`system card: update hold (busy ${busy}) not sent: ${whyOf(e)}`));
  });
  setInterval(() => beat(uploadsBusy() || !tabSafe()), HOLD_CHECK_MS);
}

/**
 * Sidebar and drawer System card: one status for the managers engine and the background sync (dot pulses while healthy),
 * a one-line summary, and a popover with the details, the reason when it is stalled, and the fixes. `rail` = icon only,
 * `bar` = the status bar's button, which names the sync only when it needs attention.
 */
export function SystemCard({ meta, rail, tall, bar }: { meta: SyncMeta | undefined; rail?: boolean; tall?: boolean; bar?: boolean }) {
  const { error, loaded } = useInbox();
  const now = useNow(SECOND_TICK_MS);
  const host = hostState(error, loaded);
  const [restarting, setRestarting] = useState(false);
  const view = useRestartView();
  useEffect(startHolding, []);
  const sync = syncState(meta, now);
  const away = isAway(useLine(), meta, now);
  const health = away ? awayStatus() : systemStatus(host, sync, !!meta?.warnings.length);
  const t = SAY();
  const st = !away && (restarting || view?.hostRestarting) ? { key: "starting" as const, label: t.restarting, tone: "info" as const, live: false } : health;
  /** null: the status word says it all. What was last known of the sync means nothing while the line is lost. */
  const summary = away || (bar && (sync === "ok" || sync === "syncing")) ? null : syncSummary(meta, now);
  const [engine, setEngine] = useState<EngineInfo | null>(null);
  const [opened, setOpened] = useState(0);
  const [confirm, setConfirm] = useState<"engine" | "dashboard" | null>(null);
  const [busy, setBusy] = useState(false);
  const [note, setNote] = useState<Note | null>(null);
  const closeNote = useCallback(() => setNote(null), []);

  // Engine facts are fetched each time the popover opens (not polled): the card itself needs only the shared inbox.
  useEffect(() => {
    if (!opened || host !== "up") return;
    let live = true;
    listManagers().then(
      (r) => live && setEngine({ managers: r.managers.length, running: r.managers.filter((m) => m.pid !== null).length, startedAt: r.hostStartedAt }),
      (e: unknown) => live && (setEngine(null), console.warn(`system card: managers list unavailable: ${whyOf(e)}`)),
    );
    return () => { live = false; };
  }, [opened, host]);

  const run = async (a: SystemAction) => {
    setBusy(true);
    setRestarting(a.run === "restartHost");
    try {
      setNote(await runSystemAction(a));
      refreshInbox();
    } catch (e) {
      setNote({ tone: "danger", text: SAY().failed(a.label.replace("…", ""), whyOf(e)) });
    } finally {
      setBusy(false);
      setRestarting(false);
    }
  };
  const onAction = (a: SystemAction) => (a.confirm ? setConfirm("engine") : void run(a));
  // The service restart closes this page's server: say so, wait until it answers again, then load the new build.
  const restartDash = async () => {
    setBusy(true);
    setNote({ tone: "info", text: SAY().dashRestarting });
    try {
      await runService("restart");
      if (await pollService(settled.restart)) location.reload();
      else setNote({ tone: "danger", text: SAY().dashLost });
    } catch (e) {
      setNote({ tone: "danger", text: SAY().failed(SAY().restartDash, whyOf(e)) });
    } finally {
      setBusy(false);
    }
  };
  const update = view?.update ? <UpdateReady hostLine={view.update.hostLine} busy={busy} onRestart={() => setConfirm("dashboard")} /> : null;

  const StateIcon = st.key === "stopped" ? SHELL_ICON.hostDown : SHELL_ICON.host;
  const label = t.label(st.label, summary);
  const text = summary === null ? st.label : `${st.label} · ${summary}`;
  return (
    <>
      {!rail && !bar && update}
      {/* Announces the status word only when it changes, never the ticking age. */}
      <span role="status" className="sr-only">{t.status(st.label)}</span>
      <Popover label={t.popover} align={bar ? "end" : "start"} trigger={(p) => {
        const onClick = () => { if (!p["aria-expanded"]) setOpened((n) => n + 1); };
        if (bar) return (
          <Tooltip side="top" className="h-full min-w-0" content={view?.update ? `${text}. ${t.updateReady}` : text}>
            <button type="button" aria-label={view?.update ? `${label}. ${t.updateReady}` : label} {...p} onClick={onClick} className="status-item aria-expanded:bg-surface-hover">
              <StateIcon aria-hidden className={cn("size-3.5 flex-none", TONE_CLASSES[st.tone].text)} />
              <span className="truncate tabular-nums">{text}</span>
              {view?.update && <span aria-hidden className="size-2 flex-none rounded-full bg-tone-info" />}
            </button>
          </Tooltip>
        );
        const button = (
          <button
            type="button" aria-label={label} {...p} onClick={onClick}
            className={cn(
              "group relative flex w-full items-center rounded-md text-[13px] text-muted-foreground hover:bg-surface-hover hover:text-foreground aria-expanded:bg-surface-hover", FOCUS,
              rail ? "size-9 justify-center" : cn("gap-2.5 px-3", tall ? "h-11" : "h-8"),
            )}
          >
            {rail ? (
              <StateIcon aria-hidden className={cn("size-4", TONE_CLASSES[st.tone].text)} />
            ) : (
              <>
                <span className="flex size-4 shrink-0 items-center justify-center"><StateIcon aria-hidden className={cn("size-3.5", TONE_CLASSES[st.tone].text)} /></span>
                {st.label.length + (summary?.length ?? 0) <= ROW_TEXT_MAX && <span className="shrink-0 font-medium text-foreground">{st.label}</span>}
                <span className="min-w-0 truncate text-xs tabular-nums">{summary}</span>
                <ChevronsUpDown aria-hidden className="ml-auto size-3.5 shrink-0 opacity-60 group-hover:opacity-100" />
              </>
            )}
          </button>
        );
        return <Tooltip side={rail ? "right" : "top"} className={rail ? undefined : "w-full"} content={text}>{button}</Tooltip>;
      }}>
        <SystemDetails status={st} host={host} meta={meta} now={now} engine={engine} busy={busy} onAction={onAction} />
        {bar && <AddressRow />}
        {view?.line && <LastRestart line={view.line} lost={view.report?.workLost ?? 0} />}
        {(rail || bar) && update}
      </Popover>
      <ConfirmDialog
        open={confirm === "engine"} busy={busy}
        title={t.engineTitle}
        body={t.engineBody}
        confirmLabel={t.restartEngine}
        onConfirm={() => { setConfirm(null); void run({ id: "restart", label: t.restartEngine, run: "restartHost" }); }}
        onCancel={() => setConfirm(null)}
      />
      <ConfirmDialog
        open={confirm === "dashboard"} destructive busy={busy}
        title={t.dashTitle}
        body={t.dashBody(dashboardShellsText(view?.openShells ?? 0))}
        confirmLabel={t.restartDash}
        onConfirm={() => { setConfirm(null); void restartDash(); }}
        onCancel={() => setConfirm(null)}
      />
      {/* Beside the card, not in the bottom-right toast stack, where it covered the chat's Send button; the icon rail has no room. */}
      {note && (rail || bar
        ? <Toast tone={note.tone} onClose={closeNote} autoDismissMs={note.tone === "info" ? INFO_TOAST_MS : undefined}>{note.text}</Toast>
        : <div className="mt-1"><NoticeBar tone={note.tone} onClose={closeNote} autoDismissMs={note.tone === "info" ? INFO_TOAST_MS : undefined}>{note.text}</NoticeBar></div>)}
    </>
  );
}

/** What the dashboard restart does to the owner's terminals. */
export const dashboardShellsText = (n: number): string => SAY().shells(n);

/** The address this page was opened on, for the status bar's popover: a wide window has no page footer to say it. Wraps, never cut. */
function AddressRow() {
  return (
    <dl className="flex w-76 max-w-full items-baseline justify-between gap-3 border-t border-border px-3 py-2 text-[13px]">
      <dt className="shrink-0 text-muted-foreground">{SAY().address}</dt>
      <dd className="min-w-0 text-right break-words tabular-nums">{bindNote(location.hostname, location.port)}</dd>
    </dl>
  );
}

/** The last engine restart's report; work lost above 0 is shown in the warning colour, never hidden. */
export function LastRestart({ line, lost }: { line: string; lost: number }) {
  return <p className={cn("border-t border-border px-3 py-2 text-xs tabular-nums", lost > 0 ? TONE_CLASSES.warning.text : "text-muted-foreground")}>{line}</p>;
}

/** Install updated the engine but left the dashboard running for the owner's open terminals: a calm card, a button. */
export function UpdateReady({ hostLine, busy, onRestart }: { hostLine: string | null; busy: boolean; onRestart: () => void }) {
  const t = SAY();
  return (
    <div role="note" className="mb-1 rounded-md bg-foreground/[0.04] px-3 py-2 text-xs text-muted-foreground">
      <p className="text-foreground">{t.updateReady}</p>
      {hostLine && <p className="mt-0.5 tabular-nums">{hostLine}</p>}
      <button type="button" disabled={busy} onClick={onRestart} className={cn("mt-1.5 rounded-md border border-border px-2 py-1 font-medium text-foreground hover:bg-surface-hover disabled:opacity-60", FOCUS)}>
        {t.restartDash}
      </button>
    </div>
  );
}
