import { useEffect } from "react";
import { Bot, ChevronRight } from "lucide-react";
import { ActBefore, Mark } from "@/components/workspace.dock.marks.tsx";
import { ProjectName } from "@/components/name.mark.tsx";
import type { ManagerRow } from "../../server/managers.types.ts";
import { Pager, usePager } from "@/components/pager.tsx";
import { SHOW_MORE_WIDGET } from "@/components/show.more.tsx";
import { closeDrawer } from "@/components/workspace.dock.contacts.tsx";
import { FOCUS } from "@/components/workspace.header.tsx";
import { cn } from "@/lib/cn.ts";
import { TONE_CLASSES } from "@/lib/color.tokens.ts";
import { fmtInt, plural } from "@/lib/format.ts";
import { words } from "../../lang/lang.ts";
import { hashHref } from "@/lib/hash.route.ts";
import { callNameOf } from "@/lib/manager.callname.ts";
import { listManagers } from "@/lib/managers.client.ts";
import { projectLabel } from "@/lib/managers.list.ts";
import { onWork } from "@/lib/needs.store.ts";
import { isRunning } from "@/lib/presence.menu.ts";
import { useDockRead } from "@/lib/workspace.dock.read.ts";

const SAY = words(
  {
    where: (names: readonly string[], left: number) => (left > 0 ? `${names.join(", ")} and ${plural(left, "other")}` : names.join(" and ")),
    line: (n: number, where: string) => `${n} more in ${where}`, doing: "is working", waits: "waits for you", waiting: (n: number) => (n === 1 ? "waits for you" : "wait for you"),
    list: "Working in other projects", helpers: (n: number) => plural(n, "helper"),
  },
  {
    where: (names, left) => (left > 0 ? `${names.join(", ")} dan ${fmtInt(left)} lainnya` : names.join(" dan ")),
    line: (n, where) => `${fmtInt(n)} lagi di ${where}`, doing: "sedang bekerja", waits: "menunggu Anda", waiting: () => "menunggu Anda",
    list: "Bekerja di proyek lain", helpers: (n) => `${fmtInt(n)} helper`,
  },
);

/** A manager at work, or waiting for the owner, in another project. */
export interface ElsewhereRow { id: string; call: string; project: string; waits: boolean; helpers: number }

/** Read again this often while the tab is visible; a change of work is seen at once. */
const ELSEWHERE_POLL_MS = 30_000;
/** Project names in the closed line; the rest are counted. */
const NAMES_MAX = 2;

/** Who works or waits in other projects than the one of `chat`, those who wait first. Without the chat's own row nobody is "elsewhere". */
export function elsewhereOf(managers: readonly ManagerRow[], chat: string | undefined, now: number): ElsewhereRow[] {
  const own = managers.find((m) => m.id === chat)?.projectKey;
  if (!own) return [];
  return managers.filter((m) => m.projectKey !== own && !m.closing)
    .map((m) => ({ m, waits: m.status === "needs_you" }))
    .filter(({ m, waits }) => waits || isRunning(m, now))
    .map(({ m, waits }) => ({ id: m.id, call: callNameOf(m), project: projectLabel(m.cwd, null).name, waits, helpers: m.workers ?? 0 }))
    .sort((a, b) => Number(b.waits) - Number(a.waits) || a.project.localeCompare(b.project) || a.call.localeCompare(b.call));
}

/** "2 more in toko-online and blog"; more projects than fit are counted: "4 more in blog, toko-online and 2 others". */
export function elsewhereLine(rows: readonly ElsewhereRow[]): string {
  const names = [...new Set(rows.map((r) => r.project))];
  const left = names.length - NAMES_MAX;
  const t = SAY();
  return t.line(rows.length, t.where(left > 0 ? names.slice(0, NAMES_MAX) : names, left));
}

/** The managers of other projects, for the Working now card. A list that cannot be read now shows nobody: old news is not "working now". */
export function useElsewhere(on: boolean, chat: string | undefined): ElsewhereRow[] {
  const read = useDockRead(listManagers, { on: on && !!chat, ms: ELSEWHERE_POLL_MS, name: "card:managers" });
  useEffect(() => (on && chat ? onWork(() => void read.reload()) : undefined), [on, chat, read.reload]);
  return read.fail || !read.data ? [] : elsewhereOf(read.data.managers, chat, Date.now());
}

/** One closed line for the other projects; opened it says who and where, each a link to that chat. */
export function Elsewhere({ rows }: { rows: readonly ElsewhereRow[] }) {
  const { visible, pager } = usePager(rows, SHOW_MORE_WIDGET);
  if (!rows.length) return null;
  const waiting = rows.filter((r) => r.waits).length;
  const line = elsewhereLine(rows);
  const t = SAY();
  return (
    <details className="group/elsewhere min-w-0">
      <summary className={cn("flex min-h-7 cursor-pointer list-none items-center gap-1.5 rounded-sm text-xs text-muted-foreground hover:text-foreground max-sm:min-h-11 [&::-webkit-details-marker]:hidden", FOCUS)}>
        <ChevronRight aria-hidden className="size-3 shrink-0 group-open/elsewhere:rotate-90 motion-safe:transition-transform" />
        <span title={line} className="min-w-0 truncate">{line}</span>
        {waiting > 0 && <span className={cn("ml-auto shrink-0", TONE_CLASSES.warning.text)}><ActBefore act="you" />{waiting} {t.waiting(waiting)}</span>}
      </summary>
      <ul aria-label={t.list}className="flex min-w-0 flex-col pl-4">
        {visible.map((r) => (
          <li key={r.id} className="min-w-0">
            <a href={hashHref("/workspace", { chat: r.id })} onClick={closeDrawer} className={cn("flex min-h-8 min-w-0 items-center gap-1.5 rounded-sm text-sm hover:underline max-sm:min-h-11", FOCUS)}>
              <span className="flex min-w-0 items-center gap-1"><span className="max-w-[60%] shrink-0 truncate">{r.call}</span><span aria-hidden>·</span><ProjectName name={r.project} /></span>
              <span className={cn("ml-auto shrink-0 text-xs", r.waits ? TONE_CLASSES.warning.text : "text-muted-foreground")}>{r.waits ? <ActBefore act="you" /> : r.helpers ? <Mark icon={Bot} /> : <ActBefore act="think" />}{r.waits ? t.waits : r.helpers ? t.helpers(r.helpers) : t.doing}</span>
            </a>
          </li>
        ))}
      </ul>
      <Pager {...pager} label={t.list} className="pl-4" />
    </details>
  );
}
