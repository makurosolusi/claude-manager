import { useEffect, useRef, useState } from "react";
import { AudioLines, Check, ListMusic, Play, RotateCcw, Square, X } from "lucide-react";
import { ActMark } from "@/components/act.mark.tsx";
import { Button } from "@/components/ui/button.tsx";
import { cn } from "@/lib/cn.ts";
import { fmtMs } from "@/lib/speech.client.ts";
import type { VoiceCard } from "@/lib/speech.gallery.ts";
import { HERE } from "@/lib/speech.here.ts";
import { costWords, sampleText } from "@/lib/speech.models.client.ts";
import type { Preview, PreviewCard, PreviewPlay, PreviewState } from "@/lib/speech.preview.play.ts";

// Settings › Voice › Speaking › mini player: sticky at the bottom of the screen once a sample was played or a voice added
// to compare. It says what is playing (or was), what it cost, Stop or Replay, Use this voice, and the compare tray that
// plays its voices one after another from one click. Nothing starts on its own.

/** "Harper · MAI Voice 2.1 Flash · replays free" / "… · ≈ $0.0010 · 1.2 s". */
export function lastWords(last: PreviewPlay): string {
  const cost = last.cached ? "replays free" : costWords(last.usd, { approx: true, here: last.card.id === HERE });
  return [last.card.name, last.card.modelName, cost, last.cached ? "" : fmtMs(last.ms)].filter(Boolean).join(" · ");
}

/** What the tray's first plays cost at most: the sample sentence at each model's per-character price; null when one is unknown. */
export function trayUsd(cards: readonly VoiceCard[], lang: string): number | null {
  const chars = sampleText(lang).length;
  let usd = 0;
  for (const c of cards) {
    if (c.price?.unit !== "mchar") return null;
    usd += (c.price.usd * chars) / 1_000_000;
  }
  return usd;
}

export interface MiniPlayerProps {
  preview: Preview;
  /** The compare tray, in play order (at most COMPARE_MAX). */
  compare: readonly VoiceCard[];
  onUse: (card: PreviewCard) => void;
  /** The card key in use, so its Use reads "In use". */
  usingKey: string | null;
  write: boolean;
  /** The spoken language: the sample sentence the tray's price is counted on. */
  lang: string;
  onRemove: (card: VoiceCard) => void;
}

export interface TurnStep { turn: number | null; heard: boolean; play: VoiceCard | null }

/** One step of Play in turn (pure): `heard` = the current voice has started. When it stops, the next one plays; an error,
 * another voice playing or the end of the tray ends the turn. */
export function turnStep(turn: number | null, heard: boolean, compare: readonly VoiceCard[], s: Pick<PreviewState, "playingKey" | "loadingKey" | "error">): TurnStep {
  const card = turn === null ? undefined : compare[turn];
  if (turn === null || !card) return { turn: null, heard: false, play: null };
  if (s.playingKey === card.key || s.loadingKey === card.key) return { turn, heard: true, play: null };
  if (!heard) return { turn, heard, play: null };
  const next = compare[turn + 1];
  if (s.error?.key === card.key || s.playingKey || s.loadingKey || !next) return { turn: null, heard: false, play: null };
  return { turn: turn + 1, heard: false, play: next };
}

/** Plays the tray in turn (turnStep on every player change). */
function useTurn(preview: Preview, compare: readonly VoiceCard[]) {
  const [turn, setTurn] = useState<number | null>(null);
  const heard = useRef(false);
  const { playingKey, loadingKey, error, play } = preview;
  useEffect(() => {
    const step = turnStep(turn, heard.current, compare, { playingKey, loadingKey, error });
    heard.current = step.heard;
    if (step.turn !== turn) setTurn(step.turn);
    if (step.play) play(step.play);
  }, [turn, playingKey, loadingKey, error, compare, play]);
  const start = () => {
    if (!compare.length) return;
    preview.stop();
    heard.current = false;
    setTurn(0);
    play(compare[0]!);
  };
  const end = () => { setTurn(null); preview.stop(); };
  return { turn, start, end };
}

