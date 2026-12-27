import { CircleHelp, Coins, TriangleAlert, X } from "lucide-react";
import { Mark } from "@/components/workspace.dock.marks.tsx";
import { useState } from "react";
import type { Cause } from "../../supervise/token.watch.ts";
import { TAP, TAP_SPACE } from "@/components/card.actions.tsx";
import { Button } from "@/components/ui/button.tsx";
import { useWriteStatus } from "@/lib/agent.write.ts";
import { getJson } from "@/lib/api.client.ts";
import { call } from "@/lib/managers.client.ts";
import { COULDNT, failOf, useDockRead } from "@/lib/workspace.dock.read.ts";
import { words } from "../../lang/lang.ts";

// One calm line at the top of the Overview while the app saves tokens by itself (server/token.saver.api.ts). Nothing is asked:
// Undo ends the saving of that day, x only hides the line in this browser.

const SAVER_PATH = "/api/habits/saver";
const SAVER_POLL_MS = 5 * 60_000;
const HIDDEN_KEY = "cm.token-saver.hidden";

export interface Saver { day: string; cause: Cause; times: number | null }

const SAY = words(
  {
    used: (times: number | null) => (times ? `Token use was ${times}x the usual.` : "Token use was unusually high."),
    saving: "Helpers use the cheaper model until midnight.",
    why: (cause: string) => `Cause: ${cause}.`,
    causes: { context: "long chats", rewritten: "whole chat read again after pauses", expensive: "expensive model", helpers: "many helpers" },
    undo: "Undo", hide: "Hide this line", region: "Token saving", end: "undo the saving",
  },
  {
    used: (times) => (times ? `Pemakaian token ${times}x dari biasanya.` : "Pemakaian token jauh di atas biasanya."),
    saving: "Helper memakai model lebih hemat sampai tengah malam.",
    why: (cause) => `Penyebab: ${cause}.`,
    causes: { context: "obrolan yang panjang", rewritten: "seluruh obrolan dibaca ulang setelah jeda", expensive: "model yang mahal", helpers: "banyak helper" },
    undo: "Batalkan", hide: "Sembunyikan baris ini", region: "Penghematan token", end: "membatalkan penghematan",
  },
);

export function tokenSaverWords(s: Saver): { text: string; why: string } {
  const t = SAY();
  return { text: `${t.used(s.times)} ${t.saving}`, why: t.why(t.causes[s.cause]) };
}

interface ViewProps { saver: Saver; open: boolean; busy: boolean; problem: string | null; onWhy: () => void; onUndo: () => void; onClose: () => void }

/** `data-drive`: a manager that drives the page may not end the saving. */
export function TokenSaverView({ saver, open, busy, problem, onWhy, onUndo, onClose }: ViewProps) {
  const { text, why } = tokenSaverWords(saver);
  const t = SAY();
  return (
    <section aria-label={t.region} data-drive="owner" className="flex min-w-0 flex-col gap-1.5 px-1">
      <div className="flex min-w-0 items-start gap-1 max-sm:gap-2.5 pointer-coarse:gap-2.5">
        <button type="button" title={why} aria-expanded={open} onClick={onWhy} className="min-w-0 flex-1 text-left text-xs break-words text-muted-foreground max-sm:min-h-11"><Mark icon={Coins} />{text}</button>
        <Button type="button" size="icon-xs" variant="ghost" className={TAP} aria-label={t.hide} onClick={onClose}><X aria-hidden /></Button>
      </div>
      {open && <p className="text-xs break-words text-muted-foreground"><Mark icon={CircleHelp} />{why}</p>}
      <div className={TAP_SPACE}>
        <Button type="button" size="xs" variant="outline" className={TAP} disabled={busy} onClick={onUndo}>{t.undo}</Button>
      </div>
      {problem && <p role="alert" className="text-xs break-words text-tone-danger-fg"><Mark icon={TriangleAlert} />{problem}</p>}
    </section>
  );
}

const readHidden = (): string => {
  try {
    return localStorage.getItem(HIDDEN_KEY) ?? "";
  } catch {
    return ""; // storage blocked: nothing was remembered as hidden
  }
};

/** `root`: the open chat's project folder. */
export function TokenSaverLine({ root }: { root: string | undefined }) {
  const canWrite = useWriteStatus().status === "write";
  const read = useDockRead(() => getJson<{ saver?: Saver | null }>(SAVER_PATH, { project: root! }).then((r) => (r.saver ? { ...r.saver, project: root! } : null)), { on: canWrite && !!root, ms: SAVER_POLL_MS, key: root ?? "", name: "card:saver" });
  const [hidden, setHidden] = useState(readHidden);
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const s = canWrite && !read.fail && read.data?.project === root ? read.data : null;
  const mark = s ? `${s.day}|${s.project}` : "";
  if (!s || hidden === mark) return null;
  const close = () => {
    setHidden(mark);
    try {
      localStorage.setItem(HIDDEN_KEY, mark);
    } catch {
      // storage blocked: hidden for this visit only
    }
  };
  const undo = async () => {
    setBusy(true);
    setProblem(null);
    try {
      await call("POST", `${SAVER_PATH}/undo`, { project: s.project, day: s.day });
      await read.reload();
    } catch (e) {
      setProblem(COULDNT()(SAY().end, failOf(e).message));
    } finally { setBusy(false); }
  };
  return <TokenSaverView saver={s} open={open} busy={busy || read.restored} problem={problem} onWhy={() => setOpen((o) => !o)} onUndo={() => void undo()} onClose={close} />;
}
