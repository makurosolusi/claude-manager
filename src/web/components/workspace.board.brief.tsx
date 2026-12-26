import { StateBadge } from "@/components/state.badge.tsx";
import { STATUS_LOOK } from "@/components/workspace.board.card.tsx";
import { Button } from "@/components/ui/button.tsx";
import { fmtInt, fmtRelative } from "@/lib/format.ts";
import { sayOf } from "@/lib/host.say.ts";
import type { BoardAct, boardBrief } from "@/lib/workspace.board.status.ts";
import { words } from "../../lang/lang.ts";

const SAY = words(
  {
    working: (n: number) => `${n} ${n === 1 ? "is" : "are"} working`, waits: (n: number) => `${n} ${n === 1 ? "waits" : "wait"} for you`, ready: (n: number) => `${n} ${n === 1 ? "is" : "are"} ready to check`,
    nothing: "Nothing waits for you.", lastUsed: (name: string, ago: string) => `Last used: ${name}, ${ago}`,
    act: { answer: "Answer", allow: "Allow or deny", check: "Check", open: "Open" },
  },
  {
    working: (n) => `${fmtInt(n)} sedang bekerja`, waits: (n) => `${fmtInt(n)} menunggu Anda`, ready: (n) => `${fmtInt(n)} siap dicek`,
    nothing: "Tidak ada yang menunggu Anda.", lastUsed: (name, ago) => `Terakhir dipakai: ${name}, ${ago}`,
    act: { answer: "Jawab", allow: "Izinkan atau tolak", check: "Cek", open: "Buka" },
  },
);

/** "2 are working, 1 waits for you." Counts of zero are left out; with nothing waiting that is said on its own. */
export function briefSentence({ working, needs, ready }: { working: number; needs: number; ready: number }): string {
  const t = SAY();
  const counts = [working > 0 && t.working(working), needs > 0 && t.waits(needs), ready > 0 && t.ready(ready)].filter(Boolean).join(", ");
  return [counts && `${counts}.`, needs === 0 && t.nothing].filter(Boolean).join(" ");
}

/** The sentence on top of the board, with the first thing to open. */
export function BoardBrief({ brief, now, onOpen, onAct }: { brief: ReturnType<typeof boardBrief>; now: number; onOpen: (project: string) => void; onAct: (act: BoardAct) => void }) {
  const t = SAY();
  const { first } = brief;
  const look = STATUS_LOOK[first?.status ?? "quiet"];
  const name = first?.node.root.name ?? "";
  const subject = first?.act?.need ? sayOf(first.act.need).title : name;
  const idle = first?.status === "quiet";
  return (
    <div data-board-brief="" className="flex flex-none flex-wrap items-center gap-x-4 gap-y-2 rounded-xl bg-card px-4 py-3">
      <StateBadge tone={look.tone} Icon={look.Icon} motion={look.motion} />
      <div className="flex min-w-48 flex-1 flex-col">
        <p className="text-base font-medium leading-6">{briefSentence(brief)}</p>
        {first && idle && first.at && <p className="text-xs text-muted-foreground">{t.lastUsed(name, fmtRelative(first.at, now))}</p>}
      </div>
      {first && (
        <Button type="button" variant={first.act ? "default" : "outline"} onClick={() => (first.act ? onAct(first.act) : onOpen(first.node.root.id))} className="min-w-0 max-w-full max-sm:w-full sm:max-w-80">
          <span className="truncate">{first.act ? `${t.act[first.act.kind]}: ${subject}` : idle ? t.act.open : `${t.act.open}: ${name}`}</span>
        </Button>
      )}
    </div>
  );
}
