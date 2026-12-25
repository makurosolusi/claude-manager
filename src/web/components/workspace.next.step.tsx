import { useEffect, useState } from "react";
import { X } from "lucide-react";
import type { Board } from "../../board/board.types.ts";
import type { Draft } from "@/components/request.similar.tsx";
import { Button, buttonVariants } from "@/components/ui/button.tsx";
import { useTaskHref } from "@/components/work.board.tsx";
import { FOCUS } from "@/components/workspace.header.tsx";
import { cn } from "@/lib/cn.ts";
import { dismissedKeys } from "@/lib/dismissed.ts";
import { useWidgetShown } from "@/lib/dock.running.ts";
import { useManagerRows } from "@/lib/managers.list.store.ts";
import { chatIsOpen, jumpToNeed } from "@/lib/needs.jump.ts";
import { useNeeds } from "@/lib/needs.store.ts";
import { nextStep, type NextStep } from "@/lib/next.step.ts";
import { useInbox } from "@/lib/use.managers.ts";
import { words } from "../../lang/lang.ts";
import { taskText } from "@/lib/workspace.team.ts";

/** Steps he waved away. */
const dismissed = dismissedKeys("page", "next-step");

interface Props {
  chat: string;
  draft: Draft;
  board: Pick<Board, "steps"> | null;
  live: boolean;
  /** The Overview stands open beside the chat. */
  overview: boolean;
  /** Another line over the box has the word, or nothing can be done here. */
  quiet: boolean;
  hidePaths?: boolean;
  /** Puts words in the message box; he sends them. */
  onWrite: (text: string) => void;
}

const SAY = words(
  { group: "Next step", more: (n: number) => ` and ${n} more`, puts: "Puts the words in the message box. You send them.", dismiss: "Dismiss" },
  { group: "Langkah berikutnya", more: (n) => ` dan ${n} lagi`, puts: "Menaruh kalimatnya di kotak pesan. Anda yang mengirim.", dismiss: "Tutup" },
);

/** At most one line over the message box: the one next step, while the box is empty. */
export function NextStepLine({ chat, draft, board, live, overview, quiet, hidePaths, onWrite }: Props) {
  const needs = useNeeds();
  const chats = useManagerRows() ?? [];
  const { approvals, requests } = useInbox();
  const taskHref = useTaskHref();
  const needsShown = useWidgetShown("needs", overview);
  // Not known to be empty until the box says so: the line never flashes over a kept draft.
  const [empty, setEmpty] = useState(() => draft.text !== null && !draft.text.trim());
  const [, redraw] = useState(0);
  useEffect(() => draft.listen((text) => setEmpty(!text.trim())), [draft]);
  const step = quiet || !empty ? null : nextStep({ chat, needs, needsShown, live, board, rows: { chats, approvals, requests, taskHref } });
  if (!step || dismissed.has(`${chat}:${step.key}`)) return null;
  return <StepLine step={{ ...step, title: taskText(step.title, hidePaths) }} onWrite={onWrite} onDismiss={() => { dismissed.add(`${chat}:${step.key}`); redraw((n) => n + 1); }} />;
}

export function StepLine({ step: s, onWrite, onDismiss }: { step: NextStep; onWrite: (text: string) => void; onDismiss: () => void }) {
  const { act } = s;
  const t = SAY();
  return (
    <div role="group" aria-label={t.group}className="flex min-w-0 items-center gap-1.5 px-2 text-xs text-muted-foreground">
      <p className="min-w-0 flex-1 truncate" title={s.title}>{s.head} <span className="text-foreground">{s.title}</span>{s.more > 0 && t.more(s.more)}</p>
      {act.kind === "write"
        ? <Button type="button" size="xs" variant="outline" className="flex-none max-sm:h-11" title={t.puts}onClick={() => onWrite(act.text)}>{s.label}</Button>
        : <a href={act.href} aria-label={`${s.label}: ${s.title}`} className={cn(buttonVariants({ size: "xs", variant: "outline" }), "flex-none max-sm:h-11")}
            onClick={(e) => { if (!act.jump) return; if (chatIsOpen(location.hash, act.jump.managerId)) e.preventDefault(); jumpToNeed(act.jump); }}>{s.label}</a>}
      <button type="button" aria-label={t.dismiss}onClick={onDismiss} className={`inline-flex size-6 flex-none items-center justify-center rounded hover:bg-accent max-sm:size-11 ${FOCUS}`}><X aria-hidden className="size-3.5" /></button>
    </div>
  );
}
