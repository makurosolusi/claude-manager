// The decisions on a request's row: the two buttons that fit its state, the rest in a menu, and what is said after a click.
import { useState, type MouseEvent } from "react";
import { MoreHorizontal } from "lucide-react";
import type { RequestRow } from "../../tasks/requests.types.ts";
import { isOpen } from "../../tasks/tasks.types.ts";
import { TAP, TAP_ROW } from "@/components/card.actions.tsx";
import { closeMenu } from "@/components/manager.session.menu.tsx";
import { inputClass } from "@/components/requests.input.ts";
import { MENU_ITEM } from "@/components/reminder.snooze.menu.tsx";
import { Button } from "@/components/ui/button.tsx";
import { Popover } from "@/components/ui/popover.tsx";
import { cn } from "@/lib/cn.ts";
import { pickTask } from "@/lib/companion.focus.ts";
import { atNine, atNineOn, decide, doFirst, type Act, type Outcome } from "@/lib/requests.act.ts";
import { dateText, REQUEST_WORDS } from "@/lib/requests.words.ts";

/** The line shown after a click. */
export interface Notice {
  tone: "success" | "danger" | "info";
  text: string;
  undo?: () => void;
}

/** A notice to show, numbered so that one saying the same as the last still gets its own full time. */
export const nextNotice = (shown: (Notice & { n: number }) | null, notice: Notice): Notice & { n: number } => ({ ...notice, n: (shown?.n ?? 0) + 1 });

/**
 * Every decision the server takes for this row: the two that fit its state best, and for the menu all but the first of them
 * (a narrow list hides the second button).
 */
export function actionsFor({ status, state }: Pick<RequestRow, "status" | "state">): { main: Act[]; more: Act[] } {
  if (!status) return { main: [], more: [] };
  const finished = status === "done" || status === "review";
  const valid: Act[] = (["first", "continue", "later", "keep", "drop", "reopen"] as const).filter((a) => {
    if (a === "reopen") return finished;
    if (a === "continue") return status !== "done";
    return isOpen(status) && !(a === "keep" && state === "kept");
  });
  const best: Act[] = state === "later" || state === "kept" || state === "cancelled" ? ["continue"]
    : finished ? ["reopen"]
    : state === "waiting" ? ["later", "keep"]
    : state === "stuck" || state === "paused" ? ["continue", "later"]
    : ["first", "later"];
  const main = best.filter((a) => valid.includes(a));
  return { main, more: valid.filter((a) => a !== main[0]) };
}

interface Run {
  project: string;
  row: RequestRow;
  tell: (n: Notice) => void;
  onAsk?: () => void;
}

/** Says what came of a click, with its Undo. */
export function report(out: Outcome, said: string, tell: Run["tell"]): void {
  if (!out) return;
  const t = REQUEST_WORDS();
  if (!out.ok) return tell({ tone: "danger", text: out.changed ? t.changed : t.actFailed });
  const finishing = out.finishing > 0 ? ` ${t.said.finishing(out.finishing)}` : "";
  const { undo } = out;
  tell({ tone: "success", text: `${said}${finishing}`, undo: undo && (() => void undo().then((back) => report(back && back.ok ? { ...back, finishing: 0 } : back, t.said.undone, (n) => tell({ ...n, undo: undefined })))) });
}

/** One decision, from the click to the line that reports it. "Not right yet" also points the message box at the request. */
export async function runAct({ project, row, tell, onAsk }: Run, act: Act, until?: number): Promise<void> {
  const out = await (act === "first" ? doFirst(project, row) : decide(project, row, act, until));
  const t = REQUEST_WORDS();
  const said = act === "later" ? t.said.later(dateText(until!)) : act === "reopen" && onAsk ? t.said.reopenPointed : t.said[act];
  report(out, said, tell);
  if (act === "reopen" && out?.ok && onAsk) {
    pickTask(row.id!, row.title);
    onAsk();
  }
}

/** The second click of a double click would land on the button that just took the first one's place. */
export const once = (e: Pick<MouseEvent, "detail">, run: () => void): void => {
  if (e.detail <= 1) run();
};