export function MiniPlayer({ preview, compare, onUse, usingKey, write, lang, onRemove }: MiniPlayerProps) {
  const { turn, start, end } = useTurn(preview, compare);
  const { last } = preview;
  const busy = preview.playingKey ?? preview.loadingKey;
  if (!last && !busy && !compare.length) return null;
  const now = busy ? (compare.find((c) => c.key === busy) ?? (last?.card.key === busy ? last.card : null)) : last?.card ?? null;
  const loading = !!preview.loadingKey;
  const tray = trayUsd(compare, lang);
  const inUse = !!now && now.key === usingKey;
  return (
    <div role="region" aria-label="Voice player"
      className="sticky bottom-(--status-bar) z-10 flex flex-col gap-2 border-t bg-card/95 px-4 pt-3 pb-[calc(0.75rem+env(safe-area-inset-bottom))] shadow-[0_-4px_12px_-6px_rgb(0_0_0/0.15)] backdrop-blur supports-[backdrop-filter]:bg-card/85">
      {now && (
        <div className="flex min-w-0 items-center gap-3">
          <Button type="button" variant={busy ? "default" : "outline"} className="size-11 shrink-0 rounded-full p-0"
            aria-label={busy ? `Stop ${now.name}` : `Replay ${now.name}`} onClick={() => (busy ? end() : preview.play(now))}>
            {loading ? <ActMark act="speak" className="text-current" /> :busy ? <Square aria-hidden className="fill-current" /> : <RotateCcw aria-hidden />}
          </Button>
          <div role="status" className="flex min-w-0 flex-1 flex-col">
            <span className="flex items-center gap-1.5 text-xs text-muted-foreground">
              {!loading && (busy ? <ActMark act="speak" /> : <AudioLines aria-hidden className="size-3.5" />)}
              {loading ? "Loading" : busy ? "Playing" : "Last played"}{turn !== null && ` · ${turn + 1} of ${compare.length}`}
            </span>
            <span className="truncate text-sm font-medium text-foreground">
              {last && last.card.key === now.key ? lastWords(last) : `${now.name} · ${now.modelName}`}
            </span>
          </div>
          <Button type="button" size="sm" variant={inUse ? "secondary" : "default"} className="shrink-0 max-sm:min-h-11" disabled={!write || inUse}
            aria-label={inUse ? `${now.name} is in use` : `Use ${now.name}`} onClick={() => onUse(now)}>
            {inUse ? <><Check aria-hidden />In use</> : "Use this voice"}
          </Button>
        </div>
      )}
      {preview.error && <p role="alert" className="break-words text-xs text-tone-danger-fg">{preview.error.message}</p>}
      {compare.length > 0 && (
        <div className="flex min-w-0 flex-col gap-2 sm:flex-row sm:items-center">
          <span className="flex shrink-0 items-center gap-1.5 text-xs font-medium text-muted-foreground"><ListMusic aria-hidden className="size-3.5" />Compare</span>
          <ul aria-label="Voices to compare" className="-mx-1 flex min-w-0 flex-1 gap-1.5 overflow-x-auto px-1 py-0.5">
            {compare.map((c, i) => (
              <li key={c.key} className={cn("inline-flex min-h-11 shrink-0 items-center gap-0.5 rounded-full bg-foreground/[0.06] pr-0.5 pl-1 text-sm sm:min-h-9",
                (preview.playingKey === c.key || preview.loadingKey === c.key) && "bg-tone-info-bg text-tone-info-fg")}>
                <Button type="button" variant="ghost" size="sm" className="h-auto min-h-10 rounded-full px-2 sm:min-h-8" aria-label={`Play ${c.name} (${i + 1} of ${compare.length})`}
                  onClick={() => preview.play(c)}>
                  <Play aria-hidden className="size-3.5" /><span className="max-w-32 truncate">{c.name}</span>
                </Button>
                <Button type="button" variant="ghost" size="sm" className="size-10 rounded-full p-0 sm:size-8" aria-label={`Remove ${c.name} from compare`} onClick={() => onRemove(c)}>
                  <X aria-hidden className="size-3.5" />
                </Button>
              </li>
            ))}
          </ul>
          <Button type="button" size="sm" variant="outline" className="shrink-0 max-sm:min-h-11" disabled={!write || compare.length < 2}
            onClick={() => (turn === null ? start() : end())}>
            {turn === null ? <><Play aria-hidden />Play in turn{tray !== null && tray > 0 && ` (up to ${costWords(tray, { approx: true })})`}</> : <><Square aria-hidden />Stop</>}
          </Button>
        </div>
      )}
    </div>
  );
}
