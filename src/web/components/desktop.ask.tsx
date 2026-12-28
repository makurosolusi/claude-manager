import { useState } from "react";
import type { Ask } from "../../desktop/desktop.types.ts";
import { Lightbox, type LightboxImage } from "@/components/chat.lightbox.tsx";
import { PictureButton } from "@/components/picture.button.tsx";
import { Button } from "@/components/ui/button.tsx";
import { askLine, SAY, SEEN_URL, seenPicture, type DesktopView, type Run } from "@/lib/desktop.ts";

/** The crop arrives as base64 JPEG, or as a whole data URL. */
const cropSrc = (crop: string): string => (crop.startsWith("data:") ? crop : `data:image/jpeg;base64,${crop}`);

/** The open question: what it is about and the answers. A Yes exists only where this viewer may give one. */
export function DesktopAsk({ ask, canAnswer, view, run }: { ask: Ask; canAnswer: boolean; view: DesktopView; run: Run }) {
  const t = SAY();
  const [broken, setBroken] = useState<string | null>(null);
  // Kept as it was pressed: the next status read may name a newer picture.
  const [viewed, setViewed] = useState<LightboxImage | null>(null);
  const seen = view.status?.seen;
  const enlarge = () => setViewed(seenPicture(seen ? `${SEEN_URL}?at=${seen.at}` : cropSrc(ask.crop!), t.crop(ask.name)));
  const question = askLine(ask.verb, ask.name, ask.app);
  const busy = view.pending.has("answer");
  return (
    <div role="group" aria-label={question} className="flex flex-col gap-2 rounded-lg border border-tone-warning-border bg-tone-warning-bg/40 p-3">
      {/* The picture sits beside the words on a wide screen, so what is below starts higher. */}
      <div className="flex flex-col gap-2 sm:flex-row sm:items-start">
        <div className="flex min-w-0 flex-1 flex-col gap-2">
          {/* Nothing is cut or scrolls inside: what he allows is all in sight, above the answers. */}
          <p className="break-words text-base font-medium leading-6">{question}</p>
          {/* The holder's name already stands above the card. */}
          {ask.agent.name !== view.status?.user?.name && <p className="break-words text-xs text-muted-foreground">{ask.agent.name}</p>}
          {ask.detail && <p className="whitespace-pre-wrap break-words text-sm leading-5">{t.detailLine(ask.detail)}</p>}
        </div>
        {ask.crop && broken !== ask.id && (
          <PictureButton name={t.crop(ask.name)} onOpen={enlarge} pinned className="w-full rounded-md border sm:w-auto sm:max-w-[45%] sm:shrink-0">
            <img src={cropSrc(ask.crop)} alt={t.crop(ask.name)} onError={() => setBroken(ask.id)} className="max-h-[60vh] w-full min-w-0 object-contain sm:max-h-56 sm:w-auto sm:max-w-full" />
          </PictureButton>
        )}
      </div>
      {viewed && <Lightbox images={[viewed]} start={0} onClose={() => setViewed(null)} />}
      <div className="flex flex-wrap items-center gap-2">
        {canAnswer && <Button disabled={busy} onClick={() => run("answer", { id: ask.id, yes: true })}>{t.yes}</Button>}
        <Button variant="outline" disabled={busy} onClick={() => run("answer", { id: ask.id, yes: false })}>{t.no}</Button>
        {!canAnswer && <p className="min-w-0 grow basis-48 text-sm">{t.onCard}</p>}
      </div>
    </div>
  );
}
