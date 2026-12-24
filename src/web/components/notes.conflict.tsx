import { Button } from "@/components/ui/button.tsx";
import { words } from "../../lang/lang.ts";

const SAY = words(
  { changed: "This note changed while you were editing.", paused: "Autosave is paused until you choose.", latest: "Load the latest", mine: "Keep mine" },
  { changed: "Catatan ini berubah saat Anda menyunting.", paused: "Simpan otomatis dijeda sampai Anda memilih.", latest: "Muat yang terbaru", mine: "Pakai punya saya" },
);

/** Shown when a save got a 409: the note changed (another tab, a manager, a task ticking its box) since you opened it. Autosave is paused. */
export function NoteConflictBanner({ busy, onUseDisk, onKeepMine }: { busy: boolean; onUseDisk: () => void; onKeepMine: () => void }) {
  const t = SAY();
  return (
    <div role="alert" className="flex flex-wrap items-center gap-x-3 gap-y-2 rounded-lg border border-tone-warning-border bg-tone-warning-bg px-3 py-2 text-sm text-tone-warning-fg">
      <span className="min-w-0 flex-[1_1_100%] [overflow-wrap:anywhere] md:flex-1">
        <strong className="font-medium">{t.changed}</strong> {t.paused}
      </span>
      <Button size="sm" variant="outline" disabled={busy} onClick={onUseDisk}>{t.latest}</Button>
      <Button size="sm" variant="outline" disabled={busy} onClick={onKeepMine}>{t.mine}</Button>
    </div>
  );
}
