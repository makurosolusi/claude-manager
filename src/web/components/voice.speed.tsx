import { Gauge } from "lucide-react";
import { SettingGroup } from "@/components/settings.generic.tsx";

// Settings › Voice: "Response speed", how fast the last spoken replies were (T-827). Reads `status.timing` of GET /api/voice
// (the host's voice.timing.ts records, oldest first); hidden when there is none, e.g. an older host or no spoken reply yet.

/** The turns the typical line is the median of. */
export const SPEED_TURNS = 10;
const MS_PER_S = 1000;

/** One spoken reply turn as the host reports it (epoch ms; null = not known). */
export interface SpeedTurn { ownerAt: number | null; firstDeltaAt: number; firstClipSentAt: number | null }
interface Gaps { heard: number | null; started: number | null; voice: number | null }

const num = (v: unknown): number | null => (typeof v === "number" && Number.isFinite(v) ? v : null);
/** The turns of `timing` that have the needed fields; anything else (an older or broken answer) is skipped. */
export function speedTurns(timing: unknown): SpeedTurn[] {
  if (!Array.isArray(timing)) return [];
  return timing.flatMap((t: Record<string, unknown> | null) => {
    const firstDeltaAt = num(t?.firstDeltaAt);
    return firstDeltaAt === null ? [] : [{ ownerAt: num(t?.ownerAt), firstDeltaAt, firstClipSentAt: num(t?.firstClipSentAt) }];
  });
}
const gap = (from: number | null, to: number | null) => (from !== null && to !== null && to >= from ? to - from : null);
const gapsOf = (t: SpeedTurn): Gaps => ({ heard: gap(t.ownerAt, t.firstDeltaAt), started: gap(t.ownerAt, t.firstClipSentAt), voice: gap(t.firstDeltaAt, t.firstClipSentAt) });
function median(xs: number[]): number | null {
  if (!xs.length) return null;
  const s = [...xs].sort((a, b) => a - b);
  const mid = Math.floor(s.length / 2);
  return s.length % 2 ? s[mid]! : (s[mid - 1]! + s[mid]!) / 2;
}
const medianGaps = (all: Gaps[]): Gaps => {
  const of = (k: keyof Gaps) => median(all.map((g) => g[k]).filter((v): v is number => v !== null));
  return { heard: of("heard"), started: of("started"), voice: of("voice") };
};
const secs = (ms: number) => `${(ms / MS_PER_S).toFixed(1)} s`;
/** "Heard in X s · Manager started speaking in Y s · Voice started Z s after his first words", the parts that are known. */
export function speedLine(g: Gaps): string | null {
  const parts = [
    g.heard !== null ? `Heard in ${secs(g.heard)}` : null,
    g.started !== null ? `Manager started speaking in ${secs(g.started)}` : null,
    g.voice !== null ? `Voice started ${secs(g.voice)} after his first words` : null,
  ].filter(Boolean);
  return parts.length ? parts.join(" · ") : null;
}

/** `status`: the host's voice.status answer; its `timing` is read defensively (the page's own type predates it). */
export function ResponseSpeed({ status }: { status: object | null | undefined }) {
  const turns = speedTurns(status && "timing" in status ? status.timing : undefined);
  const last = turns.length ? speedLine(gapsOf(turns[turns.length - 1]!)) : null;
  const recent = turns.slice(-SPEED_TURNS);
  const typical = recent.length > 1 ? speedLine(medianGaps(recent.map(gapsOf))) : null;
  if (!last && !typical) return null;
  return (
    <SettingGroup title="Response speed" icon={Gauge}>
      <dl data-spot="voice-speed" className="grid grid-cols-1 gap-x-4 gap-y-1 px-4 py-3 text-sm min-[360px]:grid-cols-[auto_minmax(0,1fr)]">
        {last && <div className="contents"><dt className="text-muted-foreground">Last reply</dt><dd className="min-w-0 break-words text-foreground">{last}</dd></div>}
        {typical && <div className="contents"><dt className="text-muted-foreground">Usually</dt><dd className="min-w-0 break-words text-foreground">{typical} <span className="text-muted-foreground">(median of the last {recent.length})</span></dd></div>}
      </dl>
    </SettingGroup>
  );
}
