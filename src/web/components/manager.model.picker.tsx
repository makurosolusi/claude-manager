import type { MouseEvent } from "react";
import { Check } from "lucide-react";
import type { ManagerRecord } from "../../host/host.types.ts";
import { isChosen, MODEL_CHOICES } from "@/lib/budget.model.ts";

interface Props {
  manager: Pick<ManagerRecord, "model" | "mode">;
  busy: boolean;
  /** Class of one menu row (the session menu's own, so rows line up). */
  itemClass: string;
  /** `null` = back to the role default. The menu closes itself from the event. */
  onPick: (model: string | null, e: MouseEvent<HTMLButtonElement>) => void;
}

/** Haiku / Sonnet / Opus / Role default with a cost hint each; applies from the next turn (a terminal manager: within a few seconds, the mod pins it on each step). */
export function ManagerModelPicker({ manager: m, busy, itemClass, onPick }: Props) {
  return (
    <div role="group" aria-label="Model" className="flex flex-col border-t">
      <p className="px-3 pt-2 text-xs font-medium text-muted-foreground">
        Model <span className="font-normal">· {m.mode === "terminal" ? "applies within a few seconds" : "applies from the next turn"}</span>
      </p>
      {MODEL_CHOICES.map((c) => {
        const on = isChosen(c, m.model);
        return (
          <button key={c.label} type="button" role="menuitemradio" aria-checked={on} disabled={busy} className={itemClass} onClick={(e) => onPick(c.value, e)}>
            <span className="flex w-full items-center gap-2">
              <span className="flex-1">{c.label}</span>
              {on && <Check aria-hidden className="size-4" />}
            </span>
            <span className="text-xs text-muted-foreground">{c.hint}</span>
          </button>
        );
      })}
    </div>
  );
}
