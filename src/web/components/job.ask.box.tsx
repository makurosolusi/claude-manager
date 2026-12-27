import { useEffect, type KeyboardEvent } from "react";
import { ArrowUp, CircleAlert } from "lucide-react";
import { ActMark } from "@/components/act.mark.tsx";
import { INPUT } from "@/components/job.field.tsx";
import { Button } from "@/components/ui/button.tsx";
import { touchScreen } from "@/lib/first.field.ts";
import { cn } from "@/lib/cn.ts";
import { canRead } from "@/lib/job.ask.ts";
import { EMPTY_FORM, validateForm } from "@/lib/job.form.model.ts";
import { words } from "../../lang/lang.ts";
import { BRIEF_MAX } from "../../jobs/job.limits.ts";

const SAY = words(
  {
    label: "What do you want, and when?", placeholder: "Every morning, find the 5 newest AI news and send them to my Telegram", read: "Read this sentence", reading: "Reading your sentence…",
    examples: ["Every morning find the 5 newest AI news and send them to my Telegram", "Remind me every Friday at 16:00 to write the weekly report", "Every Monday at 08:00 tell me what is still open in my projects"] as readonly string[],
  },
  {
    label: "Apa yang Anda mau, dan kapan?", placeholder: "Setiap pagi cari 5 berita terbaru tentang AI lalu kirim ke Telegram", read: "Baca kalimat ini", reading: "Membaca kalimat Anda…",
    examples: ["Setiap pagi cari 5 berita terbaru tentang AI lalu kirim ke telegram", "Ingatkan saya tiap Jumat jam 16.00 untuk menulis laporan mingguan", "Setiap Senin jam 08.00 beri tahu apa yang masih terbuka di proyek saya"],
  },
);

/** The one text box: Enter reads, Shift+Enter is a new line; three examples while it is empty. */
export function AskBox({ id = "job-sentence", text, reading, onText, onRead }: { id?: string; text: string; reading: boolean; onText: (t: string) => void; onRead: (t: string) => void }) {
  const t = SAY();
  const long = text.trim().length > BRIEF_MAX ? validateForm({ ...EMPTY_FORM, brief: text }).brief : undefined;
  // A frame later: the sheet, opening, focuses its first button. Not on a touch screen.
  useEffect(() => {
    if (touchScreen()) return;
    const f = requestAnimationFrame(() => {
      const el = document.getElementById(id) as HTMLTextAreaElement | null;
      el?.focus();
      el?.setSelectionRange(el.value.length, el.value.length); // a sentence already there is typed on from its end
    });
    return () => cancelAnimationFrame(f);
  }, [id]);
  const onKey = (e: KeyboardEvent) => {
    if (e.key !== "Enter" || e.shiftKey || e.nativeEvent.isComposing) return;
    e.preventDefault();
    if (canRead(text)) onRead(text);
  };
  return (
    <div className="flex flex-col gap-2">
      <label htmlFor={id} className="text-sm font-medium">{t.label}</label>
      <div className="relative">
        <textarea id={id} rows={2} value={text} placeholder={t.placeholder} onChange={(e) => onText(e.target.value)} onKeyDown={onKey}
          aria-invalid={!!long || undefined} aria-describedby={long ? `${id}-error` : undefined}
          // One line is 52 px on a phone and 44 px above it: the button and 4 px on each side.
          className={cn(INPUT, "block field-sizing-content max-h-60 min-h-13 resize-none py-[13px] pr-14 leading-6 sm:min-h-11 sm:py-[9px]")} />
        <Button type="button" size="icon" className="absolute right-1.5 bottom-1 max-sm:size-11" aria-label={t.read} title={t.read}
          disabled={!canRead(text)} busy={reading && "read"} onClick={() => onRead(text)}>
          {!reading && <ArrowUp aria-hidden />}
        </Button>
      </div>
      {long && <p id={`${id}-error`} className="flex items-start gap-1.5 text-xs text-tone-danger-fg"><CircleAlert aria-hidden className="mt-px size-3.5 shrink-0" />{long}</p>}
      {reading && <p role="status" className="flex items-center gap-2 text-sm text-muted-foreground"><ActMark act="read" />{t.reading}</p>}
      {!text && (
        <div className="flex flex-wrap gap-2">
          {t.examples.map((x) => (
            <Button key={x} type="button" variant="outline" size="sm" className="h-auto min-h-8 max-w-full py-1.5 text-left whitespace-normal max-sm:min-h-11" onClick={() => { onText(x); onRead(x); }}>{x}</Button>
          ))}
        </div>
      )}
    </div>
  );
}
