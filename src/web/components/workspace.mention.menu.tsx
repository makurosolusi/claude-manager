import { useEffect, useLayoutEffect, useRef } from "react";
import { Face } from "@/components/inbox.list.tsx";
import { fbOptionId, ListOption } from "@/components/workspace.feedback.menu.tsx";
import { cn } from "@/lib/cn.ts";
import { HOST_STATUS_WORDS } from "@/lib/plain.words.ts";
import { THIS_COMPUTER, type ChoiceGroup, type ManagerChoice } from "@/lib/workspace.mention.manager.ts";

interface Props { listId: string; groups: readonly ChoiceGroup[]; lines: readonly string[]; active: number; onPick: (c: ManagerChoice) => void; onHover: (i: number) => void }

/** Tallest the menu grows, in px (24 rem), and the room it leaves under the window's top edge. */
const MAX_HEIGHT_PX = 384;
const TOP_GAP_PX = 8;

/** The highest point `el` is still seen at: the window's top, or lower where a scrolling parent cuts it off. */
function visibleTop(el: HTMLElement): number {
  let top = window.visualViewport?.offsetTop ?? 0;
  for (let p = el.parentElement; p; p = p.parentElement) if (getComputedStyle(p).overflowY !== "visible") top = Math.max(top, p.getBoundingClientRect().top);
  return top;
}

/** The menu grows upward from the box, so how tall it may be is what is left above it. */
function useFitAbove() {
  const ref = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const fit = () => {
      const el = ref.current;
      if (el) el.style.maxHeight = `${Math.min(MAX_HEIGHT_PX, el.getBoundingClientRect().bottom - visibleTop(el) - TOP_GAP_PX)}px`;
    };
    fit();
    window.addEventListener("resize", fit);
    window.visualViewport?.addEventListener("resize", fit);
    return () => {
      window.removeEventListener("resize", fit);
      window.visualViewport?.removeEventListener("resize", fit);
    };
  });
  return ref;
}

/** The `@` menu: managers to mention, grouped by project and device, and under them lines that only say something. */
export function ManagerMenu({ listId, groups, lines, active, onPick, onHover }: Props) {
  const box = useFitAbove();
  // A row the pointer is on is in view already; scrolling then would move the list under the pointer.
  const hovered = useRef<number | null>(null);
  useEffect(() => {
    if (hovered.current !== active) document.getElementById(fbOptionId(listId, active))?.scrollIntoView({ block: "nearest" });
    hovered.current = null;
  }, [active, listId]);
  const titleId = `${listId}-title`;
  let next = 0;
  return (
    <div ref={box} className="absolute right-0 bottom-full left-0 z-20 mb-2 flex max-h-96 flex-col rounded-xl border bg-popover text-popover-foreground shadow-md">
      <p id={titleId} className="shrink-0 border-b px-4 py-2 text-xs font-medium text-muted-foreground">Mention a manager</p>
      <ul id={listId} role="listbox" aria-labelledby={titleId} className="min-h-0 overflow-y-auto px-1 pb-1">
        {groups.map((g, gi) => (
          <li key={g.key} role="presentation">
            <ul role="group" aria-labelledby={`${listId}-group-${gi}`}>
              <li id={`${listId}-group-${gi}`} role="presentation" className="sticky top-0 z-10 flex h-8 items-center gap-2 bg-popover px-3 text-xs whitespace-nowrap">
                <span title={g.project} className="min-w-0 truncate font-semibold">{g.project}</span>
                {g.presence !== THIS_COMPUTER &&<span title={g.device} className="min-w-0 truncate text-muted-foreground">{g.device}</span>}
                <span className="flex shrink-0 items-center gap-1.5 text-muted-foreground">
                  <span aria-hidden className={cn("size-1.5 rounded-full", g.online ? "bg-tone-success" : "bg-muted-foreground/40")} />
                  {g.presence}
                </span>
              </li>
              {g.items.map((c) => {
                const i = next++;
                const state = Object.hasOwn(HOST_STATUS_WORDS, c.status) ? HOST_STATUS_WORDS[c.status as keyof typeof HOST_STATUS_WORDS] : null;
                return (
                  <ListOption key={c.handle} id={fbOptionId(listId, i)} active={i === active} className="scroll-mt-8 max-sm:gap-1.5" onPick={() => onPick(c)} onHover={() => { if (i !== active) { hovered.current = i; onHover(i); } }}>
                    <Face animal={c.animal} name={c.name} size={20} />
                    <span title={c.name} className="max-w-[40%] shrink-0 truncate">{c.name}</span>
                    <span title={c.task ?? undefined} className="min-w-0 flex-1 truncate text-xs text-muted-foreground">{c.task}</span>
                    {state && <span className="shrink-0 text-xs text-muted-foreground">{state}</span>}
                  </ListOption>
                );
              })}
              {g.more > 0 && <li role="presentation" className="px-3 py-1 text-xs text-muted-foreground">{g.more} more: type a name</li>}
            </ul>
          </li>
        ))}
        <li role="presentation">
          <div role="status">
            {lines.map((line) => <p key={line} title={line} className="flex min-h-9 items-center px-3 py-1.5 text-sm text-muted-foreground max-sm:min-h-11"><span className="truncate">{line}</span></p>)}
          </div>
        </li>
      </ul>
    </div>
  );
}
