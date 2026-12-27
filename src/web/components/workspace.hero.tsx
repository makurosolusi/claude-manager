import { useState } from "react";
import { ArrowRight, ArrowRightLeft, CircleHelp, Coins, Cpu, ExternalLink, X } from "lucide-react";
import { ActMark } from "@/components/act.mark.tsx";
import { AgentAvatar } from "@/components/agent.avatar.tsx";
import { Popover } from "@/components/ui/popover.tsx";
import { Tooltip } from "@/components/ui/tooltip.tsx";
import { closeMenu, FOCUS } from "@/components/workspace.header.tsx";
import { Face, notChecked } from "@/components/workspace.team.tsx";
import { TeamFace, TeamSwitcher } from "@/components/workspace.team.switcher.tsx";
import { CHIP_FILL } from "@/lib/chip.style.ts";
import { dismissedMark } from "@/lib/dismissed.ts";
import { fmtInt, fmtModel, fmtUsd, plural } from "@/lib/format.ts";
import type { AgentKey } from "@/lib/workspace.model.ts";
import { askDirectly, howItWorks, managerLine, TEAMS_DOC_URL, type Hero, type HeroBot } from "@/lib/workspace.hero.ts";
import { words } from "../../lang/lang.ts";
import { divisionLabel } from "@/lib/workspace.manager.mark.ts";

const SAY = words(
  {
    goodFor: (what: string) => `Good for: ${what}`, busyElsewhere: ", busy in another chat", busyNow: " · busy now", ask: (nick: string) => `Ask ${nick} directly`,
    teamNamed: (name: string) => `Your team: ${name}`, team: "Your team", plain: "Plain Claude", noTeam: "No team", bots: (n: number) => plural(n, "bot"), busy: (n: number) => ` · ${n} busy`,
    choose: "Choose a team", current: (name: string) => `Team: ${name}. Switch team`, switch: "Switch team", pick: "Pick a team", botsList: "Bots on this team",
    noBots: "This team has no bots yet. Add some on the", divisions: "Divisions page", busyNowCount: (n: number) => `${n} busy in other chats right now`, free: "Everyone is free",
    spent: (usd: string) => `${usd} spent by this team today`, quick: "Just a quick question?", usePlain: "Use plain Claude", oneClaude: "(one Claude, no team).",
    how: "How it works", more: "Learn more", dismissHow: "Dismiss How it works",
  },
  {
    goodFor: (what) => `Cocok untuk: ${what}`, busyElsewhere: ", sibuk di chat lain", busyNow: " · sedang sibuk", ask: (nick) => `Tanya langsung ${nick}`,
    teamNamed: (name) => `Tim Anda: ${name}`, team: "Tim Anda", plain: "Claude biasa", noTeam: "Tanpa tim", bots: (n) => `${fmtInt(n)} bot`, busy: (n) => ` · ${fmtInt(n)} sibuk`,
    choose: "Pilih tim", current: (name) => `Tim: ${name}. Ganti tim`, switch: "Ganti tim", pick: "Pilih tim", botsList: "Bot di tim ini",
    noBots: "Tim ini belum punya bot. Tambahkan di", divisions: "halaman Divisions", busyNowCount: (n) => `${fmtInt(n)} sedang sibuk di chat lain`, free: "Semua sedang senggang",
    spent: (usd) => `${usd} dipakai tim ini hari ini`, quick: "Hanya pertanyaan singkat?", usePlain: "Pakai Claude biasa", oneClaude: "(satu Claude, tanpa tim).",
    how: "Cara kerjanya", more: "Pelajari lebih lanjut", dismissHow: "Tutup Cara kerjanya",
  },
);

const PILL = `inline-flex h-8 flex-none items-center gap-1.5 rounded-full px-3 text-[13px] font-medium max-sm:h-11 ${CHIP_FILL} ${FOCUS}`;
/** The "How it works" strip was dismissed: "1". */
const howDismissed = dismissedMark("browser", "cm-workspace-how-dismissed");

