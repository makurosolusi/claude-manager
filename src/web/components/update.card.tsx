import { useEffect, useRef, useState, type RefObject } from "react";
import { Download } from "lucide-react";
import { currentLang, words } from "../../lang/lang.ts";
import type { UpdateRunState } from "../../update/update.progress.ts";
import { ActMark } from "@/components/act.mark.tsx";
import { ConfirmDialog } from "@/components/confirm.dialog.tsx";
import { NoticeBar } from "@/components/notice.bar.tsx";
import { dashboardShellsText } from "@/components/shell.system.tsx";
import { Button } from "@/components/ui/button.tsx";
import { Popover } from "@/components/ui/popover.tsx";
import { Tooltip } from "@/components/ui/tooltip.tsx";
import { useApi } from "@/lib/api.client.ts";
import { UPDATE_CHECK_PATH } from "@/lib/settings.client.ts";
import { beginUpdate, dismissUpdate, finalNote, isFinal, mb, offerOf, phaseText, useUpdateStore, type PageUpdate, type UpdateStore } from "@/lib/update.client.ts";

const SAY = words(
  {
    updateTo: (v: string) => `Update to ${v}`, ask: (v: string) => `Update to ${v}?`,
    update: "Update", goingBackTo: (v: string) => `Going back to ${v}`, updatingTo: (v: string) => `Updating to ${v}`, updating: "Updating", progress: "Update progress", cannot: "This copy can't be updated here.",
    fetching: (size: string) => `Downloading ${size} MB`, fetchingUnknown: "Downloading the update…", ready: "Ready: installing only restarts the app",
    notFetched: (why: string) => `Not downloaded ahead yet: ${why}. It will be tried again; Update still works.`,
  },
  {
    updateTo: (v) => `Perbarui ke ${v}`, ask: (v) => `Perbarui ke ${v}?`,
    update: "Perbarui", goingBackTo: (v) => `Kembali ke ${v}`, updatingTo: (v) => `Memperbarui ke ${v}`, updating: "Memperbarui", progress: "Kemajuan pembaruan", cannot: "Salinan ini tidak bisa diperbarui dari sini.",
    fetching: (size) => `Men-download ${size} MB`, fetchingUnknown: "Men-download pembaruan…", ready: "Siap: pemasangan hanya memulai ulang aplikasi",
    notFetched: (why) => `Belum di-download lebih dulu: ${why}. Akan dicoba lagi; tombol Perbarui tetap bisa dipakai.`,
  },
);

/** How often the check is asked again while a release is downloading, and while one waits to be installed. */
const DOWNLOADING_POLL_MS = 3_000;
const WAITING_POLL_MS = 60_000;

/** The line about the download made ahead, when it is of the offered version. */
function preparedText(view: PageUpdate): string | null {
  const p = view.prepared;
  if (!p || p.version !== view.latest) return null;
  const t = SAY();
  if (p.state === "ready") return t.ready;
  if (p.state === "failed") return t.notFetched(p.error ?? "");
  return p.total ? t.fetching(mb(p.total)) : t.fetchingUnknown;
}

/** Outside the table: the English says "workers", which a word table may not (workspace.words.ts), and it stays as it was. */
const keeps = (): string => (currentLang() === "id" ? "Chat dan helper tetap berjalan. Halaman ini dimuat ulang dengan versi baru." : "Chats and workers keep running. This page reloads on the new version.");

/** The confirm dialog's body: what closes (open dashboard terminals) and what keeps running. */
export const confirmText = (openShells: number): string => `${dashboardShellsText(openShells)} ${keeps()}`;

/** Share of the download done, 0-100, or null while the size is unknown or no download runs. */
export const percent = (run: UpdateRunState): number | null =>
  run.phase === "downloading" && run.total ? Math.min(100, Math.round((run.done / run.total) * 100)) : null;

/** Update to `latest`: a button that asks first, because the dashboard restarts and its open terminals close. */
export function UpdateButton({ latest, openShells, busy, onStart }: { latest: string; openShells: number; busy: boolean; onStart: () => void }) {
  const [asking, setAsking] = useState(false);
  const t = SAY();
  return (
    <>
      <Button type="button" size="sm" busy={busy && "tool"} onClick={() => setAsking(true)}>
        <Download aria-hidden className="size-4" />{t.updateTo(latest)}
      </Button>
      <ConfirmDialog
        open={asking} busy={busy}
        title={t.ask(latest)}
        body={confirmText(openShells)}
        confirmLabel={t.update}
        onConfirm={() => { setAsking(false); onStart(); }}
        onCancel={() => setAsking(false)}
      />
    </>
  );
}

/** The run's headline, for an update or a going back. */
export function runTitle(run: UpdateRunState): string {
  const t = SAY();
  if (!run.to) return t.updating;
  return run.kind === "back" ? t.goingBackTo(run.to) : t.updatingTo(run.to);
}

/** The running update: step line and a bar (indeterminate before the size is known). `untitled` where a heading already says it. */
export function UpdateProgress({ run, untitled }: { run: UpdateRunState; untitled?: boolean }) {
  const pct = percent(run);
  const t = SAY();
  return (
    <div className="flex flex-col gap-1.5 rounded-md bg-foreground/[0.04] px-3 py-2 text-xs">
      {!untitled && <p className="flex items-center gap-1.5 font-medium text-foreground"><ActMark act="tool" />{runTitle(run)}</p>}
      <div
        role="progressbar" aria-label={t.progress} aria-valuemin={0} aria-valuemax={100} aria-valuenow={pct ?? undefined}
        className="h-1.5 overflow-hidden rounded-full bg-muted"
      >
        <div className={pct === null ? "h-full w-1/3 bg-primary motion-safe:animate-pulse" : "h-full bg-primary transition-[width] motion-reduce:transition-none"} style={pct === null ? undefined : { width: `${pct}%` }} />
      </div>
      <p role="status" className="text-muted-foreground">{phaseText(run)}</p>
    </div>
  );
}

