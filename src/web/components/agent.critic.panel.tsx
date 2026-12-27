import type { CriticCounts, CriticLesson, CriticTrack } from "../../server/agents.types.ts";
import { Activity, Brain } from "lucide-react";
import { Panel } from "@/components/panel.tsx";
import { RelativeTime } from "@/components/relative.time.tsx";
import { fmtInt } from "@/lib/format.ts";
import { words } from "../../lang/lang.ts";

type Row = Exclude<keyof CriticCounts, "passed">;
const ROWS: readonly Row[] = ["looks", "sentBack", "points", "falseAlarms", "misses", "tokens"];

const SAY = words(
  {
    record: "Track record", learned: "What it has learned", recent: "Last 30 days", all: "All time",
    none: "No looks yet. It is called before finished visible work is reported.",
    noLessons: "Nothing yet. It learns when it misses something or sends back work that was fine.",
    rows: {
      looks: ["Looks", "Times it judged finished work"], sentBack: ["Sent back", "Looks that asked for a fix first"],
      points: ["Points raised", "Findings across all looks"], falseAlarms: ["False alarms", "Points that turned out to be wrong"],
      misses: ["Missed", "Faults found after it had passed them"], tokens: ["Tokens", "What its work used"],
    } as Record<Row, [string, string]>,
    source: { miss: "You found what it missed", "false-alarm": "False alarm", owner: "From you", learned: "From its own mistake" } as Record<CriticLesson["source"], string>,
  },
  {
    record: "Rekam jejak", learned: "Yang sudah dipelajari", recent: "30 hari terakhir", all: "Sepanjang waktu",
    none: "Belum pernah memeriksa. Ia dipanggil sebelum hasil yang terlihat dilaporkan selesai.",
    noLessons: "Belum ada. Ia belajar saat ada yang terlewat atau saat ia mengembalikan hasil yang sebenarnya sudah benar.",
    rows: {
      looks: ["Diperiksa", "Berapa kali ia menilai hasil kerja"], sentBack: ["Dikembalikan", "Pemeriksaan yang minta diperbaiki dulu"],
      points: ["Temuan", "Jumlah temuan dari semua pemeriksaan"], falseAlarms: ["Salah lapor", "Temuan yang ternyata keliru"],
      misses: ["Terlewat", "Kesalahan yang ketahuan setelah ia loloskan"], tokens: ["Token", "Yang dipakai untuk kerjanya"],
    },
    source: { miss: "Anda menemukan yang terlewat", "false-alarm": "Salah lapor", owner: "Dari Anda", learned: "Dari kesalahannya sendiri" },
  },
);

/** The critic's record (all time beside the last 30 days) and the lessons it holds. */
export function CriticPanels({ record }: { record: CriticTrack }) {
  const t = SAY();
  const used = record.looks + record.misses + record.falseAlarms > 0;
  return (
    <>
      <Panel icon={Activity} title={t.record}>
        {record.looks === 0 && <p className="text-sm text-muted-foreground">{t.none}</p>}
        {used && (
          <table className="w-full text-[13px]">
            <thead>
              <tr className="text-xs text-muted-foreground"><td /><th scope="col" className="pl-3 text-right font-normal">{t.recent}</th><th scope="col" className="pl-3 text-right font-normal">{t.all}</th></tr>
            </thead>
            <tbody>
              {ROWS.map((row) => (
                <tr key={row} className="align-top">
                  <th scope="row" className="py-1.5 text-left font-normal">{t.rows[row][0]}<span className="block text-xs text-muted-foreground">{t.rows[row][1]}</span></th>
                  <td className="py-1.5 pl-3 text-right tabular-nums">{fmtInt(record.recent[row])}</td>
                  <td className="py-1.5 pl-3 text-right tabular-nums">{fmtInt(record[row])}</td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </Panel>
      <Panel icon={Brain} title={t.learned}count={record.lessons.length || undefined}>
        {!record.lessons.length ? <p className="text-sm text-muted-foreground">{t.noLessons}</p> : (
          <ul className="flex flex-col gap-2.5">
            {record.lessons.map((l) => (
              <li key={l.id} className="min-w-0 text-[13px]">
                <p className="break-words">{l.text}</p>
                <p className="text-xs text-muted-foreground">{t.source[l.source]} · <RelativeTime iso={l.at} /></p>
              </li>
            ))}
          </ul>
        )}
      </Panel>
    </>
  );
}
