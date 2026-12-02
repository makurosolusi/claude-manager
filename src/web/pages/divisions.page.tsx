import { useState } from "react";
import type { DivisionsResponse } from "../../server/divisions.types.ts";
import { AgentNotice } from "@/components/agent.notice.tsx";
import { ReadOnlyBadge } from "@/components/agent.readonly.tsx";
import { DivisionCard } from "@/components/division.card.tsx";
import { DivisionDetail } from "@/components/division.detail.tsx";
import { DivisionTemplates } from "@/components/division.templates.tsx";
import { PageHeader } from "@/components/page.header.tsx";
import { Button } from "@/components/ui/button.tsx";
import { toFailure, useWriteMode, type Notice } from "@/lib/agent.write.ts";
import { useApi } from "@/lib/api.client.ts";
import { createDivision, deleteDivision } from "@/lib/divisions.client.ts";
import { NAV_ICON } from "@/lib/icon.map.ts";
import type { PageProps } from "@/lib/page.props.ts";

/** Divisions: named teams of agents, each with its own manager that may only use its roster. */
export function DivisionsPage({ dataVersion }: Pick<PageProps, "dataVersion">) {
  const [retry, setRetry] = useState(0);
  const reload = () => setRetry((n) => n + 1);
  const write = useWriteMode();
  const { data, error, loading } = useApi<DivisionsResponse>("/api/divisions", {}, dataVersion + retry);
  const [editing, setEditing] = useState<string | null>(null);
  const [notice, setNotice] = useState<Notice | null>(null);
  const [busy, setBusy] = useState(false);

  async function run(work: (etag: string) => Promise<DivisionsResponse>, done: (r: DivisionsResponse) => string) {
    if (!data) return;
    setBusy(true);
    try {
      const r = await work(data.etag);
      setNotice({ tone: "success", text: [done(r), r.warning, r.missing?.length ? `Not in your pool yet, hire to fill: ${r.missing.join(", ")}.` : null].filter(Boolean).join(" "), live: true });
      setEditing(null);
    } catch (err) {
      const f = toFailure(err);
      setNotice({ tone: "danger", text: f.reload ? `${f.text} Reloaded the latest version; try again.` : f.text });
    } finally {
      setBusy(false);
      reload();
    }
  }

  return (
    <div className="flex min-w-0 flex-col gap-4">
      <PageHeader
        title="Divisions" icon={NAV_ICON.divisions}
        description="A division is a team of agents with its own manager. The manager can only hand work to agents on its roster."
        actions={write === false ? <ReadOnlyBadge /> : undefined}
      />
      <AgentNotice notice={notice} onClose={() => setNotice(null)} />
      {loading && !data && <p role="status" className="text-sm text-muted-foreground">Loading…</p>}
      {error && !data && (
        <div role="alert" className="flex flex-wrap items-center gap-3 text-sm text-tone-danger-fg">Could not load divisions: {error.message}<Button size="sm" variant="outline" onClick={reload}>Retry</Button></div>
      )}
      {data && (
        <>
          <ul className="grid gap-3 md:grid-cols-2 xl:grid-cols-3">
            {data.items.map((d) => (
              <li key={d.id} className={editing === d.id ? "md:col-span-2 xl:col-span-3" : undefined}>
                {editing === d.id ? (
                  <DivisionDetail
                    division={d} data={data} onCancel={() => setEditing(null)}
                    onSaved={() => { setNotice({ tone: "success", text: `Saved ${d.name}.`, live: true }); setEditing(null); reload(); }}
                    onFailed={(text, stale) => { setNotice({ tone: "danger", text: stale ? `${text} Reloaded the latest version; try again.` : text }); if (stale) reload(); }}
                  />
                ) : (
                  <DivisionCard
                    division={d} limits={data.limits} write={write === true} editing={false} busy={busy} onEdit={() => setEditing(d.id)}
                    onDelete={() => void run((etag) => deleteDivision(d.id, etag), () => `Deleted ${d.name}.`)}
                  />
                )}
              </li>
            ))}
          </ul>
          {write === true && (
            <DivisionTemplates
              templates={data.templates} taken={new Set(data.items.map((d) => d.id))} busy={busy}
              onCreate={(body) => void run((etag) => createDivision(body, etag), (r) => `Created ${r.items.find((d) => d.id === body.id)?.name ?? body.id}.`)}
            />
          )}
        </>
      )}
    </div>
  );
}
