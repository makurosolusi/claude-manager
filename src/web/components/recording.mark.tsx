import { Pause } from "lucide-react";
import { ActMark } from "@/components/act.mark.tsx";
import type { RecPhase } from "@/lib/rec.recorder.ts";

/** The state of a recording: moving sound bars while it records, an arrow into a tray while it is saved, still pause bars while paused. */
export function RecMark({ phase }: { phase: RecPhase }) {
  if (phase === "paused") return <Pause aria-hidden className="size-3 flex-none fill-current text-tone-danger" />;
  if (phase === "stopping") return <ActMark act="save" size={12} />;
  return <ActMark act="speak" size={12} className="text-tone-danger-fg" />;
}
