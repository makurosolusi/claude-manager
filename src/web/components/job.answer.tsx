import { useEffect, useId, useRef, useState } from "react";
import { CircleAlert, Send, TriangleAlert, type LucideIcon } from "lucide-react";
import { CopyButton } from "@/components/agent.copy.tsx";
import { ToneBadge } from "@/components/tone.badge.tsx";
import { Button } from "@/components/ui/button.tsx";
import { linkify } from "@/lib/chat.links.ts";
import { cn } from "@/lib/cn.ts";
import type { ToneKey } from "@/lib/color.tokens.ts";
import { words } from "../../lang/lang.ts";
import type { RunSent } from "../../jobs/job.types.ts";

// A run's full answer and whether it was sent; loaded only when a run has one (RunResult in job.history.tsx).

const SAY = words(
  { showAll: "Show all", less: "Show less", copy: "Copy result", sent: { queued: "Sent to Telegram", off: "Not sent: Telegram is not linked yet", refused: "Not sent" } },
  { showAll: "Tampilkan semua", less: "Tampilkan lebih sedikit", copy: "Salin hasil", sent: { queued: "Terkirim ke Telegram", off: "Tidak terkirim: Telegram belum terhubung", refused: "Tidak terkirim" } },
);

const SENT: Record<RunSent, { icon: LucideIcon; tone: ToneKey }> = {
  queued: { icon: Send, tone: "success" }, off: { icon: TriangleAlert, tone: "warning" }, refused: { icon: CircleAlert, tone: "warning" },
};

/** Characters a narrow screen shows in two lines: a longer text gets Show all before it is measured. */
const TWO_LINES = 80;

/** Two lines until Show all, line breaks kept, http(s) addresses as links, with Copy. Text only, never markup. */
function Answer({ text }: { text: string }) {
  const [open, setOpen] = useState(false);
  const [cut, setCut] = useState(text.length > TWO_LINES || text.split("\n").length > 2);
  const box = useRef<HTMLDivElement>(null);
  const id = useId();
  useEffect(() => {
    const el = box.current;
    if (el && !open) setCut(el.scrollHeight > el.clientHeight + 1);
  }, [text, open]);
  return (
    <div className="flex min-w-0 flex-col items-start">
      <div ref={box} id={id} data-answer className={cn("max-w-full whitespace-pre-wrap [overflow-wrap:anywhere]", !open && "line-clamp-2")}>
        {linkify(text).map((p, i) => (p.kind === "text" ? p.text : <a key={i} href={p.url} target="_blank" rel="noopener noreferrer" className="break-all underline underline-offset-2">{p.label}</a>))}
      </div>
      <span className="flex flex-wrap items-center gap-1">
        {(cut || open) && <Button size="xs" variant="ghost" aria-expanded={open} aria-controls={id} className="max-sm:min-h-11" onClick={() => setOpen((o) => !o)}>{open ? SAY().less : SAY().showAll}</Button>}
        <CopyButton text={text} label={SAY().copy} withLabel />
      </span>
    </div>
  );
}

/** A run's answer (else its summary) and, when it was to be sent, whether it was. */
export function RunResultView({ text, sent, summary }: { text?: string; sent?: RunSent; summary: string }) {
  return (
    <div className="flex min-w-0 flex-col items-start gap-1">
      {text ? <Answer text={text} /> : <span title={summary} className="line-clamp-3 break-words">{summary}</span>}
      {sent && <ToneBadge tone={SENT[sent].tone} icon={SENT[sent].icon} wrap>{SAY().sent[sent]}</ToneBadge>}
    </div>
  );
}
