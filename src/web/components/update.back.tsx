import { useState } from "react";
import { ExternalLink } from "lucide-react";
import { words } from "../../lang/lang.ts";
import type { HeldBackWhy } from "../../update/update.offer.types.ts";
import { ConfirmDialog } from "@/components/confirm.dialog.tsx";
import { dashboardShellsText } from "@/components/shell.system.tsx";
import { useUpdate } from "@/components/update.card.tsx";
import { Button } from "@/components/ui/button.tsx";
import { useWriteMode } from "@/lib/agent.write.ts";
import { useDashboardPlace } from "@/lib/remote.only.ts";
import { beginUpdate, isFinal, type PageUpdate, type UpdateStore } from "@/lib/update.client.ts";
import { mayUpdateHere } from "@/lib/update.dialog.ts";

const LINK = "inline-flex min-h-11 items-center gap-1 rounded-sm text-sm font-medium text-foreground underline underline-offset-4 outline-hidden focus-visible:outline-2 focus-visible:outline-solid focus-visible:outline-ring sm:min-h-0";

const SAY = words(
  {
    notes: "Release notes",
    previous: (v: string) => `Previous version: ${v}`, goBack: (v: string) => `Go back to ${v}`, ask: (v: string) => `Go back to ${v}?`,
    askBody: (from: string) => `Your chats keep running and your settings stay. The page reloads once. ${from} is not offered here again.`,
    failed: (v: string) => `${v} is skipped because it did not work on this computer. The next version is offered by itself.`,
    left: (v: string) => `${v} is skipped because you went back from it. The next version is offered by itself.`,
    anyway: (v: string) => `Install ${v} anyway`,
  },
  {
    notes: "Catatan rilis",
    previous: (v) => `Versi sebelumnya: ${v}`, goBack: (v) => `Kembali ke ${v}`, ask: (v) => `Kembali ke ${v}?`,
    askBody: (from) => `Chat Anda tetap berjalan dan pengaturan tidak berubah. Halaman dimuat ulang sekali. ${from} tidak ditawarkan lagi di sini.`,
    failed: (v) => `${v} dilewati karena tidak berjalan di komputer ini. Versi berikutnya ditawarkan otomatis.`,
    left: (v) => `${v} dilewati karena Anda kembali dari versi itu. Versi berikutnya ditawarkan otomatis.`,
    anyway: (v) => `Tetap pasang ${v}`,
  },
);

export const heldBackText = (held: { version: string; why: HeldBackWhy }): string => SAY()[held.why](held.version);

export function ReleaseNotes({ url }: { url: string }) {
  return <a href={url} target="_blank" rel="noreferrer" className={LINK}>{SAY().notes}<ExternalLink aria-hidden className="size-3.5" /></a>;
}

/** The one question before going back. */
export function GoBackConfirm({ open, to, from, openShells, onClose }: { open: boolean; to: string; from: string; openShells: number; onClose: () => void }) {
  const t = SAY();
  return (
    <ConfirmDialog
      open={open}
      title={t.ask(to)}
      body={openShells > 0 ? `${t.askBody(from)} ${dashboardShellsText(openShells)}` : t.askBody(from)}
      confirmLabel={t.goBack(to)}
      onConfirm={() => { onClose(); void beginUpdate({ to: "previous" }); }}
      onCancel={onClose}
    />
  );
}

/** Settings > About: the version held back here, and the one this computer can go back to. */
export function UpdateBackView({ view, store, mayAct }: { view: PageUpdate | undefined; store: UpdateStore; mayAct: boolean }) {
  const [asking, setAsking] = useState(false);
  const t = SAY();
  if (!view) return null;
  const can = mayAct && view.install?.ok !== false;
  const busy = store.starting || (!!store.run && !isFinal(store.run) && store.watching);
  const { heldBack, previous } = view;
  if (!heldBack && !(previous && can)) return null;
  return (
    <div className="flex flex-col items-start gap-2 font-sans text-sm">
      {heldBack && (
        <div className="flex flex-wrap items-baseline gap-x-2">
          <p className="min-w-0 break-words text-muted-foreground">{heldBackText(heldBack)}</p>
          {/* A held-back latest has no "is available" line, so its notes are linked here. */}
          {heldBack.version === view.latest && view.url && <ReleaseNotes url={view.url} />}
        </div>
      )}
      {previous && can && (
        <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
          <span>{t.previous(previous.version)}</span>
          <Button type="button" variant="outline" size="sm" disabled={busy} onClick={() => setAsking(true)} className="max-sm:min-h-11">{t.goBack(previous.version)}</Button>
          <GoBackConfirm open={asking} to={previous.version} from={view.current} openShells={store.openShells} onClose={() => setAsking(false)} />
        </div>
      )}
      {/* Only the latest can be installed, so a held-back version that is older gets no button. */}
      {heldBack && heldBack.version === view.latest && can && (
        <Button type="button" variant="ghost" size="sm" disabled={busy} onClick={() => void beginUpdate({ again: true })} className="-ml-3 underline underline-offset-4 max-sm:min-h-11">{t.anyway(heldBack.version)}</Button>
      )}
    </div>
  );
}

export function UpdateBack() {
  const { view, store } = useUpdate();
  const place = useDashboardPlace();
  const write = useWriteMode();
  return <UpdateBackView view={view} store={store} mayAct={mayUpdateHere(place, write)} />;
}
