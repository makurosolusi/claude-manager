import { useCallback, useEffect, useMemo, useState, type ReactNode } from "react";
import { ConfirmDialog } from "@/components/confirm.dialog.tsx";
import { NoticeBar } from "@/components/notice.bar.tsx";
import { Button } from "@/components/ui/button.tsx";
import { useApi } from "@/lib/api.client.ts";
import { PendingBody, pendingTitle, type Pending } from "@/components/project.select.confirm.tsx";
import { compressPaths, countCovered, HIDDEN_PATH, hiddenDoneText, hiddenFailure, hideImpact, saveHidden, unhideEntries, type HiddenList } from "@/lib/projects.hidden.ts";
import { displayOf } from "@/lib/projects.tree.ts";
import { words } from "../../lang/lang.ts";

type Op = Pending["op"];
interface FlowNotice { tone: "success" | "danger"; text: string; undo?: { op: Op; entries: string[] }; reload?: boolean }

const NO_ENTRIES: string[] = [];
const entriesText = (n: number) => `${n} invalid ${n === 1 ? "entry" : "entries"}`;
const SAY = words(
  {
    root: "Can't hide \"/\": it would hide every project. Pick the projects or folders to hide instead.", noList: "Couldn't load the hidden list, so nothing changed.",
    undone: "Undone.", undo: "Undo", reload: "Reload", hide: "Hide", unhide: "Unhide", cancel: "Cancel", cleanUp: "Clean up",
    ignored: (n: number, list: string) => `${entriesText(n)} in the hidden list ${n === 1 ? "was" : "were"} ignored (${list}).`,
    cleaned: (n: number) => `Cleaned up ${entriesText(n)}.`,
  },
  {
    root: "\"/\" tidak bisa disembunyikan: semua proyek akan ikut tersembunyi. Pilih proyek atau foldernya saja.", noList: "List tersembunyi gagal dimuat, jadi tidak ada yang diubah.",
    undone: "Dibatalkan.", undo: "Batalkan", reload: "Muat ulang", hide: "Sembunyikan", unhide: "Tampilkan lagi", cancel: "Tidak jadi", cleanUp: "Bersihkan",
    ignored: (n, list) => `${n} isian tidak valid di list tersembunyi diabaikan (${list}).`,
    cleaned: (n) => `${n} isian tidak valid dibersihkan.`,
  },
);

/** Hide / unhide writes for the Projects page: loads the hidden list (etag frozen until Reload), confirms, writes, and offers Undo. `projects` = paths of the rows on screen, used for the counts. */
export function useHiddenFlow({ projects, home, tick, onWritten }: { projects: readonly string[]; home: string | null; tick: number; onWritten: () => void }) {
  const [refetch, setRefetch] = useState(0);
  const { data, error } = useApi<HiddenList>(HIDDEN_PATH, {}, tick + refetch);
  const [etag, setEtag] = useState<string | null>(null);
  const [thaw, setThaw] = useState(false);
  useEffect(() => {
    if (data && (etag === null || (thaw && data.etag !== etag))) { setEtag(data.etag); setThaw(false); }
  }, [data, etag, thaw]);
  const entries = data?.hidden ?? NO_ENTRIES;
  const invalid = data?.invalid ?? NO_ENTRIES;
  const [pending, setPending] = useState<Pending | null>(null);
  const [ack, setAck] = useState(false);
  const [ackMissing, setAckMissing] = useState(false);
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState<FlowNotice | null>(null);
  const close = useCallback(() => setNotice(null), []);

  /** Asks to hide `paths` (compressed here), or to unhide the selected project `paths`; `selected` = the projects the user picked, to spot ones a folder entry drags along. */
  const ask = (op: Op, paths: string[], folders: string[] = [], selected: ReadonlySet<string> = new Set(paths)) => {
    const list = op === "add" ? compressPaths(paths) : unhideEntries(paths, entries);
    if (!list.length) return;
    if (list.includes("/")) { setNotice({ tone: "danger", text: SAY().root }); return; }
    const vias = op === "remove" ? list.filter((e) => !paths.includes(e)).map((e) => displayOf(e, home)) : [];
    const impact = op === "add" ? hideImpact(projects, list, selected, home) : { extras: [], via: [], broad: null };
    setAck(false); setAckMissing(false);
    setPending({ op, entries: list, count: countCovered(projects, list), folders, vias, extras: impact.extras, extraVia: impact.via, broad: impact.broad });
  };

  /** Writes the change; `doneText` replaces the default "Hid N projects." notice (and its Undo). */
  const write = async (op: Op, list: string[], count: number, doneText?: string) => {
    if (!etag) { setNotice({ tone: "danger", text: SAY().noList, reload: true }); setPending(null); return; }
    setBusy(true);
    try {
      const res = await saveHidden(op === "add" ? { add: list } : { remove: list }, etag);
      setEtag(res.etag);
      setNotice(doneText ? { tone: "success", text: doneText } : { tone: "success", text: hiddenDoneText(op, count), undo: { op, entries: list } });
      setRefetch((n) => n + 1);
      onWritten();
    } catch (err) {
      setNotice({ tone: "danger", ...hiddenFailure(err) });
    } finally {
      setBusy(false);
      setPending(null);
    }
  };
  const reload = () => { setThaw(true); setRefetch((n) => n + 1); setNotice(null); onWritten(); };

  // Memoized so the bar's auto-dismiss timer is not re-armed by unrelated renders (live refresh, clock ticks).
  const noticeEl: ReactNode = useMemo(() => notice && (
    <NoticeBar tone={notice.tone} onClose={close}>
      <span className="inline-flex flex-wrap items-center gap-2">
        {notice.text}
        {notice.undo && (
          <Button size="xs" variant="outline" disabled={busy} onClick={() => write(notice.undo!.op === "add" ? "remove" : "add", notice.undo!.entries, 0, SAY().undone)}>{SAY().undo}</Button>
        )}
        {notice.reload && <Button size="xs" variant="outline" onClick={reload}>{SAY().reload}</Button>}
      </span>
    </NoticeBar>
  ), [notice, busy, etag]);

  const p = pending;
  const confirm = () => {
    if (!p) return;
    if (p.broad && !ack) { setAckMissing(true); return; } // hiding $HOME needs the explicit "I understand"
    void write(p.op, p.entries, p.count);
  };
  const dialog = (
    <ConfirmDialog
      open={!!p}
      title={p ? pendingTitle(p) : ""}
      body={p && <PendingBody p={p} home={home} ack={ack} ackMissing={ackMissing} onAck={(v) => { setAck(v); setAckMissing(false); }} />}
      confirmLabel={p?.op === "remove" ? SAY().unhide : SAY().hide}
      cancelLabel={SAY().cancel}
      busy={busy}
      onConfirm={confirm}
      onCancel={() => setPending(null)}
    />
  );
  const cleanup = invalid.length > 0 && (
    <div role="status" className="flex flex-wrap items-center gap-2 rounded-md bg-card px-3 py-2 text-sm text-muted-foreground">
      {SAY().ignored(invalid.length, `${invalid.slice(0, 3).join(", ")}${invalid.length > 3 ? ", …" : ""}`)}
      <Button size="xs" variant="outline" disabled={busy || !etag} onClick={() => write("remove", invalid, 0, SAY().cleaned(invalid.length))}>{SAY().cleanUp}</Button>
    </div>
  );
  return { ask, entries, ready: etag !== null, loadError: error, dialog, notice: <>{cleanup}{noticeEl}</> };
}
