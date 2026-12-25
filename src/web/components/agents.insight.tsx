import { useState } from "react";
import { Info } from "lucide-react";
import { ConfirmDialog } from "@/components/confirm.dialog.tsx";
import { Button } from "@/components/ui/button.tsx";
import type { Notice } from "@/lib/agent.write.ts";
import { PREFER_CODER_NOTE, type Insight } from "@/lib/agents.insight.ts";
import { globalBrainApi } from "@/lib/brain.global.client.ts";
import { couldnt } from "@/lib/error.copy.ts";
import { words } from "../../lang/lang.ts";

const SAY = words(
  {
    removed: "Removed the note.", removeNote: "remove the note", have: "Your managers already have this note.", done: "Done. Managers read this note from their next start.",
    addNote: "add the note", region: "Insight", prefer: "Prefer coder for coding work", preferTitle: "Prefer coder for coding work?", confirm: "Add note",
    body: (note: string) => `This adds a note every manager reads: "${note}" Agents, models and settings are not changed.`,
  },
  {
    removed: "Catatan dihapus.", removeNote: "menghapus catatan", have: "Manager Anda sudah punya catatan ini.", done: "Selesai. Manager membaca catatan ini saat mulai berikutnya.",
    addNote: "menambah catatan", region: "Insight", prefer: "Utamakan coder untuk pekerjaan kode", preferTitle: "Utamakan coder untuk pekerjaan kode?", confirm: "Tambah catatan",
    body: (note) => `Ini menambah catatan yang dibaca semua manager: "${note}" Agent, model, dan pengaturan tidak diubah.`,
  },
);

const failed = (what: string, err: unknown): Notice => ({ tone: "danger", text: couldnt(what, err instanceof Error ? err.message : String(err)) });

/** Adds the brain note for every manager; its Undo removes the note, unless the brain already had it. */
export async function addPreferCoder(onNotice: (n: Notice) => void, api = globalBrainApi): Promise<void> {
  try {
    const { item, merged } = (await api.add(PREFER_CODER_NOTE)).result;
    const undo = async () => {
      try {
        await api.item(item.id, "remove");
        onNotice({ tone: "success", text: SAY().removed });
      } catch (err) {
        onNotice(failed(SAY().removeNote, err));
      }
    };
    onNotice(merged ? { tone: "success", text: SAY().have } : { tone: "success", text: SAY().done, undo });
  } catch (err) {
    onNotice(failed(SAY().addNote, err));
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
    <aside aria-label={SAY().region} className="flex flex-wrap items-center gap-x-4 gap-y-2 rounded-lg border bg-card p-4 text-sm">
      <Info aria-hidden className="size-4 shrink-0 text-muted-foreground" />
      <p className="min-w-0 flex-1 basis-64 break-words">{insight.text}</p>
      {write && insight.preferCoder && <Button size="sm" variant="outline" onClick={() => setAsking(true)}>{SAY().prefer}</Button>}
      <ConfirmDialog open={asking} busy={busy} title={SAY().preferTitle} confirmLabel={SAY().confirm} onCancel={() => setAsking(false)} onConfirm={add}
        body={SAY().body(PREFER_CODER_NOTE)} />
    </aside>
  );
}
