import { Check, Circle, Hourglass, Lightbulb, X, type LucideIcon } from "lucide-react";
import { spentWays } from "../../rethink/rethink.spent.ts";
import type { NoteView, RethinkView, Source, WayState } from "../../rethink/rethink.types.ts";
import { Pager, useCardPager } from "@/components/pager.tsx";
import { SourceList } from "@/components/sources.chip.tsx";
import { Badge } from "@/components/ui/badge.tsx";
import { Button } from "@/components/ui/button.tsx";
import { Popover } from "@/components/ui/popover.tsx";
import { cn } from "@/lib/cn.ts";
import { TONE_CLASSES, type ToneKey } from "@/lib/color.tokens.ts";
import { fmtDayYear, fmtTime } from "@/lib/format.ts";
import { hostOf, type LinkCard } from "@/lib/markdown.sources.ts";
import { REQUEST_WORDS } from "@/lib/requests.words.ts";
import { taskText } from "@/lib/workspace.team.ts";

const WAY_LOOK: Record<WayState, [ToneKey, LucideIcon]> = {
  trying: ["neutral", Hourglass], worked: ["success", Check], failed: ["neutral", X], open: ["neutral", Circle],
};

/** Only an http(s) address is ever a link; old data may hold anything. */
const isWebLink = (url: string) => /^https?:\/\//i.test(url) && URL.canParse(url);

function Sources({ sources, hidePaths }: { sources: Source[]; hidePaths: boolean | undefined }) {
  const t = REQUEST_WORDS();
  const linked = sources.filter((s) => isWebLink(s.url));
  const plain = sources.filter((s) => !isWebLink(s.url));
  const day = (s: Source) => {
    const shown = fmtDayYear(s.date);
    return taskText(shown === s.date ? shown : t.published(shown), hidePaths); // only a real day was "published"
  };
  const cards = new Map<string, LinkCard>(linked.map((s) => [s.url, {
    url: s.url, site: hostOf(s.url), title: taskText(s.says, hidePaths), description: day(s), from: "page",
  }]));
  const label = t.sourceCount(sources.length);
  return (
    <Popover label={label} trigger={({ popoverTarget, "aria-expanded": expanded }) => (
      <Button type="button" size="xs" variant="outline" className="self-start max-sm:h-11" popoverTarget={popoverTarget} aria-expanded={expanded} aria-haspopup="dialog">{label}</Button>
    )}>
      {linked.length > 0 && <SourceList sources={linked.map((s) => ({ label: s.says, href: s.url }))} cards={cards} />}
      {plain.length > 0 && (
        <ul className="m-0 flex w-80 max-w-[calc(100vw-1rem)] list-none flex-col gap-1.5 px-3 py-2 text-left text-sm break-words">
          {plain.map((s, i) => (
            <li key={i} className="min-w-0">
              <p className="font-medium">{taskText(s.says, hidePaths)}</p>
              <p className="text-xs text-muted-foreground">{taskText(s.url, hidePaths)} · {day(s)}</p>
            </li>
          ))}
        </ul>
      )}
    </Popover>
  );
}

function Ways({ ways, hidePaths }: { ways: NoteView["ways"]; hidePaths: boolean | undefined }) {
  const t = REQUEST_WORDS();
  return (
    <ul className="flex flex-col gap-1">
      {ways.map((w) => {
        const [tone, Icon] = WAY_LOOK[w.state];
        return (
          <li key={w.n} className="flex min-w-0 items-start gap-1.5">
            <Icon aria-hidden className={cn("mt-0.5 size-3.5 shrink-0", TONE_CLASSES[tone].text)} />
            <div className="min-w-0 flex-1 break-words">
              <p>{taskText(w.name, hidePaths)} {w.unusual && <><Badge variant="outline">{t.unusualWay}</Badge>{" "}</>}<span className="text-xs text-muted-foreground">{t.chance(w.chance)} · {t.wayState[w.state]}</span></p>
              {w.learned && <p className="text-xs text-muted-foreground">{taskText(w.learned, hidePaths)}</p>}
            </div>
          </li>
        );
      })}
    </ul>
  );
}

/** How the manager stopped patching and thought again, newest first: each note with its ways, and each "not a loop". */
export function ThoughtAgain({ view, hidePaths, ended }: { view: RethinkView; hidePaths: boolean | undefined; ended: boolean }) {
  const t = REQUEST_WORDS();
  const entries = [
    ...view.notes.map((note) => ({ at: note.at, key: `note:${note.id}`, note, why: "" })),
    ...view.skips.map((s, i) => ({ at: s.at, key: `skip:${s.at}:${i}`, note: null, why: s.why })),
  ].sort((a, b) => b.at - a.at);
  const { visible, pager } = useCardPager(entries);
  const newest = entries.find((e) => e.note)?.note ?? null;
  const next = ended ? null : spentWays(newest, entries.find((e) => !e.note)?.at ?? 0);
  if (entries.length === 0) return null;
  return (
    <section aria-label={t.thoughtAgain} className="flex flex-col gap-1.5 px-3 pt-3">
      <h4 className="flex items-center gap-1.5 text-xs font-medium text-muted-foreground"><Lightbulb aria-hidden className="size-3.5 shrink-0 text-muted-foreground" />{t.thoughtAgain}</h4>
      <ul className="flex flex-col gap-3">
        {visible.map(({ at, key, note, why }) => (
          <li key={key} className="flex min-w-0 flex-col gap-1.5 text-sm break-words">
            <time dateTime={new Date(at).toISOString()} className="text-xs text-muted-foreground">{fmtTime(at)}</time>
            {note ? (
              <>
                <p><span className="font-medium">{t.rootCause}</span> {taskText(note.rootCause, hidePaths)}</p>
                <Ways ways={note.ways} hidePaths={hidePaths} />
                {next && note === newest && <p><span className="font-medium">{t.nextLabel}</span> {t.spent[next]}</p>}
                {note.sources.length > 0 && <Sources sources={note.sources} hidePaths={hidePaths} />}
                {note.linksUnchecked && <p className="text-xs text-muted-foreground">{t.linksUnchecked}</p>}
              </>
            ) : <p><span className="font-medium">{t.notLoop}</span> {taskText(why, hidePaths)}</p>}
          </li>
        ))}
      </ul>
      <Pager {...pager} label={t.thoughtAgain} />
    </section>
  );
}
