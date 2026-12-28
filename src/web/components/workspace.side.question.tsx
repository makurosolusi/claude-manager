import { useEffect, useRef } from "react";
import { MessageCircleQuestion, X } from "lucide-react";
import { Button } from "@/components/ui/button.tsx";
import { pickNeed } from "@/lib/companion.focus.ts";
import { takeEscape } from "@/lib/escape.ts";
import { fmtUsd } from "@/lib/format.ts";
import type { Aside } from "@/lib/side.question.ts";
import { taskText } from "@/lib/workspace.team.ts";
import { words } from "../../lang/lang.ts";

const SAY = words(
  {
    region: "Side answer", note: "Side answer. Your manager does not see this.", cost: (usd: string) => ` Cost ${usd}.`, close: "Close side answer", reading: "Reading the chat…", retry: "Try again",
    about: (title: string) => `About: ${title}`, more: "Ask more", last: (q: string, a: string) => `My last question: “${q}” Your answer: “${a}”`,
  },
  {
    region: "Jawaban samping", note: "Jawaban samping. Manager tidak melihatnya.", cost: (usd) => ` Biaya ${usd}.`, close: "Tutup jawaban samping", reading: "Membaca chat…", retry: "Coba lagi",
    about: (title) => `Tentang: ${title}`, more: "Tanya lagi", last: (q, a) => `Pertanyaan saya sebelumnya: “${q}” Jawaban Anda: “${a}”`,
  },
);

/** As much of an answer as goes with the next question, so what waits and his words still fit beside it. */
const LAST_ANSWER_MAX = 600;
const cut = (s: string): string => (s.length > LAST_ANSWER_MAX ? `${s.slice(0, LAST_ANSWER_MAX - 1)}…` : s);

interface Props {
  aside: Aside;
  chat: string;
  /** Puts him in the chat's message box. */
  onWrite: () => void;
  onClose: () => void;
  onRetry: () => void;
}

/** The panel over the message box with the answer to a side question. It is no part of the chat; Esc or the X closes it (and ends a run). */
export function SideQuestion({ aside: a, chat, onWrite, onClose, onRetry }: Props) {
  const close = useRef(onClose);
  close.current = onClose;
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => { if (takeEscape(e)) close.current(); };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);
  // On a phone the notes over the box scroll, so the panel can land below what is seen. Once per change of the question or its answer:
  // after that he may scroll up.
  const section = useRef<HTMLElement>(null);
  const show = () => section.current?.scrollIntoView?.({ block: "nearest" });
  useEffect(() => { show(); }, [a]);
  const t = SAY();
  const { about, answer } = a;
  const title = about && taskText(about.title, undefined);
  return (
    <section ref={section} aria-label={t.region} className="flex flex-col gap-2 rounded-xl bg-foreground/[0.04] px-3 py-2 text-sm">
      <header className="flex items-center gap-2 text-xs text-muted-foreground">
        <MessageCircleQuestion aria-hidden className="size-4 shrink-0" />
        <span className="min-w-0 flex-1">{t.note}{a.costUsd !== undefined && t.cost(fmtUsd(a.costUsd))}</span>
        <button type="button" aria-label={t.close}onClick={onClose} className="inline-flex size-8 shrink-0 items-center justify-center rounded-md outline-hidden hover:bg-accent hover:text-accent-foreground focus-visible:outline-2 focus-visible:outline-solid focus-visible:outline-ring max-sm:size-11"><X aria-hidden className="size-4" /></button>
      </header>
      {title !== undefined && <p title={title} className="line-clamp-2 text-xs text-muted-foreground [overflow-wrap:anywhere] sm:line-clamp-1">{t.about(title)}</p>}
      <div className="flex max-h-60 flex-col gap-1.5 overflow-y-auto overscroll-contain" tabIndex={0}>
        <p className="font-medium [overflow-wrap:anywhere]">{a.question}</p>
        {answer !== undefined ? <p role="status" className="whitespace-pre-wrap [overflow-wrap:anywhere]">{answer}</p>
          : a.error !== undefined ? <p role="alert" className="text-tone-danger-fg">{a.error}</p>
          : <p role="status" className="text-muted-foreground">{t.reading}</p>}
      </div>
      {a.error !== undefined && <Button type="button" size="sm" variant="outline" onClick={onRetry} className="self-start max-sm:min-h-11">{t.retry}</Button>}
      {about && answer !== undefined && <Button type="button" size="sm" variant="outline" onClick={() => { pickNeed({ ...about, last: t.last(a.question, cut(answer)) }, chat); onWrite(); requestAnimationFrame(show); /* the box grew, the notes shrank */ }} className="self-start max-sm:min-h-11">{t.more}</Button>}
    </section>
  );
}
