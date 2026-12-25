import type { ReactNode } from "react";
import type { DayTotal, GroupRow, Page, SessionListRow } from "../../server/dashboard.types.ts";
import { AgentAvatar } from "@/components/agent.avatar.tsx";
import { CostCell } from "@/components/cost.cell.tsx";
import type { GroupSpec } from "@/components/group.rows.tsx";
import { ToneBadge } from "@/components/tone.badge.tsx";
import { FAMILY_CLASSES } from "@/lib/color.tokens.ts";
import { cacheHitRate, fmtInt, fmtPct, fmtProject, fmtTokens, plural } from "@/lib/format.ts";
import { FAMILY_ICON, STATUS_ICON, UI_ICON } from "@/lib/icon.map.ts";
import { FAMILY_LABEL, type ModelFamily } from "@/lib/model.tier.ts";
import { STATUS_TONE, type SessionStatus } from "@/lib/status.level.ts";
import type { Range } from "@/lib/range.ts";
import type { DayGroup } from "@/lib/sessions.day.ts";
import { sessionsApiPath, type GroupRef } from "@/lib/sessions.query.ts";
import { GROUP_PREVIEW_ROWS, type TableState } from "@/lib/table.query.ts";
import { words } from "../../lang/lang.ts";

const SAY = words(
  {
    noProject: "No project", roleShare: "this role's share", roleHint: "Totals count only this role's requests. Each row shows its whole session, so a session can appear under several roles.",
    count: (n: number) => plural(n, "session"), onPage: (shown: string, all: string) => `Showing ${shown} of ${all} on this page. The rest are on the next pages.`,
    showing: (shown: string, all: string) => `Showing ${shown} of ${all} ·`, showAll: "Show all →",
  },
  {
    noProject: "Tanpa proyek", roleShare: "bagian peran ini", roleHint: "Total hanya menghitung panggilan AI peran ini. Tiap baris menampilkan session utuh, jadi satu session bisa muncul di beberapa peran.",
    count: (n) => `${fmtInt(n)} session`, onPage: (shown, all) => `Menampilkan ${shown} dari ${all} di halaman ini. Sisanya ada di halaman berikutnya.`,
    showing: (shown, all) => `Menampilkan ${shown} dari ${all} ·`, showAll: "Lihat semua →",
  },
);
/** Role group header note: its totals cover that role's requests, while each row shows its whole session. */
export const ROLE_SHARE = SAY("en").roleShare;

/** GroupSpecs for the Day grouping: one expanded-by-default group per local day of the page's rows. The header reads
 * "Today · 3 sessions · $12.40" from the true day totals (`totals`, whole filtered range); when the page holds only some of
 * a day's sessions the footer says "Showing N of M". `action` renders the day's select box in its header. */
export function daySpecs(days: DayGroup<SessionListRow>[], c: { collapsed: readonly string[]; toggle: (key: string) => void; totals: ReadonlyMap<string, DayTotal>; action?: (d: DayGroup<SessionListRow>) => ReactNode }): GroupSpec<SessionListRow>[] {
  return days.map((d) => {
    const t = c.totals.get(d.key);
    const count = Math.max(t?.count ?? 0, d.rows.length);
    return {
      action: c.action?.(d),
      key: d.key,
      hideCount: true,
      label: (
        <span className="inline-flex min-w-0 items-baseline gap-1.5">
          <span className="max-sm:hidden">{d.label}</span><span className="sm:hidden">{d.short}</span>
          <span className="truncate text-xs font-normal text-muted-foreground tabular-nums">· {SAY().count(count)} · <CostCell usd={t?.cost_usd ?? d.cost} unpriced={t?.unpriced ?? d.unpriced} /></span>
        </span>
      ),
      count,
      totals: {},
      open: !c.collapsed.includes(d.key),
      onToggle: () => c.toggle(d.key),
      rows: d.rows,
      footer: d.rows.length < count ? SAY().onPage(fmtInt(d.rows.length), fmtInt(count)) : undefined,
    };
  });
}

/** Header label for a group: family/status badge or project name with a folder icon. */
export function GroupLabel({ by, value }: { by: string; value: string }) {
  if (by === "family") return <ToneBadge hue={FAMILY_CLASSES[value as ModelFamily]} icon={FAMILY_ICON[value as ModelFamily]}>{FAMILY_LABEL[value as ModelFamily] ?? value}</ToneBadge>;
  if (by === "status") return <ToneBadge tone={STATUS_TONE[value as SessionStatus]} icon={STATUS_ICON[value as SessionStatus]}>{value.charAt(0).toUpperCase() + value.slice(1)}</ToneBadge>;
  // A session sits in every role it used, and the header totals are that role's requests only, so the header says so.
  if (by === "role") return <span className="inline-flex min-w-0 items-center gap-1.5" title={SAY().roleHint}><AgentAvatar role={value} size={18} decorative />{value}<span className="text-xs font-normal text-muted-foreground">· {SAY().roleShare}</span></span>;
  const Icon = UI_ICON.project;
  return <span className="inline-flex min-w-0 items-center gap-1.5"><Icon aria-hidden className="size-3.5 shrink-0 text-muted-foreground" />{value ? fmtProject(value) : SAY().noProject}</span>;
}

interface GroupCtx {
  state: TableState;
  since: string;
  range?: Range;
  open: readonly string[];
  results: Record<string, Page<SessionListRow> | Error>;
  toggle: (key: string) => void;
  showAll: (ref: GroupRef) => void;
}

/** GroupSpecs for one page of groups: aggregate-first totals, collapsed by default, previews fetched on expand. */
export function groupSpecs(groups: GroupRow[], c: GroupCtx): GroupSpec<SessionListRow>[] {
  return groups.map((g) => {
    const open = c.open.includes(g.key);
    const ref = { by: c.state.group, key: g.key };
    const res = c.results[sessionsApiPath(c.since, c.state, { only: ref, size: GROUP_PREVIEW_ROWS, range: c.range })];
    const page = res instanceof Error ? undefined : res;
    return {
      key: g.key,
      label: <GroupLabel by={ref.by} value={g.key} />,
      count: g.count,
      totals: {
        requests: fmtInt(g.requests),
        tokens: fmtTokens(g.input + g.output + g.cache_read + g.cache_write),
        cache: fmtPct(cacheHitRate(g)),
        cost: <CostCell usd={g.cost_usd} unpriced={g.unpriced} />,
      },
      open,
      onToggle: () => c.toggle(g.key),
      rows: res instanceof Error ? [] : page?.items,
      footer: res instanceof Error ? res.message : page && (
        <span className="inline-flex items-center gap-1">
          {SAY().showing(fmtInt(page.items.length), fmtInt(page.total))}{" "}
          <button type="button" onClick={() => c.showAll(ref)} className="rounded-sm underline underline-offset-2 outline-hidden hover:text-foreground focus-visible:outline-2 focus-visible:outline-solid focus-visible:outline-ring">
            {SAY().showAll}
          </button>
        </span>
      ),
    };
  });
}
