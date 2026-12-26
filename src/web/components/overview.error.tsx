import { TriangleAlert } from "lucide-react";
import { Button } from "@/components/ui/button.tsx";
import { words } from "../../lang/lang.ts";

const SAY = words(
  { title: "Couldn't load overview.", away: "The app is not answering; it tries again by itself.", broke: "Something went wrong.", retry: "Try again" },
  { title: "Tidak bisa memuat ringkasan.", away: "Aplikasi tidak menjawab; dicoba lagi otomatis.", broke: "Ada yang salah.", retry: "Coba lagi" },
);

/** No answer at all, or a gateway's: failures `useApi` asks again by itself (read.retry.ts). */
const AWAY = /network error|Failed to fetch|failed \((502|503|504)\)/i;
/** The shape of a failed call's own message; anything else is a sentence written for people. */
const RAW = /^(GET|POST|PUT|DELETE) \S+ failed/;

/** Overview load failure in plain words (the raw message in the tooltip) and a Retry button. */
export function OverviewError({ message, onRetry }: { message: string; onRetry: () => void }) {
  const t = SAY();
  const why = AWAY.test(message) ? t.away : RAW.test(message) ? t.broke : message;
  return (
    <div role="alert" title={message} className="flex flex-wrap items-center gap-3 rounded-lg bg-card p-4 text-[13px]">
      <TriangleAlert aria-hidden className="size-4 text-destructive" />
      <span className="font-medium text-foreground">{t.title}</span>
      <span className="min-w-0 break-words text-muted-foreground">{why}</span>
      <Button size="xs" variant="outline" onClick={onRetry} className="max-sm:min-h-11">{t.retry}</Button>
    </div>
  );
}
