// One suggestion's row, shared by the pages that advise.
import type { ReactNode } from "react";
import type { LucideIcon } from "lucide-react";
import { CardActions, type CardMenuItem } from "@/components/card.actions.tsx";
import { SmartRow } from "@/components/smart.row.tsx";
import type { ToneKey } from "@/lib/color.tokens.ts";

/** One suggestion's frame; knows nothing of what is suggested. `children` opens under the row. */
export function AdviceRow({ name, gain, why, tone, Icon, main, more, moreLabel, children }: {
  name: string; gain: string; why: string; tone: ToneKey; Icon: LucideIcon; main?: ReactNode; more?: readonly CardMenuItem[]; moreLabel: string; children?: ReactNode;
}) {
  return (
    // On a phone the reason and the gain wrap instead of being cut.
    <li className="min-w-0 py-1 max-sm:[&_.line-clamp-2]:line-clamp-none max-sm:[&_.truncate]:whitespace-normal">
      <SmartRow name={name} sub={gain} sentence={{ text: why, tone, Icon, quiet: true }} actions={<CardActions main={main} more={more} moreLabel={moreLabel} />} />
      {children}
    </li>
  );
}
