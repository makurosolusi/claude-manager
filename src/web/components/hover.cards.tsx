// The one host of the chat's hover cards (docs/plans/hover-cards.md). Only this part loads at first; the card's code comes with
// the first pointed-at target.
import { useEffect, useRef, useState, type ReactNode } from "react";
import type { HoverData } from "@/components/hover.card.body.tsx";
import { bindHover, hoverIntent, type HoverIntent } from "@/lib/hover.intent.ts";
import { lazyPage } from "@/lib/lazy.page.tsx";

const HoverCard = lazyPage("HoverCard", () => import("@/components/hover.card.body.tsx").then((m) => m.HoverCard), { quiet: true });
const wanted = () => void HoverCard.preload().catch((err: Error) => console.warn(`hover card: ${err.message}`));

/** Wraps the chat's scroll box; pointing at something in it that opens shows one card saying what it is. */
export function HoverCards({ data, children }: { data: HoverData; children: ReactNode }) {
  const root = useRef<HTMLDivElement>(null);
  const card = useRef<HTMLDivElement>(null);
  const intent = useRef<HoverIntent<HTMLElement>>(null);
  const [shown, setShown] = useState<{ target: HTMLElement; n: number } | null>(null);
  useEffect(() => {
    let n = 0;
    const hover = hoverIntent<HTMLElement>((target) => setShown(target && { target, n: ++n }));
    intent.current = hover;
    return bindHover(root.current!, hover, { card: () => card.current, wanted });
  }, []);
  return (
    <>
      <div ref={root} className="contents">{children}</div>
      {shown && <HoverCard key={shown.n} target={shown.target} data={data} cardRef={card} onStay={() => intent.current?.stay()} onLeave={() => intent.current?.leave()} onGone={() => intent.current?.close()} />}
    </>
  );
}
