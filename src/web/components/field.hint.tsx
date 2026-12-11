import { Info } from "lucide-react";
import { Tooltip } from "@/components/ui/tooltip.tsx";

/** A small info icon whose plain-text help shows on hover or keyboard focus. */
export function FieldHint({ text, label }: { text: string; label: string }) {
  return (
    <Tooltip content={text} focusable side="bottom">
      <Info className="size-3.5 text-muted-foreground" aria-label={`About ${label}`} role="img" />
    </Tooltip>
  );
}
