import { useState } from "react";
import { ArrowRight, ArrowRightLeft, ExternalLink, X } from "lucide-react";
import { AgentAvatar } from "@/components/agent.avatar.tsx";
import { Popover } from "@/components/ui/popover.tsx";
import { Tooltip } from "@/components/ui/tooltip.tsx";
import { closeMenu, FOCUS } from "@/components/workspace.header.tsx";
import { Face } from "@/components/workspace.team.tsx";
import { TeamFace, TeamSwitcher } from "@/components/workspace.team.switcher.tsx";
import { fmtModel, fmtUsd, plural } from "@/lib/format.ts";
import type { AgentKey } from "@/lib/workspace.model.ts";
import { askDirectly, HOW_IT_WORKS, MANAGER_LINE, TEAMS_DOC_URL, type Hero, type HeroBot } from "@/lib/workspace.hero.ts";

const PILL = `inline-flex h-8 flex-none items-center gap-1.5 rounded-full border bg-background px-3 text-[13px] font-medium hover:bg-accent aria-expanded:bg-accent max-sm:h-11 ${FOCUS}`;
/** localStorage key: the "How it works" strip was dismissed. */
export const HOW_DISMISSED_KEY = "cm-workspace-how-dismissed";

/** One bot in the face row: hover tells what it is good for, a click or tap opens its card with "Ask <bot> directly". On phones only the face shows, 44 px. */
function BotButton({ bot: b, busy, onAsk }: { bot: HeroBot; busy: boolean; onAsk: (text: string) => void }) {
  return (
    <li className="min-w-0">
      <Popover label={`${b.nickname}, ${b.name}`} trigger={(p) => (
        <Tooltip side="top" content={b.goodFor ? `Good for: ${b.goodFor}` : b.name}>
          <button type="button" aria-haspopup="dialog" aria-label={`${b.nickname}, ${b.name}${busy ? ", busy in another chat" : ""}`} {...p}
            className={`group flex w-24 flex-col items-center gap-1 rounded-xl px-1 py-2 text-center hover:bg-accent aria-expanded:bg-accent motion-safe:transition-colors max-sm:size-11 max-sm:justify-center max-sm:p-0 ${FOCUS}`}>
            <span className="max-sm:hidden"><Face role={b.name} size={40} working={busy} className="motion-safe:transition-transform motion-safe:group-hover:-translate-y-0.5" /></span>
            <span className="sm:hidden"><Face role={b.name} size={32} working={busy} /></span>
            <span className="w-full truncate text-xs font-medium max-sm:hidden">{b.nickname}</span>
            <span className="w-full truncate text-[11px] text-muted-foreground max-sm:hidden">{b.nickname === b.name ? fmtModel(b.model) : `${b.name} · ${fmtModel(b.model)}`}</span>
          </button>
        </Tooltip>
      )}>
        <div className="flex w-72 flex-col gap-2 p-3">
          <div className="flex items-center gap-3">
            <AgentAvatar role={b.name} size={48} decorative />
            <div className="min-w-0">
              <p className="truncate text-sm font-semibold">{b.nickname}</p>
              <p className="truncate text-xs text-muted-foreground">{b.name} · {fmtModel(b.model)}{busy && " · busy now"}</p>
            </div>
          </div>
          {b.job && <p className="text-sm">{b.job}</p>}
          {b.goodFor && b.goodFor !== b.job && <p className="text-xs text-muted-foreground">Good for: {b.goodFor}</p>}
          <button type="button" onClick={(e) => closeMenu(e, () => onAsk(askDirectly(b)))}
            className={`mt-1 inline-flex h-9 items-center justify-center gap-1.5 rounded-md bg-primary px-3 text-sm font-medium text-primary-foreground hover:bg-primary/90 max-sm:h-11 ${FOCUS}`}>
            Ask {b.nickname} directly<ArrowRight aria-hidden className="size-4" />
          </button>
        </div>
      </Popover>
    </li>
  );
}

interface HeroProps {
  hero: Hero;
  cards: Hero[];
  onPick: (key: AgentKey) => void;
  /** Agents busy in other chats right now. */
  busy: ReadonlySet<string>;
  /** Today's spend of this team; undefined while unknown. */
  spendUsd?: number;
  /** Puts text in the composer. */
  onAsk: (text: string) => void;
}

