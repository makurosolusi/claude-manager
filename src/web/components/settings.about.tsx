import type { ReactNode } from "react";
import { ExternalLink } from "lucide-react";
import type { ClaudeBinView } from "../../server/claude.bin.api.ts";
import { SettingBlock } from "@/components/settings.generic.tsx";
import { UpdateCard } from "@/components/update.card.tsx";
import { useApi } from "@/lib/api.client.ts";
import { useUpdateCheck, type UpdateView } from "@/lib/settings.client.ts";
import type { SettingEntry } from "@/lib/settings.registry.ts";

const LINK = "inline-flex min-h-11 items-center gap-1 rounded-sm text-sm font-medium text-foreground underline underline-offset-4 outline-hidden focus-visible:outline-2 focus-visible:outline-solid focus-visible:outline-ring sm:min-h-0";

/** What the update row says: a newer release with its link, up to date, or why the check failed. The Update button sits under it (UpdateCard). */
export function UpdateLine({ view }: { view: UpdateView | undefined }) {
  if (!view) return <span className="text-sm text-muted-foreground">Checking…</span>;
  if (view.error || !view.latest) return <span className="text-sm text-muted-foreground">Couldn't check for updates.</span>;
  if (!view.newer) return <span className="text-sm text-muted-foreground">Up to date</span>;
  return (
    <span className="flex flex-wrap items-center gap-x-2 text-sm">
      <span className="font-medium text-tone-info-fg">{view.latest} is available</span>
      {view.url && <a href={view.url} target="_blank" rel="noreferrer" className={LINK}>Release notes<ExternalLink aria-hidden className="size-3.5" /></a>}
    </span>
  );
}

/** Settings › General › About: the claude-manager and Claude Code versions and the update check. */
export function AboutBlock({ entry }: { entry: SettingEntry }) {
  const update = useUpdateCheck();
  const bin = useApi<ClaudeBinView>("/api/claude/binary");
  const rows: [string, ReactNode][] = [
    ["claude-manager", update.data?.current ?? "…"],
    ["Claude Code", bin.data ? (bin.data.version ?? (bin.data.found ? "Unknown version" : "Not found")) : bin.error ? "Unknown" : "…"],
    ["Updates", <span key="u" className="flex flex-col items-start gap-2"><UpdateLine view={update.data} /><UpdateCard showReason /></span>],
  ];
  return (
    <SettingBlock entry={entry} stack>
      <dl className="grid grid-cols-[max-content_1fr] items-center gap-x-6 gap-y-2 text-sm">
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
