import { useState } from "react";
import { Info } from "lucide-react";
import type { AgentDetail, AgentWriteResult } from "../../server/agents.types.ts";
import { Button } from "@/components/ui/button.tsx";
import { hiredLabel } from "@/lib/agents.owner.ts";
import { diffLines, TOO_LARGE_TEXT } from "@/lib/line.diff.ts";
import { appliedText, toFailure, type Notice } from "@/lib/agent.write.ts";
import { sendJson } from "@/lib/api.write.ts";
import { TONE_CLASSES } from "@/lib/color.tokens.ts";
import { cn } from "@/lib/cn.ts";

const MARK = { "+": "bg-tone-success-bg text-tone-success-fg", "-": "bg-tone-danger-bg text-tone-danger-fg", " ": "text-muted-foreground" } as const;

interface Props {
  agent: Pick<AgentDetail, "name" | "etag" | "prompt" | "defaults" | "default_changed">;
  /** `write` false (read-only) hides the two write buttons; Compare stays. */
  write: boolean;
  onNotice: (n: Notice) => void;
  onReload: () => void;
}

/** "The source of this hired agent changed": Take upstream (asks first when it adds tools) or Keep mine; or a quiet note when the source is gone. */
export function UpstreamBanner({ agent, write, onNotice, onReload }: Omit<Props, "agent"> & { agent: Pick<AgentDetail, "name" | "etag" | "hired_from" | "upstream_changed" | "upstream_gone"> }) {
  const [busy, setBusy] = useState(false);
  const [adds, setAdds] = useState<string[] | null>(null);
  const url = `/api/agents/${encodeURIComponent(agent.name)}/upstream`;
  if (!agent.hired_from || (!agent.upstream_changed && !agent.upstream_gone)) return null;
  const from = hiredLabel(agent)!.replace("Hired from ", "");
  if (agent.upstream_gone) return <p role="status" className="rounded-lg border bg-muted/40 p-3 text-sm text-muted-foreground">Source removed: {from} no longer exists. Your copy keeps working.</p>;
  async function run(action: "take" | "keep") {
    setBusy(true);
    try {
      if (action === "take" && adds === null) {
        const { preview } = await sendJson<{ preview: { tools_added: string[] } }>("POST", url, { action, dryRun: true }, agent.etag);
        if (preview.tools_added.length) return setAdds(preview.tools_added);
      }
      const r = await sendJson<AgentWriteResult>("POST", url, { action }, agent.etag);
      setAdds(null);
      onNotice({ tone: "success", text: appliedText(action === "take" ? "Took upstream for" : "Kept your copy of", agent.name, r.applied), live: true });
    } catch (err) {
      const f = toFailure(err);
      onNotice({ tone: "danger", text: f.reload ? `${f.text} Reloaded the latest version; try again.` : f.text });
    } finally {
      setBusy(false);
      onReload();
    }
  }
  return (
    <section aria-label="Upstream changed" className={cn("flex flex-col gap-3 rounded-lg border p-4 text-sm", TONE_CLASSES.warning.badge)}>
      <div className="flex flex-wrap items-center gap-x-3 gap-y-2">
        <Info aria-hidden className="size-4 shrink-0" />
        <p className="min-w-0 flex-1 break-words font-medium">The source of this agent ({from}) changed since you hired it. Your copy is unchanged.</p>
        {write && (
          <div className="flex flex-wrap gap-2 max-sm:w-full [&>button]:max-sm:min-h-11 [&>button]:max-sm:flex-1">
            <Button type="button" size="sm" variant="outline" disabled={busy} onClick={() => void run("take")}>{adds ? "Take upstream anyway" : "Take upstream"}</Button>
            <Button type="button" size="sm" variant="outline" disabled={busy} onClick={() => void run("keep")}>Keep mine</Button>
          </div>
        )}
      </div>
      {adds && <p role="alert" className="text-xs">Taking upstream adds tools: {adds.join(", ")}. Confirm to continue.</p>}
    </section>
  );
}

/** "A newer default prompt is available": Compare (your prompt → the new default), Use new default (reset prompt), Keep mine (PATCH `based_on`). */
export function DefaultBanner({ agent, write, onNotice, onReload }: Props) {
  const [diff, setDiff] = useState(false);
  const [busy, setBusy] = useState(false);
  if (!agent.default_changed) return null;
  const lines = diff && agent.defaults ? diffLines(agent.prompt ?? "", agent.defaults.prompt) : null;
  async function send(body: object, verb: string) {
    setBusy(true);
    try {
      const r = await sendJson<AgentWriteResult>("PATCH", `/api/agents/${encodeURIComponent(agent.name)}`, body, agent.etag);
      onNotice({ tone: "success", text: appliedText(verb, agent.name, r.applied), live: true });
    } catch (err) {
      const f = toFailure(err);
      onNotice({ tone: "danger", text: f.reload ? `${f.text} Reloaded the latest version; try again.` : f.text });
    } finally {
      setBusy(false);
      onReload();
    }
  }
  return (
    <section aria-label="Newer default prompt" className={cn("flex flex-col gap-3 rounded-lg border p-4 text-sm", TONE_CLASSES.info.badge)}>
      <div className="flex flex-wrap items-center gap-x-3 gap-y-2">
        <Info aria-hidden className="size-4 shrink-0" />
        <p className="min-w-0 flex-1 break-words font-medium">A newer default prompt is available. Your edited prompt is still in use.</p>
        <div className="flex flex-wrap gap-2 max-sm:w-full [&>button]:max-sm:min-h-11 [&>button]:max-sm:flex-1">
          {agent.defaults && <Button type="button" size="sm" variant="outline" aria-expanded={diff} onClick={() => setDiff((d) => !d)}>{diff ? "Hide changes" : "Compare"}</Button>}
          {write && <Button type="button" size="sm" variant="outline" disabled={busy} onClick={() => send({ reset: ["prompt"] }, "Reset prompt of")}>Use new default</Button>}
          {write && <Button type="button" size="sm" variant="outline" disabled={busy} onClick={() => send({ based_on: true }, "Kept your prompt of")}>Keep mine</Button>}
        </div>
      </div>
      {diff && (lines
        ? <pre aria-label="Your prompt compared with the new default" className="max-h-96 overflow-auto rounded-md border bg-background p-2 font-mono text-xs text-foreground">{lines.map((l, i) => <span key={i} className={cn("block whitespace-pre-wrap break-words", MARK[l.op])}>{l.op} {l.text}</span>)}</pre>
        : <p className="text-xs">{TOO_LARGE_TEXT}</p>)}
    </section>
  );
}
