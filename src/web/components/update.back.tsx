import { useState } from "react";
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

const SAY = words(
  {
    previous: (v: string) => `Previous version: ${v}`, goBack: (v: string) => `Go back to ${v}`, ask: (v: string) => `Go back to ${v}?`,
    askBody: (from: string) => `Your chats and settings stay. ${from} is not offered here again.`,
    failed: (v: string) => `${v} did not work on this computer. It is not offered here again; the next version will be.`,
    left: (v: string) => `You went back from ${v}. It is not offered here again; the next version will be.`,
    anyway: "Update anyway",
  },
  {
    previous: (v) => `Versi sebelumnya: ${v}`, goBack: (v) => `Kembali ke ${v}`, ask: (v) => `Kembali ke ${v}?`,
    askBody: (from) => `Chat dan pengaturan tetap ada. ${from} tidak ditawarkan lagi di sini.`,
    failed: (v) => `${v} tidak berjalan di komputer ini. Versi itu tidak ditawarkan lagi di sini; versi berikutnya akan ditawarkan.`,
    left: (v) => `Anda kembali dari ${v}. Versi itu tidak ditawarkan lagi di sini; versi berikutnya akan ditawarkan.`,
    anyway: "Tetap perbarui",
  },
);

export const heldBackText = (held: { version: string; why: HeldBackWhy }): string => SAY()[held.why](held.version);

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
        <div className="flex flex-col items-start gap-1">
          <p className="break-words text-muted-foreground">{heldBackText(heldBack)}</p>
          {can && <Button type="button" variant="outline" size="sm" disabled={busy} onClick={() => void beginUpdate({ again: true })} className="max-sm:min-h-11">{t.anyway}</Button>}
        </div>
      )}
      {previous && can && (
        <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
          <span>{t.previous(previous.version)}</span>
          <Button type="button" variant="outline" size="sm" disabled={busy} onClick={() => setAsking(true)} className="max-sm:min-h-11">{t.goBack(previous.version)}</Button>
          <GoBackConfirm open={asking} to={previous.version} from={view.current} openShells={store.openShells} onClose={() => setAsking(false)} />
        </div>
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
