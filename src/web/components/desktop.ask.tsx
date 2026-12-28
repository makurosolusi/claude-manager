import { useState } from "react";
import type { Ask } from "../../desktop/desktop.types.ts";
import { Button } from "@/components/ui/button.tsx";
import { SAY, type DesktopView, type Run } from "@/lib/desktop.ts";

/** The crop arrives as base64 JPEG, or as a whole data URL. */
const cropSrc = (crop: string): string => (crop.startsWith("data:") ? crop : `data:image/jpeg;base64,${crop}`);

/** The open question: what it is about and the answers. A Yes exists only where this viewer may give one. */
export function DesktopAsk({ ask, canAnswer, view, run }: { ask: Ask; canAnswer: boolean; view: DesktopView; run: Run }) {
  const t = SAY();
  const [broken, setBroken] = useState<string | null>(null);
  const question = t.question(t.verb[ask.verb], ask.name, ask.app);
  const busy = view.pending.has("answer");
  return (
    <div role="group" aria-label={question} className="flex flex-col gap-2 rounded-lg border border-tone-warning-border bg-tone-warning-bg/40 p-3">
      <p className="truncate text-xs text-muted-foreground" title={ask.agent.name}>{ask.agent.name}</p>
      {ask.crop && broken !== ask.id && (
        <img src={cropSrc(ask.crop)} alt={t.crop(ask.name)} onError={() => setBroken(ask.id)} className="max-h-32 max-w-full self-start rounded-md border object-contain" />
      )}
      <div className="flex flex-wrap items-center gap-2">
        {canAnswer && <Button disabled={busy} onClick={() => run("answer", { id: ask.id, yes: true })}>{t.yes}</Button>}
        <Button variant="outline" disabled={busy} onClick={() => run("answer", { id: ask.id, yes: false })}>{t.no}</Button>
        {!canAnswer && <p className="min-w-0 basis-48 text-sm">{t.onCard}</p>}
      </div>
    </div>
  );
}
