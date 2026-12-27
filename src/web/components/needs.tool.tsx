import type { NeedRow } from "@/lib/overview.suggest.ts";
import { usePrivacy } from "@/lib/privacy.ts";
import { cn } from "@/lib/cn.ts";

const LINE = "text-xs [overflow-wrap:anywhere] text-muted-foreground";

/** Where a tool was made. Said only once it is known that project names are not hidden. */
function MadeIn({ text, className }: { text: string; className: string }) {
  return usePrivacy() === false ? <p className={cn(LINE, className)}>{text}</p> : null;
}

/** On a tool's card, above what it may reach: what it does (`whole`: he asked for all of it) and where it was made. */
export function ToolSays({ purpose, madeIn, whole, className }: Pick<NeedRow, "purpose" | "madeIn"> & { whole: boolean; className: string }) {
  return (
    <>
      {purpose && <p className={cn(LINE, className)}>{whole ? purpose.whole : purpose.short ?? purpose.whole}</p>}
      {madeIn && <MadeIn text={madeIn} className={className} />}
    </>
  );
}