/** "Your team" on the new-chat screen: the manager large, the bots as a face row, live state, the team switcher, and plain Claude as a small opt-out. Collapses to a bar on phones. */
export function TeamHero({ hero, cards, onPick, busy, spendUsd, onAsk }: HeroProps) {
  const m = hero.manager;
  const busyBots = hero.bots.filter((b) => busy.has(b.name)).length + (hero.agent && busy.has(hero.agent) ? 1 : 0);
  return (
    <section aria-label={m ? `Your team: ${hero.name}` : hero.pending ? "Your team" : "Plain Claude"} aria-busy={hero.pending === "loading" || undefined} className="flex flex-col gap-4 rounded-2xl border bg-card p-5 shadow-sm max-sm:gap-3 max-sm:p-3">
      <div className="flex items-start gap-4 max-sm:items-center max-sm:gap-3">
        <span className="max-sm:hidden"><TeamFace hero={hero} size={72} /></span>
        <span className="sm:hidden"><TeamFace hero={hero} size={40} /></span>
        <div className="flex min-w-0 flex-1 flex-col gap-0.5">
          <p className="text-xs font-medium tracking-wide text-muted-foreground uppercase max-sm:hidden">{m || hero.pending ? "Your team" : "No team"}</p>
          <h2 className="truncate text-xl font-semibold tracking-tight max-sm:text-base">{m ? `${m.nickname} · ${hero.name}` : hero.name}</h2>
          {(m || hero.purpose) && <p className="text-sm text-muted-foreground max-sm:hidden">{m ? `${m.title}. ${MANAGER_LINE}` : hero.purpose}</p>}
          {m && <p className="truncate text-xs text-muted-foreground sm:hidden">{plural(hero.bots.length, "bot")}{busyBots > 0 && ` · ${busyBots} busy`}</p>}
        </div>
        <Popover align="end" label="Choose a team" trigger={(p) => (
          <button type="button" aria-haspopup="dialog" aria-label={`Team: ${hero.name}. Switch team`} {...p} className={PILL}>
            <ArrowRightLeft aria-hidden className="size-3.5" /><span className="max-sm:sr-only">{m || hero.pending ? "Switch team" : "Pick a team"}</span>
          </button>
        )}>
          <TeamSwitcher cards={cards} value={hero.key} onPick={onPick} />
        </Popover>
      </div>
      {m && hero.bots.length > 0 && (
          <ul aria-label="Bots on this team" className="-mx-1 flex flex-wrap gap-1 max-sm:gap-0">
            {hero.bots.map((b) => <BotButton key={b.name} bot={b} busy={busy.has(b.name)} onAsk={onAsk} />)}
          </ul>
      )}
      {m && hero.bots.length === 0 && <p className="text-sm text-muted-foreground">This team has no bots yet. Add some on the <a href="#/divisions" className="underline underline-offset-2">Divisions page</a>.</p>}
      {m && (
        <p role="status" className="flex flex-wrap items-center gap-x-3 gap-y-1 border-t pt-3 text-xs text-muted-foreground tabular-nums max-sm:hidden">
          <span className="inline-flex items-center gap-1.5">
            <span aria-hidden className={busyBots ? "size-2 rounded-full bg-tone-info-fg motion-safe:animate-pulse" : "size-2 rounded-full bg-muted-foreground/40"} />
            {busyBots ? `${busyBots} busy in other chats right now` : "Everyone is free"}
          </span>
          {spendUsd !== undefined && <span>{fmtUsd(spendUsd)} spent by this team today</span>}
        </p>
      )}
      {m && (
        <p className="text-xs text-muted-foreground">
          Just a quick question? <button type="button" onClick={() => onPick("claude")} className={`rounded-sm underline underline-offset-2 hover:text-foreground max-sm:min-h-11 ${FOCUS}`}>Use plain Claude</button> (one Claude, no team).
        </p>
      )}
    </section>
  );
}

const readDismissed = () => { try { return localStorage.getItem(HOW_DISMISSED_KEY) === "1"; } catch { return false; } }; // no storage: show it

/** One line on what happens when you send to a team; dismissible, and the choice is kept on this device. */
export function HowItWorks() {
  const [gone, setGone] = useState(readDismissed);
  if (gone) return null;
  const dismiss = () => {
    setGone(true);
    try { localStorage.setItem(HOW_DISMISSED_KEY, "1"); } catch { /* private mode or quota: it shows again next visit */ }
  };
  return (
    <aside aria-label="How it works" className="flex items-center gap-2 rounded-xl border border-dashed px-3 py-2 text-xs text-muted-foreground max-sm:items-start">
      <ol className="flex min-w-0 flex-1 flex-wrap items-center gap-x-1.5 gap-y-1">
        {HOW_IT_WORKS.map((s, i) => (
          <li key={s} className="inline-flex items-center gap-1.5">
            {i > 0 && <ArrowRight aria-hidden className="size-3 text-fg-subtle" />}
            <span className={i === 0 || i === HOW_IT_WORKS.length - 1 ? "font-medium text-foreground" : undefined}>{s}</span>
          </li>
        ))}
        <li><a href={TEAMS_DOC_URL} target="_blank" rel="noreferrer" className={`ml-1 inline-flex items-center gap-1 underline underline-offset-2 hover:text-foreground ${FOCUS}`}>Learn more<ExternalLink aria-hidden className="size-3" /></a></li>
      </ol>
      <button type="button" aria-label="Dismiss How it works" onClick={dismiss} className={`inline-flex size-6 flex-none items-center justify-center rounded hover:bg-accent hover:text-foreground max-sm:size-11 ${FOCUS}`}><X aria-hidden className="size-3.5" /></button>
    </aside>
  );
}
