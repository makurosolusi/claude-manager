import { useEffect, type KeyboardEvent } from "react";
import { ArrowUp, CircleAlert } from "lucide-react";
import { ActMark } from "@/components/act.mark.tsx";
import { INPUT } from "@/components/job.field.tsx";
import { Button } from "@/components/ui/button.tsx";
import { touchScreen } from "@/lib/first.field.ts";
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
export function AskBox({ text, reading, onText, onRead }: { text: string; reading: boolean; onText: (t: string) => void; onRead: (t: string) => void }) {
  const t = SAY();
  const long = text.trim().length > BRIEF_MAX ? validateForm({ ...EMPTY_FORM, brief: text }).brief : undefined;
  // A frame later: the sheet, opening, focuses its first button. Not on a touch screen.
  useEffect(() => {
    if (touchScreen()) return;
    const f = requestAnimationFrame(() => document.getElementById("job-sentence")?.focus());
    return () => cancelAnimationFrame(f);
  }, []);
  const onKey = (e: KeyboardEvent) => {
    if (e.key !== "Enter" || e.shiftKey || e.nativeEvent.isComposing) return;
    e.preventDefault();
    if (canRead(text)) onRead(text);
  };
  return (
    <div className="flex flex-col gap-2">
      <label htmlFor="job-sentence" className="text-sm font-medium">{t.label}</label>
      <div className="relative">
        <textarea id="job-sentence" rows={2} value={text} placeholder={t.placeholder} onChange={(e) => onText(e.target.value)} onKeyDown={onKey}
          aria-invalid={!!long || undefined} aria-describedby={long ? "job-sentence-error" : undefined}
          className={`${INPUT} field-sizing-content max-h-60 resize-none pr-14 leading-relaxed`} />
        <Button type="button" size="icon" className="absolute right-1.5 bottom-2.5 max-sm:size-11" aria-label={t.read} title={t.read}
          disabled={!canRead(text)} busy={reading && "read"} onClick={() => onRead(text)}>
          {!reading && <ArrowUp aria-hidden />}
        </Button>
      </div>
      {long && <p id="job-sentence-error" className="flex items-start gap-1.5 text-xs text-tone-danger-fg"><CircleAlert aria-hidden className="mt-px size-3.5 shrink-0" />{long}</p>}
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