/** What the Update area shows, from the check and the run; null when there is nothing to say. `showReason` explains a disabled update. */
export function UpdatePanel({ view, store, showReason, onStart, onDismiss }: { view: PageUpdate | undefined; store: UpdateStore; showReason?: boolean; onStart: () => void; onDismiss: () => void }) {
  const { run } = store;
  if (store.watching && run && !isFinal(run)) return <UpdateProgress run={run} />;
  const note = store.watching && run ? finalNote(run) : null;
  if (note) return <NoticeBar tone={note.tone} onClose={onDismiss}>{note.text}</NoticeBar>;
  if (store.error) return <NoticeBar tone="danger" onClose={onDismiss}>{store.error}</NoticeBar>;
  if (!view?.newer || !view.latest) return null;
  if (view.install && !view.install.ok) return showReason ? <p className="text-sm text-muted-foreground">{view.install.why ?? SAY().cannot}</p> : null;
  if (!offerOf(view)) return null;
  const ahead = preparedText(view);
  const button = <UpdateButton latest={view.latest} openShells={store.openShells} busy={store.starting} onStart={onStart} />;
  return ahead ? <div className="flex flex-col items-start gap-1">{button}<p role="status" className="break-words text-xs text-muted-foreground">{view.prepared?.state === "downloading" && <ActMark act="tool" className="mr-1.5 align-middle" />}{ahead}</p></div> : button;
}

/** The check (asked again while a release downloads or waits) and the shared run store. */
export function useUpdate(refresh = 0) {
  const store = useUpdateStore();
  const [tick, setTick] = useState(0);
  const view = useApi<PageUpdate>(UPDATE_CHECK_PATH, {}, tick + refresh).data;
  const poll = view?.prepared?.state === "downloading" ? DOWNLOADING_POLL_MS : view?.newer ? WAITING_POLL_MS : null;
  useEffect(() => {
    if (poll === null) return;
    const timer = setInterval(() => setTick((n) => n + 1), poll);
    return () => clearInterval(timer);
  }, [poll]);
  return { view, store };
}

/** The Update area (drawer footer, Settings › About). */
export function UpdateCard({ showReason }: { showReason?: boolean }) {
  const { view, store } = useUpdate();
  return <UpdatePanel view={view} store={store} showReason={showReason} onStart={() => void beginUpdate()} onDismiss={dismissUpdate} />;
}

/** What the status bar's update button reads; null when there is nothing to offer or report. */
export function chipText(view: PageUpdate | undefined, store: UpdateStore): string | null {
  const { run } = store;
  const t = SAY();
  if (store.watching && run && !isFinal(run)) {
    const pct = percent(run);
    return pct === null ? runTitle(run) : `${runTitle(run)} · ${pct}%`;
  }
  const note = store.watching && run ? finalNote(run) : null;
  if (note) return note.text;
  if (store.error) return store.error;
  return view?.latest && offerOf(view) && view.install?.ok !== false ? t.updateTo(view.latest) : null;
}

/**
 * Closes the chip's panel once, when a run confirmed in this page gets under way, so it stops covering the message box's send button.
 * The focus goes to the chip only if the panel had it; the confirmed button is gone by now, which leaves it on the body.
 */
function useCloseOnStart({ starting, watching, run }: UpdateStore, content: RefObject<HTMLElement | null>, chip: RefObject<HTMLElement | null>) {
  const confirmed = useRef(false);
  const running = watching && !!run && !isFinal(run);
  useEffect(() => {
    if (starting) { confirmed.current = true; return; }
    if (!confirmed.current) return;
    confirmed.current = false;
    const panel = content.current?.closest<HTMLElement>("[popover]");
    if (!running || !panel?.matches(":popover-open")) return;
    const active = document.activeElement;
    const held = !active || active === document.body || panel.contains(active);
    panel.hidePopover();
    if (held) chip.current?.focus();
  }, [starting, running]);
}

/** The status bar's update: shown only when there is one; a click opens the Update area above it. */
export function UpdateChip() {
  const { view, store } = useUpdate();
  const content = useRef<HTMLDivElement>(null);
  const chip = useRef<HTMLButtonElement>(null);
  useCloseOnStart(store, content, chip);
  const text = chipText(view, store);
  if (!text) return null;
  return (
    <Popover label={SAY().update} align="end" trigger={(p) => (
      <Tooltip side="top" className="h-full min-w-0" content={text} suppressed={p["aria-expanded"]}>
        <button ref={chip} type="button" {...p} className="status-item max-w-64 aria-expanded:bg-surface-hover">
          <Download aria-hidden className="size-3.5 flex-none" />
          <span className="truncate">{text}</span>
        </button>
      </Tooltip>
    )}>
      <div ref={content} className="w-72 max-w-full p-3">
        <UpdatePanel view={view} store={store} onStart={() => void beginUpdate()} onDismiss={dismissUpdate} />
      </div>
    </Popover>
  );
}