/** The three times "Put off" offers, all at 09:00 local. */
function LaterChoices({ pick, onBack }: { pick: (e: { currentTarget: Element }, until: number) => void; onBack?: () => void }) {
  const t = REQUEST_WORDS();
  const [dating, setDating] = useState(false);
  const [date, setDate] = useState("");
  const picked = atNineOn(date);
  const day = (days: number) => new Intl.DateTimeFormat("en-CA", { year: "numeric", month: "2-digit", day: "2-digit" }).format(atNine(days));
  if (dating) {
    return (
      <form className="flex w-64 flex-col gap-2 p-3" onSubmit={(e) => { e.preventDefault(); if (picked && picked > Date.now()) pick(e, picked); }}>
        <label className="flex flex-col gap-1.5 text-sm font-medium">{t.pickDate}
          <input type="date" autoFocus required value={date} min={day(1)} max={day(365)} onChange={(e) => setDate(e.target.value)} className={inputClass} />
        </label>
        <div className={cn("flex justify-end gap-2", TAP_ROW)}>
          <Button type="button" size="xs" variant="ghost" className={TAP} onClick={() => setDating(false)}>{t.back}</Button>
          <Button type="submit" size="xs" className={TAP} disabled={!picked}>{t.act.later}</Button>
        </div>
      </form>
    );
  }
  return (
    <div role="menu" aria-label={t.act.later} className="flex w-56 flex-col py-1">
      {([[t.tomorrow, 1], [t.nextWeek, 7]] as const).map(([label, days]) => (
        <button key={days} type="button" role="menuitem" autoFocus={days === 1} className={MENU_ITEM} onClick={(e) => pick(e, atNine(days))}>
          <span className="flex-1">{label}</span>
          <span className="text-xs text-muted-foreground tabular-nums">{dateText(atNine(days))}</span>
        </button>
      ))}
      <button type="button" role="menuitem" className={`${MENU_ITEM} border-t`} onClick={() => setDating(true)}>{t.pickDate}</button>
      {onBack && <button type="button" role="menuitem" className={MENU_ITEM} onClick={onBack}>{t.back}</button>}
    </div>
  );
}

/** 44 px wide on a phone, so neighbours' finger areas never meet. */
const SMALL = cn("shrink-0 max-sm:min-w-11", TAP);
/** The second button, only where the list is wide enough to keep the buttons on one line. */
const SECOND = "hidden @[17rem]:inline-flex";

/** The row's buttons. They sit beside the row's toggle, never inside it, so a click neither opens nor closes the row. */
export function RequestActions({ name, ...run }: Run & { name: string }) {
  const t = REQUEST_WORDS();
  const [later, setLater] = useState(false);
  const { main, more } = actionsFor(run.row);
  const go = (act: Act, until?: number) => void runAct(run, act, until);
  const pickLater = (e: { currentTarget: Element }, until: number) => closeMenu(e, () => { setLater(false); go("later", until); });
  return (
    <>
      {main.map((act, i) => act === "later" ? (
        <Popover key={i} label={t.actOn(t.act.later, name)} align="end" trigger={(p) => <Button {...p} type="button" size="xs" variant="outline" className={cn(SMALL, i > 0 && SECOND)} aria-label={t.actOn(t.act.later, name)}>{t.act.later}</Button>}>
          <LaterChoices pick={pickLater} />
        </Popover>
      ) : (
        <Button key={i} type="button" size="xs" variant="outline" className={cn(SMALL, i > 0 && SECOND)} aria-label={t.actOn(t.act[act], name)} onClick={(e) => once(e, () => go(act))}>{t.act[act]}</Button>
      ))}
      {more.length > 0 && (
        <Popover label={t.moreFor(name)} align="end" trigger={(p) => <Button {...p} type="button" size="xs" variant="ghost" className={SMALL} aria-label={t.moreFor(name)} onClick={() => setLater(false)}><MoreHorizontal aria-hidden className="size-4" /></Button>}>
          {later ? <LaterChoices pick={pickLater} onBack={() => setLater(false)} /> : (
            <div role="menu" aria-label={t.more} className="flex w-56 flex-col py-1">
              {more.map((act) => (
                <button key={act} type="button" role="menuitem" className={MENU_ITEM} onClick={(e) => (act === "later" ? setLater(true) : closeMenu(e, () => go(act)))}>{t.act[act]}</button>
              ))}
            </div>
          )}
        </Popover>
      )}
    </>
  );
}
