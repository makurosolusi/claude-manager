import type { ReactNode } from "react";
import { FAMILY_CLASSES } from "@/lib/color.tokens.ts";
import { cn } from "@/lib/cn.ts";
import { fmtModel } from "@/lib/format.ts";
import { FAMILY_ICON } from "@/lib/icon.map.ts";
import { modelFamily } from "@/lib/model.tier.ts";

/** 8px dot in the model's family colour (mark only; always next to a text label). */
export function ModelDot({ model, className }: { model: string; className?: string }) {
  return <span aria-hidden className={cn("inline-block size-2 shrink-0 rounded-full", FAMILY_CLASSES[modelFamily(model)].dot, className)} />;
}

/** The family's own picture in its colour (mark only; always next to a text label). */
export function ModelMark({ model, className }: { model: string; className?: string }) {
  const family = modelFamily(model);
  const Icon = FAMILY_ICON[family];
  return <Icon aria-hidden data-family={family} className={cn("size-3 shrink-0", FAMILY_CLASSES[family].text, className)} />;
}

/** Family picture + mono model id; `extra` (e.g. "+2") trails in muted text. */
export function ModelBadge({ model, extra }: { model: string; extra?: ReactNode }) {
  return (
    <span className="inline-flex max-w-full items-center gap-1.5 whitespace-nowrap" title={model}>
      <ModelMark model={model} />
      <span className="truncate font-mono text-xs">{fmtModel(model)}</span>
      {extra != null && <span className="text-xs text-muted-foreground">{extra}</span>}
    </span>
  );
}