/** One bot in the face row: hover tells what it is good for, a click or tap opens its card with "Ask <bot> directly". On phones only the face shows, 44 px. */
function BotButton({ bot: b, busy, onAsk }: { bot: HeroBot; busy: boolean; onAsk: (text: string) => void }) {
  const t = SAY();
  return (
    <li className="min-w-0">
      <Popover label={`${b.nickname}, ${b.name}`} trigger={(p) => (
        <Tooltip side="top" content={b.goodFor ? t.goodFor(b.goodFor) : b.name}>
          <button type="button" aria-haspopup="dialog" aria-label={`${b.nickname}, ${b.name}${busy ? t.busyElsewhere : ""}`} {...p}
            className={`group flex w-24 flex-col items-center gap-1 rounded-xl px-1 py-2 text-center hover:bg-accent aria-expanded:bg-accent motion-safe:transition-colors max-sm:size-11 max-sm:justify-center max-sm:p-0 ${FOCUS}`}>
            <span className="max-sm:hidden"><Face role={b.name} size={40} working={busy} className="motion-safe:transition-transform motion-safe:group-hover:-translate-y-0.5" /></span>
            <span className="sm:hidden"><Face role={b.name} size={32} working={busy} /></span>
            <span className="w-full truncate text-xs font-medium max-sm:hidden">{b.nickname}</span>
            <span className="w-full truncate text-[11px] text-muted-foreground max-sm:hidden">{b.nickname !== b.name && `${b.name} · `}<Cpu aria-hidden className="mr-0.5 inline size-3 align-[-2px]" />{fmtModel(b.model)}</span>
          </button>
        </Tooltip>
      )}>
        <div className="flex w-72 flex-col gap-2 p-3">
          <div className="flex items-center gap-3">
            <AgentAvatar role={b.name} size={48} decorative />
            <div className="min-w-0">
              <p className="truncate text-sm font-semibold">{b.nickname}</p>
              <p className="truncate text-xs text-muted-foreground">{b.name} · <Cpu aria-hidden className="mr-0.5 inline size-3 align-[-2px]" />{fmtModel(b.model)}{busy && t.busyNow}</p>
            </div>
          </div>
          {b.job && <p className="text-sm">{b.job}</p>}
          {b.goodFor && b.goodFor !== b.job && <p className="text-xs text-muted-foreground">{t.goodFor(b.goodFor)}</p>}
          <button type="button" onClick={(e) => closeMenu(e, () => onAsk(askDirectly(b)))}
            className={`mt-1 inline-flex h-9 items-center justify-center gap-1.5 rounded-md bg-primary px-3 text-sm font-medium text-primary-foreground hover:bg-primary/90 max-sm:h-11 ${FOCUS}`}>
            {t.ask(b.nickname)}<ArrowRight aria-hidden className="size-4" />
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
  /** Agents busy in other chats right now; null while not read. */
  busy: ReadonlySet<string> | null;
  /** Today's spend of this team; undefined while unknown. */
  spendUsd?: number;
  /** Puts text in the composer. */
  onAsk: (text: string) => void;
}

/** "Your team" on the new-chat screen: the manager large, the bots as a face row, live state, the team switcher, and plain Claude as a small opt-out. Collapses to a bar on phones. */
export function TeamHero({ hero, cards, onPick, busy, spendUsd, onAsk }: HeroProps) {
  const m = hero.manager;
  const busyBots = hero.bots.filter((b) => busy?.has(b.name)).length + (hero.agent && busy?.has(hero.agent) ? 1 : 0);
  const t = SAY();
  return (
    <section aria-label={m ? t.teamNamed(divisionLabel(hero.name)) : hero.pending ? t.team : t.plain}aria-busy={hero.pending === "loading" || undefined} className="flex flex-col gap-4 rounded-2xl bg-card p-5 max-sm:gap-3 max-sm:p-3">
      <div className="flex items-start gap-4 max-sm:items-center max-sm:gap-3">
        <span className="max-sm:hidden"><TeamFace hero={hero} size={72} /></span>
        <span className="sm:hidden"><TeamFace hero={hero} size={40} /></span>
        <div className="flex min-w-0 flex-1 flex-col gap-0.5">
          <p className="text-xs font-medium tracking-wide text-muted-foreground uppercase max-sm:hidden">{m || hero.pending ? t.team : t.noTeam}</p>
          <h2 className="truncate text-xl font-semibold tracking-tight max-sm:text-base">{m ? `${m.nickname} · ${divisionLabel(hero.name)}` : divisionLabel(hero.name)}</h2>
          {(m || hero.purpose) && <p className="text-sm text-muted-foreground max-sm:hidden">{m ? `${m.title}. ${managerLine()}` : hero.purpose}</p>}
          {m && <p className="truncate text-xs text-muted-foreground sm:hidden">{t.bots(hero.bots.length)}{busyBots > 0 && t.busy(busyBots)}</p>}
        </div>
        <Popover align="end" label={t.choose} trigger={(p) => (
          <button type="button" aria-haspopup="dialog" aria-label={t.current(divisionLabel(hero.name))} {...p} className={PILL}>
            <ArrowRightLeft aria-hidden className="size-3.5" /><span className="max-sm:sr-only">{m || hero.pending ? t.switch : t.pick}</span>
          </button>
        )}>
          <TeamSwitcher cards={cards} value={hero.key} onPick={onPick} />
        </Popover>
      </div>
      {m && hero.bots.length > 0 && (
          <ul aria-label={t.botsList}className="-mx-1 flex flex-wrap gap-1 max-sm:gap-0">
            {hero.bots.map((b) => <BotButton key={b.name} bot={b} busy={!!busy?.has(b.name)} onAsk={onAsk} />)}
          </ul>
      )}
      {m && hero.bots.length === 0 && <p className="text-sm text-muted-foreground">{t.noBots} <a href="#/divisions" className="underline underline-offset-2">{t.divisions}</a>.</p>}
      {m && (
        <p role="status" className="flex flex-wrap items-center gap-x-3 gap-y-1 pt-1 text-xs text-muted-foreground tabular-nums max-sm:hidden">
          <span className="inline-flex items-center gap-1.5">
            {busyBots ? <ActMark act="think" size={12} /> : busy ? <ActMark act="idle" size={12} still /> : <CircleHelp aria-hidden className="size-3 shrink-0" />}
            {busyBots ? t.busyNowCount(busyBots) : busy ? t.free : notChecked()}
          </span>
          {spendUsd !== undefined && <span className="inline-flex items-center gap-1"><Coins aria-hidden className="size-3 shrink-0" />{t.spent(fmtUsd(spendUsd))}</span>}
        </p>
      )}
      {m && (
        <p className="text-xs text-muted-foreground">
          {t.quick} <button type="button" onClick={() => onPick("claude")} className={`rounded-sm underline underline-offset-2 hover:text-foreground max-sm:min-h-11 ${FOCUS}`}>{t.usePlain}</button> {t.oneClaude}
        </p>
      )}
    </section>
  );
}

/** One line on what happens when you send to a team; dismissible, and the choice is kept on this device. */
export function HowItWorks() {
  const [gone, setGone] = useState(() => howDismissed.get() === "1");
  if (gone) return null;
  const dismiss = () => { setGone(true); howDismissed.set("1"); };
  const t = SAY();
  const steps = howItWorks();
  return (
    <aside aria-label={t.how}className="flex items-center gap-2 rounded-xl bg-foreground/[0.04] px-3 py-2 text-xs text-muted-foreground max-sm:items-start">
      <ol className="flex min-w-0 flex-1 flex-wrap items-center gap-x-1.5 gap-y-1">
        {steps.map((s, i) => (
          <li key={s} className="inline-flex items-center gap-1.5">
            {i > 0 && <ArrowRight aria-hidden className="size-3 text-fg-subtle" />}
            <span className={i === 0 || i === steps.length - 1 ?"font-medium text-foreground" : undefined}>{s}</span>
          </li>
        ))}
        <li><a href={TEAMS_DOC_URL} target="_blank" rel="noreferrer" className={`ml-1 inline-flex items-center gap-1 underline underline-offset-2 hover:text-foreground ${FOCUS}`}>{t.more}<ExternalLink aria-hidden className="size-3" /></a></li>
      </ol>
      <button type="button" aria-label={t.dismissHow}onClick={dismiss} className={`inline-flex size-6 flex-none items-center justify-center rounded hover:bg-accent hover:text-foreground max-sm:size-11 ${FOCUS}`}><X aria-hidden className="size-3.5" /></button>
    </aside>
  );
}
