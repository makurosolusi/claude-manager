import { useEffect, useRef } from "react";
import { MessageCircleQuestion, X } from "lucide-react";
import { Button } from "@/components/ui/button.tsx";
import { takeEscape } from "@/lib/escape.ts";
import { fmtUsd } from "@/lib/format.ts";
import type { Aside } from "@/lib/side.question.ts";
import { words } from "../../lang/lang.ts";

const SAY = words(
  { region: "Side answer", note: "Side answer. Your manager does not see this.", cost: (usd: string) => ` Cost ${usd}.`, close: "Close side answer", reading: "Reading the chat…", retry: "Try again" },
  { region: "Jawaban samping", note: "Jawaban samping. Manager tidak melihatnya.", cost: (usd) => ` Biaya ${usd}.`, close: "Tutup jawaban samping", reading: "Membaca chat…", retry: "Coba lagi" },
);

/** The panel over the message box with the answer to a side question. It is no part of the chat; Esc or the X closes it (and ends a run). */
export function SideQuestion({ aside: a, onClose, onRetry }: { aside: Aside; onClose: () => void; onRetry: () => void }) {
  const close = useRef(onClose);
  close.current = onClose;
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => { if (takeEscape(e)) close.current(); };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);
  const t = SAY();
  return (
    <section aria-label={t.region}className="flex flex-col gap-2 rounded-xl border border-dashed bg-card px-3 py-2 text-sm">
      <header className="flex items-center gap-2 text-xs text-muted-foreground">
        <MessageCircleQuestion aria-hidden className="size-4 shrink-0" />
        <span className="min-w-0 flex-1">{t.note}{a.costUsd !== undefined && t.cost(fmtUsd(a.costUsd))}</span>
        <button type="button" aria-label={t.close}onClick={onClose} className="inline-flex size-8 shrink-0 items-center justify-center rounded-md outline-hidden hover:bg-accent hover:text-accent-foreground focus-visible:outline-2 focus-visible:outline-solid focus-visible:outline-ring max-sm:size-11"><X aria-hidden className="size-4" /></button>
      </header>
      <div className="flex max-h-60 flex-col gap-1.5 overflow-y-auto overscroll-contain" tabIndex={0}>
        <p className="font-medium [overflow-wrap:anywhere]">{a.question}</p>
        {a.answer !== undefined ? <p role="status" className="whitespace-pre-wrap [overflow-wrap:anywhere]">{a.answer}</p>
          : a.error !== undefined ? <p role="alert" className="text-tone-danger-fg">{a.error}</p>
          : <p role="status" className="text-muted-foreground">{t.reading}</p>}
      </div>
      {a.error !== undefined && <Button type="button" size="sm" variant="outline" onClick={onRetry} className="self-start max-sm:min-h-11">{t.retry}</Button>}
    </section>
  );
}
