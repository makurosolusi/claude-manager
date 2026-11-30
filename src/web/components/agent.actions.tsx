import { useState } from "react";
import { Pencil, Play, Power, Trash2 } from "lucide-react";
import type { AgentDetail, AgentWriteResult } from "../../server/agents.types.ts";
import { ConfirmDialog } from "@/components/confirm.dialog.tsx";
import { buttonVariants, Button } from "@/components/ui/button.tsx";
import { appliedText, holdNotice, toFailure, type Notice } from "@/lib/agent.write.ts";
import { sendJson } from "@/lib/api.write.ts";
import { cn } from "@/lib/cn.ts";

const BTN = "max-sm:min-h-11 max-sm:flex-1";

interface Props {
  agent: Pick<AgentDetail, "name" | "kind" | "status" | "scopes" | "etag">;
  /** Report a result on this page (same-page actions: enable/disable, errors). */
  onNotice: (n: Notice) => void;
  /** Refetch the agent so its etag is current. */
  onReload: () => void;
}

/** Edit (managed), Disable/Enable with Undo (preset), Delete after a confirm (custom). */
export function AgentActions({ agent, onNotice, onReload }: Props) {
  const [deleting, setDeleting] = useState(false);
  const [busy, setBusy] = useState(false);
  const url = `/api/agents/${encodeURIComponent(agent.name)}`;
  const paths = agent.scopes.map((s) => s.path);

  async function run(kind: "delete" | "disable" | "enable", etag: string) {
    setBusy(true);
    try {
      if (kind === "delete") {
        const r = await sendJson<{ removed: string; applied: number }>("DELETE", url, undefined, etag);
        const n: Notice = { tone: "success", text: appliedText("Deleted", agent.name, r.applied), live: true };
        if (location.hash.startsWith(`#/agents/${encodeURIComponent(agent.name)}`)) {
          holdNotice(n, "/agents");
          location.hash = "#/agents";
        } else {
          onNotice(n);
          onReload();
        }
      } else {
        const r = await sendJson<AgentWriteResult>("PATCH", url, { enabled: kind === "enable" }, etag);
        const undo = () => {
          onNotice({ tone: "info", text: "Working…" });
          void run(kind === "enable" ? "disable" : "enable", r.etag);
        };
        onNotice({ tone: "success", text: appliedText(kind === "enable" ? "Enabled" : "Disabled", agent.name, r.applied), live: true, undo });
        onReload();
      }
    } catch (err) {
      const f = toFailure(err);
      onNotice({ tone: "danger", text: f.reload ? `${f.text} Reloaded the latest version; try again.` : f.text });
      if (f.reload) onReload();
    } finally {
      setBusy(false);
      setDeleting(false);
    }
  }

  return (
    <div className="flex flex-wrap gap-2 max-sm:w-full">
      <a href={`#/agents/${encodeURIComponent(agent.name)}?edit=1`} className={cn(buttonVariants({ variant: "outline" }), BTN)}><Pencil aria-hidden />Edit<span className="sr-only"> {agent.name}</span></a>
      {agent.kind === "preset" && (agent.status === "enabled"
        ? <Button variant="outline" className={BTN} disabled={busy} onClick={() => run("disable", agent.etag)}><Power aria-hidden />{busy ? "Working…" : "Disable"}<span className="sr-only"> {agent.name}</span></Button>
        : <Button variant="outline" className={BTN} disabled={busy} onClick={() => run("enable", agent.etag)}><Play aria-hidden />{busy ? "Working…" : "Enable"}<span className="sr-only"> {agent.name}</span></Button>)}
      {agent.kind === "custom" && <Button variant="outline" className={cn(BTN, "ml-auto")} onClick={() => setDeleting(true)}><Trash2 aria-hidden />Delete agent<span className="sr-only"> {agent.name}</span></Button>}
      {agent.kind === "custom" && <ConfirmDialog open={deleting} destructive busy={busy} title={`Delete ${agent.name}?`} confirmLabel="Delete agent" onCancel={() => setDeleting(false)} onConfirm={() => run("delete", agent.etag)}
        body={<>Removes it from claude-manager and deletes {paths.length ? paths.map((p, i) => <span key={p}>{i > 0 && ", "}<code className="font-mono text-xs break-all">{p}</code></span>) : "its installed files"}. A file you had before claude-manager is restored from backup.</>} />}
    </div>
  );
}
