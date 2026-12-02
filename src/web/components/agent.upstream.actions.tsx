import { useState } from "react";
import type { AgentRow } from "../../server/agents.types.ts";
import { HirePreviewBody } from "@/components/agent.hire.dialog.tsx";
import { ConfirmDialog } from "@/components/confirm.dialog.tsx";
import { Button } from "@/components/ui/button.tsx";
import { toFailure, type Notice } from "@/lib/agent.write.ts";
import { sendJson } from "@/lib/api.write.ts";

type Preview = Parameters<typeof HirePreviewBody>[0]["preview"] & { tools_added: string[] };interface Props { row: Pick<AgentRow, "name" | "upstream_changed" | "upstream_gone" | "hired_from">; etag: string; onNotice: (n: Notice) => void; onReload: () => void }

/** Under a hired agent whose source changed or went away: "Take upstream" (after a preview) or "Keep mine". Never overwrites on its own. */
export function UpstreamActions({ row, etag, onNotice, onReload }: Props) {
  const [preview, setPreview] = useState<Preview | null>(null);
  const [busy, setBusy] = useState(false);
  const url = `/api/agents/${encodeURIComponent(row.name)}/upstream`;
  if (!row.hired_from) return null;
  if (row.upstream_gone) return <p className="text-xs text-muted-foreground">Source removed. Your copy keeps working.</p>;
  if (!row.upstream_changed) return null;

  async function call(action: "keep" | "take", dryRun = false) {
    setBusy(true);
    try {
      if (dryRun) {
        const r = await sendJson<{ preview: Omit<Preview, "name"> }>("POST", url, { action, dryRun }, etag);
        setPreview({ name: row.name, ...r.preview });
        return;
      }
      await sendJson("POST", url, { action }, etag);
      setPreview(null);
      onNotice({ tone: "success", text: action === "keep" ? `Kept your version of ${row.name}.` : `${row.name} now follows the upstream version.`, live: true });
      onReload();
    } catch (err) {
      const f = toFailure(err);
      onNotice({ tone: "danger", text: f.text });
      if (f.reload) onReload();
    } finally {
      setBusy(false);
    }
  }

  return (
    <div role="group" aria-label={`Upstream of ${row.name}`} className="flex flex-wrap items-center gap-2 rounded-md border border-tone-info-border bg-tone-info-bg px-3 py-2 text-xs text-tone-info-fg">
      <span className="min-w-0 flex-1">Upstream changed since you hired this agent.</span>
      <Button size="sm" variant="outline" disabled={busy} onClick={() => void call("take", true)}>Take upstream<span className="sr-only"> for {row.name}</span></Button>
      <Button size="sm" variant="outline" disabled={busy} onClick={() => void call("keep")}>Keep mine<span className="sr-only"> for {row.name}</span></Button>
      <ConfirmDialog open={!!preview} busy={busy} title={`Take the upstream ${row.name}?`} confirmLabel="Take upstream" onCancel={() => setPreview(null)} onConfirm={() => void call("take")}
        body={preview && <>
          <p className="mb-2">Replaces your description, instructions and tools with the upstream ones.{preview.tools_added.length > 0 && <> It adds tools: <strong>{preview.tools_added.join(", ")}</strong>.</>}</p>
          <HirePreviewBody preview={preview} />
        </>} />
    </div>
  );
}
