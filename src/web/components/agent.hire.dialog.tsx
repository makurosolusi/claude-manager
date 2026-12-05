import { useState } from "react";
import { UserPlus } from "lucide-react";
import type { HirePreview } from "../../agents/agents.hire.ts";
import type { AgentRow } from "../../server/agents.types.ts";
import type { DivisionsResponse } from "../../server/divisions.types.ts";
import { ConfirmDialog } from "@/components/confirm.dialog.tsx";
import { DivisionChoice, divisionsBody, installLabel, pickableDivisions } from "@/components/market.hire.flow.tsx";
import { ToneBadge } from "@/components/tone.badge.tsx";
import { Button } from "@/components/ui/button.tsx";
import { holdNotice, toFailure, type Notice } from "@/lib/agent.write.ts";
import { useApi } from "@/lib/api.client.ts";
import { sendJson } from "@/lib/api.write.ts";

/** Ref the hire API takes for an external row: `plugin:agent` for a plugin, the file path for a project or user file; undefined = not hireable (built-ins have no file). */
export const hireRefOf = (row: Pick<AgentRow, "kind" | "source" | "name" | "origin">): string | undefined =>
  row.kind !== "external" ? undefined : row.source === "plugin" ? row.name : row.source === "file" ? row.origin?.path : undefined;

/** What a hire will and will not copy; red badges mark tools that can run commands, write files or reach the network. */
export function HirePreviewBody({ preview: p }: { preview: Pick<HirePreview, "name" | "tools" | "dropped" | "droppedTools"> & { promptWords?: number } }) {
  return (
    <div className="flex flex-col gap-3 text-foreground">
      {p.promptWords !== undefined && <p>Installs a copy of this agent as <strong className="font-semibold">{p.name}</strong> ({p.promptWords} words of instructions). The original stays where it is.</p>}
      <div>
        <p className="mb-1 font-medium">Tools it gets</p>
        {p.tools === null
          ? <ToneBadge tone="danger">All tools (the upstream names none)</ToneBadge>
          : <ul aria-label="Tools" className="flex flex-wrap gap-1.5">{p.tools.map((t) => <li key={t.name}><ToneBadge tone={t.risk === "high" ? "danger" : "neutral"}>{t.name}</ToneBadge></li>)}</ul>}
      </div>
      <div>
        <p className="mb-1 font-medium">Not copied</p>
        {p.dropped.length + p.droppedTools.length === 0
          ? <p className="text-muted-foreground">Nothing: every setting in the file is carried over.</p>
          : <ul aria-label="Not copied" className="list-disc pl-5 text-muted-foreground">
              {p.dropped.map((k) => <li key={k}><code className="font-mono text-xs">{k}</code></li>)}
              {p.droppedTools.map((t) => <li key={t}>tool <code className="font-mono text-xs">{t}</code> (unknown to Claude Code)</li>)}
            </ul>}
      </div>
    </div>
  );
}

interface Props { row: AgentRow; ref_: string; etag: string; onNotice: (n: Notice) => void; onReload: () => void }

/** "Install" on an external agent: previews the copy, asks which teams it joins (none ticked), then copies it into the pool. */
export function HireButton({ row, ref_, etag, onNotice, onReload }: Props) {
  const [preview, setPreview] = useState<HirePreview | null>(null);
  const [picked, setPicked] = useState<string[]>([]);
  const [busy, setBusy] = useState(false);
  const teams = useApi<DivisionsResponse>(preview ? "/api/divisions" : null);
  const close = () => { setPreview(null); setPicked([]); };
  const fail = (err: unknown) => { const f = toFailure(err); onNotice({ tone: "danger", text: f.text }); if (f.reload) onReload(); };

  async function open() {
    setBusy(true);
    try {
      setPreview((await sendJson<{ preview: HirePreview }>("POST", "/api/agents/hire", { ref: ref_, dryRun: true }, etag)).preview);
    } catch (err) {
      fail(err);
    } finally {
      setBusy(false);
    }
  }

  async function confirm() {
    setBusy(true);
    try {
      const r = await sendJson<{ agent: { name: string }; dropped: string[] }>("POST", "/api/agents/hire", { ref: ref_, name: preview?.name, ...divisionsBody(picked) }, etag);
      const where = picked.length ? "It is on your team now." : "It is under Available until you add it to a team.";
      close();
      const note = r.dropped.length ? ` Not copied: ${r.dropped.join(", ")}.` : "";
      holdNotice({ tone: "success", text: `Installed ${row.name} as ${r.agent.name}. ${where}${note}`, live: true }, "/agents");
      location.hash = "#/agents";
      onReload();
    } catch (err) {
      close();
      fail(err);
    } finally {
      setBusy(false);
    }
  }

  return (
    <>
      <Button size="sm" variant="outline" disabled={busy} onClick={() => void open()}><UserPlus aria-hidden />{busy && !preview ? "Checking…" : "Install"}<span className="sr-only"> {row.name}</span></Button>
      <ConfirmDialog open={!!preview} busy={busy} title={`Install ${row.name}?`} confirmLabel={installLabel(picked)} onCancel={close} onConfirm={() => void confirm()}
        body={preview ? (
          <div className="flex flex-col gap-4">
            <HirePreviewBody preview={preview} />
            <DivisionChoice divisions={teams.error ?? (teams.data ? pickableDivisions(teams.data.items) : null)} picked={picked} onChange={setPicked} />
          </div>
        ) : null} />
    </>
  );
}
