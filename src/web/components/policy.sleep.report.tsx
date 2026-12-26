import { useEffect, useState } from "react";
import { buttonVariants } from "@/components/ui/button.tsx";
import { fmtInt } from "@/lib/format.ts";
import { fetchSleepReport } from "@/lib/policy.write.ts";
import { settingsHref } from "@/lib/settings.routes.ts";
import type { SleepReport } from "../../server/policy.types.ts";
import { words } from "../../lang/lang.ts";

const SAY = words(
  {
    title: "Sleep report", close: "Close report", loading: "Loading…", none: "No manager messages were stored for this sleep.", session: "session",
    cut: (shown: string, total: string) => `Showing ${shown} of ${total} bytes; the rest stays in the report file.`,
  },
  {
    title: "Laporan tidur", close: "Tutup laporan", loading: "Memuat…", none: "Tidak ada pesan manager yang tersimpan untuk tidur ini.", session: "sesi",
    cut: (shown, total) => `Menampilkan ${shown} dari ${total} byte; sisanya ada di file laporan.`,
  },
);

type State = { report: SleepReport } | { error: string } | null;

/**
 * Report of one sleep, one `<pre>` per session. The text is assistant output, so it is rendered as plain text only
 * (React escapes it; no markdown, no HTML) and fetched only once the owner opens this view.
 */
export function SleepReportView({ since, refresh }: { since: string; refresh: unknown }) {
  const [state, setState] = useState<State>(null);
  useEffect(() => {
    let live = true;
    fetchSleepReport(since).then((report) => live && setState({ report }), (e: Error) => live && setState({ error: e.message }));
    return () => { live = false; };
  }, [since, refresh]); // `refresh` = the latest sleep view, so a sync tick re-reads the report

  const t = SAY();
  return (
    <div className="flex flex-col gap-3 border-t pt-3" aria-label={t.title}>
      <div className="flex items-center justify-between gap-3">
        <h3 className="text-sm font-medium">{t.title}</h3>
        <a href={settingsHref("protection")} className={buttonVariants({ variant: "outline", size: "sm" })}>{t.close}</a>
      </div>
      {!state && <p role="status" className="text-sm text-muted-foreground">{t.loading}</p>}
      {state && "error" in state && <p role="alert" className="text-sm text-tone-danger-fg">{state.error}</p>}
      {state && "report" in state && !state.report.sessions.length && (
        <p className="text-sm text-muted-foreground">{t.none}</p>
      )}
      {state && "report" in state && state.report.sessions.map((s) => {
        const shown = new TextEncoder().encode(s.text).length;
        return (
          <section key={s.id} className="flex min-w-0 flex-col gap-1.5">
            <h4 className="font-mono text-xs break-all text-muted-foreground">{t.session} {s.id}</h4>
            <pre className="max-h-96 overflow-auto rounded-md bg-foreground/[0.04] p-3 text-xs break-words whitespace-pre-wrap">{s.text}</pre>
            {s.bytes > shown && <p className="text-xs text-muted-foreground">{t.cut(fmtInt(shown), fmtInt(s.bytes))}</p>}
          </section>
        );
      })}
    </div>
  );
}
