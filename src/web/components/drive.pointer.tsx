import { useEffect, useState } from "react";
import { onPointMode, type PointMode } from "@/lib/companion.focus.ts";
import { SELECTED } from "@/lib/selected.style.ts";
import { Z } from "@/lib/layers.ts";

// T-857: the owner's point mode (Alt held): a reticle at the pointer and the chip "Manager sees: <label>".

export function OwnerPointer() {
  const [mode, setMode] = useState<PointMode | null>(null);
  useEffect(() => onPointMode(setMode), []);
  if (!mode) return null;
  return (
    <div aria-hidden="true" className={`pointer-events-none fixed left-0 top-0 ${Z.toast}`} style={{ transform: `translate(${Math.round(mode.x)}px, ${Math.round(mode.y)}px)` }}>
      <div className="-ml-3 -mt-3 size-6 rounded-full border-2 border-tone-info-fg" />
      <span className={`ml-4 mt-1 inline-block rounded-full border px-2 py-0.5 text-xs font-medium ${SELECTED}`}>
        {mode.label ? `Manager sees: ${mode.label}` : "Manager sees: nothing to name here"}
      </span>
    </div>
  );
}
