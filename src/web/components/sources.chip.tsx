import { useState, type MouseEvent, type ReactNode } from "react";
import { LinkMenu } from "@/components/chat.link.tsx";
import { Popover } from "@/components/ui/popover.tsx";
import { goesDirect } from "@/lib/chat.links.open.ts";
import { hostOf, type LinkCard, type Source } from "@/lib/markdown.sources.ts";
import { words } from "../../lang/lang.ts";

const SAY = words(
  { sources: "Sources", named: (n: number, sites: string) => `${n} sources: ${sites}` },
  { sources: "Sumber", named: (n, sites) => `${n} sumber: ${sites}` },
);

/** One row per source: icon, site, title and quote when known, else site and address. A plain click shows the chat's ways to open it. */
export function SourceList({ sources, cards }: { sources: Source[]; cards?: ReadonlyMap<string, LinkCard> }): ReactNode {
  const [picked, setPicked] = useState<number | null>(null);
  const pick = (e: MouseEvent, row: number) => {
    if (goesDirect(e) || e.shiftKey || e.button !== 0) return;
    e.preventDefault();
    setPicked((at) => (at === row ? null : row));
  };
  return (
    <ul className="m-0 flex w-80 max-w-[calc(100vw-1rem)] list-none flex-col p-1 text-left text-sm leading-5">
      {sources.map(({ href }, row) => {
        const card = cards?.get(href);
        const icon = card?.icon?.startsWith("data:image/") ? card.icon : undefined; // the browser never loads a third-party picture
        return (
          <li key={row} className="min-w-0">
            <a href={href} target="_blank" rel="noopener noreferrer" aria-haspopup="menu" aria-expanded={picked === row} onClick={(e) => pick(e, row)}
              className="flex min-h-8 flex-col justify-center rounded-sm px-2 py-1.5 no-underline hover:bg-accent focus-ring-inset max-sm:min-h-touch">
              <span className="flex min-w-0 items-center gap-1.5 text-xs text-muted-foreground">
                {icon && <img src={icon} alt="" className="size-3.5 shrink-0 rounded-xs" />}
                <span className="truncate">{card?.site || hostOf(href)}</span>
              </span>
              {card?.title && <span className="truncate font-medium">{card.title}</span>}
              {card?.description ? <span className="line-clamp-2 break-words text-muted-foreground">{card.description}</span> : <span className="truncate text-xs text-muted-foreground">{href}</span>}
            </a>
            {picked === row && <LinkMenu url={href} />}
          </li>
        );
      })}
    </ul>
  );
}

/** A run of source links as one calm chip ("Tirto.id +1") that opens their list; no taller than the line it ends. */
export function SourcesChip({ sources }: { sources: Source[] }) {
  const hosts = sources.map((s) => hostOf(s.href));
  const first = hosts[0]!;
  return (
    <Popover label={SAY().sources} trigger={({ popoverTarget, "aria-expanded": expanded }) => (
      <button type="button" popoverTarget={popoverTarget} aria-expanded={expanded} aria-haspopup="dialog" aria-label={SAY().named(sources.length, hosts.join(", "))}
        data-card="sources" data-card-value={JSON.stringify(sources)}
        className="relative inline-flex max-w-full items-center gap-1 rounded-full bg-muted px-2 align-baseline text-xs leading-5 whitespace-nowrap text-muted-foreground hover:bg-accent hover:text-accent-foreground focus-ring max-sm:after:absolute max-sm:after:inset-x-0 max-sm:after:-inset-y-2.5">
        <span className="max-w-48 truncate">{first.charAt(0).toUpperCase() + first.slice(1)}</span>
        <span>+{sources.length - 1}</span>
      </button>
    )}>
      <SourceList sources={sources} />
    </Popover>
  );
}
