import { Check, Mars, Play, Square, Venus } from "lucide-react";
import { ActMark } from "@/components/act.mark.tsx";
import { ToneBadge } from "@/components/tone.badge.tsx";
import { Button } from "@/components/ui/button.tsx";
import { cn } from "@/lib/cn.ts";
import type { VoiceCard } from "@/lib/speech.gallery.ts";
import type { Preview } from "@/lib/speech.preview.play.ts";

// One voice: play it in place, see who it is, and Use it.

const GENDER = { female: { word: "Female", icon: Venus }, male: { word: "Male", icon: Mars } } as const;

export function VoiceCardView({ card: c, preview, write, busy, onUse }: { card: VoiceCard; preview: Preview; write: boolean; /** A choice is being saved. */ busy: boolean; onUse: (card: VoiceCard) => void }) {
  const playing = preview.playingKey === c.key;
  const loading = preview.loadingKey === c.key;
  const error = preview.error?.key === c.key ? preview.error.message : null;
  const Gender = c.gender ? GENDER[c.gender] : null;
  return (
    <li data-voice={c.voice} className={cn("flex min-w-0 flex-col gap-2 rounded-lg bg-foreground/[0.04] p-3 transition-colors", c.inUse && "bg-tone-info-bg/40", playing && "ring-2 ring-tone-info/40")}>
      <div className="flex min-w-0 items-center gap-3">
        <Button type="button" variant={playing ? "default" : "outline"} className="size-11 shrink-0 rounded-full p-0" aria-label={`${playing ? "Stop" : loading ? "Stop loading" : "Play"} a sample of ${c.name}`}
          aria-pressed={playing} disabled={!write} onClick={() => preview.play(c)}>
          {loading ? <ActMark act="speak" className="text-current" /> : playing ? <Square aria-hidden className="fill-current" /> : <Play aria-hidden className="translate-x-px" />}
        </Button>
        <span className="flex min-w-0 flex-1 flex-wrap items-center gap-1.5">
          <span className="truncate text-sm font-semibold text-foreground">{c.name}</span>
          {Gender && !c.name.startsWith(Gender.word) && <ToneBadge tone="neutral" icon={Gender.icon}>{Gender.word}</ToneBadge>}
          {c.style && <ToneBadge tone="neutral" icon={null}>{c.style}</ToneBadge>}
        </span>
        {c.inUse ? <ToneBadge tone="info" icon={Check}>In use</ToneBadge>
          : <Button type="button" size="sm" variant="outline" className="shrink-0 max-sm:min-h-11" disabled={!write || busy} aria-label={`Use ${c.name}`} onClick={() => onUse(c)}>Use</Button>}
      </div>
      {error && <p role="alert" className="break-words text-xs text-tone-danger-fg">{error}</p>}
    </li>
  );
}
