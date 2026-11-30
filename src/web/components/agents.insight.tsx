import { useState } from "react";
import { Info } from "lucide-react";
import { ConfirmDialog } from "@/components/confirm.dialog.tsx";
import { Button } from "@/components/ui/button.tsx";
import type { Notice } from "@/lib/agent.write.ts";
import { PREFER_CODER_NOTE, type Insight } from "@/lib/agents.insight.ts";
import { globalBrainApi } from "@/lib/brain.global.client.ts";
import { couldnt } from "@/lib/error.copy.ts";

const failed = (what: string, err: unknown): Notice => ({ tone: "danger", text: couldnt(what, err instanceof Error ? err.message : String(err)) });

/** Adds the brain note for every manager; its Undo removes the note, unless the brain already had it. */
export async function addPreferCoder(onNotice: (n: Notice) => void, api = globalBrainApi): Promise<void> {
  try {
    const { item, merged } = (await api.add(PREFER_CODER_NOTE)).result;
    const undo = async () => {
      try {
        await api.item(item.id, "remove");
        onNotice({ tone: "success", text: "Removed the note." });
      } catch (err) {
        onNotice(failed("remove the note", err));
      }
    };
    onNotice(merged ? { tone: "success", text: "Your managers already have this note." } : { tone: "success", text: "Done. Managers read this note from their next start.", undo });
  } catch (err) {
    onNotice(failed("add the note", err));
  }
}

/** One line about the built-in agents' spend, with at most one action that asks first. */
export function AgentsInsight({ insight, write, onNotice }: { insight: Insight | null; write: boolean; onNotice: (n: Notice) => void }) {
  const [asking, setAsking] = useState(false);
  const [busy, setBusy] = useState(false);
  if (!insight) return null;
  const add = async () => {
    setBusy(true);
    await addPreferCoder(onNotice);
    setBusy(false);
    setAsking(false);
  };
  return (
    <aside aria-label="Insight" className="flex flex-wrap items-center gap-x-4 gap-y-2 rounded-lg border bg-card p-4 text-sm">
      <Info aria-hidden className="size-4 shrink-0 text-muted-foreground" />
      <p className="min-w-0 flex-1 basis-64 break-words">{insight.text}</p>
      {write && insight.preferCoder && <Button size="sm" variant="outline" onClick={() => setAsking(true)}>Prefer coder for coding work</Button>}
      <ConfirmDialog open={asking} busy={busy} title="Prefer coder for coding work?" confirmLabel="Add note" onCancel={() => setAsking(false)} onConfirm={add}
        body={<>This adds a note every manager reads: "{PREFER_CODER_NOTE}" Agents, models and settings are not changed.</>} />
    </aside>
  );
}
