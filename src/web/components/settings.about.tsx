import type { ReactNode } from "react";
import { Download } from "lucide-react";
import { LineMark } from "@/components/settings.mark.tsx";
import type { ClaudeBinView } from "../../server/claude.bin.api.ts";
import { SettingBlock } from "@/components/settings.generic.tsx";
import { ReleaseNotes, UpdateBack } from "@/components/update.back.tsx";
import { UpdateCard } from "@/components/update.card.tsx";
import { useApi } from "@/lib/api.client.ts";
import { useUpdateCheck, type UpdateView } from "@/lib/settings.client.ts";
import type { SettingEntry } from "@/lib/settings.registry.ts";
import type { PageUpdate } from "@/lib/update.client.ts";
import { words } from "../../lang/lang.ts";

const SAY = words(
  {
    checking: "Checking…", failed: "Couldn't check for updates.", current: "Up to date", available: (v: string) => `${v} is available`,
    unknownVersion: "Unknown version", notFound: "Not found", unknown: "Unknown", updates: "Updates",
  },
  {
    checking: "Memeriksa…", failed: "Gagal memeriksa pembaruan.", current: "Sudah terbaru", available: (v: string) => `${v} sudah tersedia`,
    unknownVersion: "Versi tidak diketahui", notFound: "Tidak ditemukan", unknown: "Tidak diketahui", updates: "Pembaruan",
  },
);

/** What the update row says: a newer release with its link, up to date, or why the check failed. The Update button sits under it (UpdateCard). */
export function UpdateLine({ view }: { view: (UpdateView & Pick<PageUpdate, "heldBack">) | undefined }) {
  const t = SAY();
  if (!view) return <span className="text-sm text-muted-foreground">{t.checking}</span>;
  if (view.error || !view.latest) return <span className="text-sm text-muted-foreground">{t.failed}</span>;
  if (!view.newer) return <span className="text-sm text-muted-foreground">{t.current}</span>;
  // A held-back latest is not advertised; UpdateBack says why it is skipped.
  if (view.heldBack?.version === view.latest) return null;
  return (
    <span className="flex flex-wrap items-center gap-x-2 text-sm">
      <span className="font-medium text-tone-info-fg"><LineMark icon={Download} />{t.available(view.latest)}</span>
      {view.url && <ReleaseNotes url={view.url} />}
    </span>
  );
}

/** Settings › General › About: the claude-manager and Claude Code versions and the update check. */
export function AboutBlock({ entry }: { entry: SettingEntry }) {
  const update = useUpdateCheck();
  const bin = useApi<ClaudeBinView>("/api/claude/binary");
  const rows: [string, ReactNode][] = [
    ["claude-manager", update.data?.current ?? "…"],
    ["Claude Code", bin.data ? (bin.data.version ?? (bin.data.found ? SAY().unknownVersion : SAY().notFound)) : bin.error ? SAY().unknown : "…"],
    [SAY().updates,<span key="u" className="flex flex-col items-start gap-2 font-sans"><UpdateLine view={update.data} /><UpdateCard showReason /><UpdateBack /></span>],
  ];
  return (
    <SettingBlock entry={entry} stack>
      <dl className="grid grid-cols-[max-content_1fr] items-baseline gap-x-6 gap-y-2 text-sm">
        {rows.map(([k, v]) => (
          <div key={k} className="contents">
            <dt className="text-muted-foreground">{k}</dt>
            <dd className="min-w-0 font-mono text-[13px] tabular-nums">{v}</dd>
          </div>
        ))}
      </dl>
    </SettingBlock>
  );
}
