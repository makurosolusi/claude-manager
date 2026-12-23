import { useState } from "react";
import { Send } from "lucide-react";
import type { WorkerView } from "../../host/workers.types.ts";
import { Button } from "@/components/ui/button.tsx";
import { whyOf } from "@/lib/managers.client.ts";
import { sendWorkspaceMessage } from "@/lib/workspace.client.ts";
import { relayBlock, relayText } from "@/lib/workspace.relay.ts";
import { words } from "../../lang/lang.ts";

const SAY = words(
  { notSent: (why: string) => `Not sent: ${why}`, message: (nick: string) => `Message ${nick}`, via: (manager: string) => `Sent via ${manager}: `, box: (nick: string) => `Message ${nick}…`, send: "Send" },
  { notSent: (why) => `Tidak terkirim: ${why}`, message: (nick) => `Pesan untuk ${nick}`, via: (manager) => `Dikirim lewat ${manager}: `, box: (nick) => `Tulis pesan untuk ${nick}…`, send: "Kirim" },
);

/** "Message <bot>" in a worker's panel: sends through the chat's manager (relayText); its answer shows in the live steps. */
export function WorkerRelay({ managerId, manager, worker: w, nick, terminal, readOnly, send = sendWorkspaceMessage }: {
  managerId: string; manager: string; worker: WorkerView; nick: string; terminal: boolean; readOnly: boolean;
  send?: (id: string, text: string) => Promise<unknown>;
}) {
  const [text, setText] = useState("");
  const [sent, setSent] = useState<string[]>([]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const block = relayBlock(w, { terminal, readOnly });
  const go = () => {
    const t = text.trim();
    if (!t || block) return;
    setBusy(true);
    setError(null);
    send(managerId, relayText(w, t)).then(() => { setSent((l) => [...l, t]); setText(""); }, (e: unknown) => setError(SAY().notSent(whyOf(e)))).finally(() => setBusy(false));
  };
  const say = SAY();
  return (
    <section aria-label={say.message(nick)} className="flex flex-col gap-1.5 border-b px-3 py-2">
      {sent.map((t, i) => <p key={i} className="rounded-md bg-muted/50 px-2 py-1 text-xs"><span className="text-muted-foreground">{say.via(manager)}</span>{t}</p>)}
      <div className="flex items-end gap-2">
        <textarea aria-label={say.message(nick)} rows={2} value={text} disabled={!!block || busy} placeholder={say.box(nick)} onChange={(e) => setText(e.target.value)}
          onKeyDown={(e) => { if (e.key === "Enter" && !e.shiftKey) { e.preventDefault(); go(); } }}
          className="min-w-0 flex-1 resize-none rounded-md border bg-background px-2 py-1 text-sm disabled:opacity-60" />
        <Button size="sm" variant="outline" disabled={!!block || busy || !text.trim()} onClick={go}><Send aria-hidden className="size-4" />{say.send}</Button>
      </div>
      {block && <p className="text-xs text-muted-foreground">{block}</p>}
      {error && <p role="alert" className="text-xs text-tone-danger-fg">{error}</p>}
    </section>
  );
}
