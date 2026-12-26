// The decisions on a request's row: the one obvious move, Ask, the rest under "⋯", and what is said after a click.
import { useState, type MouseEvent } from "react";
import type { RequestRow } from "../../tasks/requests.types.ts";
import { isOpen } from "../../tasks/tasks.types.ts";
import { AskButton, CardActions, TAP, TAP_ROW, type CardMenuItem } from "@/components/card.actions.tsx";
import { inputClass } from "@/components/requests.input.ts";
import { Button, buttonVariants } from "@/components/ui/button.tsx";
import { cn } from "@/lib/cn.ts";
import { pickTask } from "@/lib/companion.focus.ts";
import { atNine, atNineOn, decide, doFirst, type Act, type Outcome } from "@/lib/requests.act.ts";
import { mainAction } from "@/lib/requests.smart.ts";
import { dateText, REQUEST_WORDS } from "@/lib/requests.words.ts";

/** The line shown after a click. */
export interface Notice {
  tone: "success" | "danger" | "info";
  text: string;
  undo?: () => void;
}

/** A notice to show, numbered so that one saying the same as the last still gets its own full time. */
export const nextNotice = (shown: (Notice & { n: number }) | null, notice: Notice): Notice & { n: number } => ({ ...notice, n: (shown?.n ?? 0) + 1 });

/** Every decision the server takes for this row, apart from "accept", which is only ever a main button. */
export function validActs({ status, state }: Pick<RequestRow, "status" | "state">): Act[] {
  if (!status) return [];
  return (["first", "continue", "keep", "drop", "reopen", "later"] as const).filter((a) => {
    if (a === "reopen") return status === "done" || status === "review";
    if (a === "continue") return status !== "done";
    return isOpen(status) && !(a === "keep" && state === "kept");
  });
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

/** Accepts every finished result at once, one after another, with one Undo for all that worked. */
export async function acceptAll(project: string, rows: readonly RequestRow[], tell: Run["tell"]): Promise<void> {
  const outs: Outcome[] = [];
  for (const row of rows) outs.push(await decide(project, row, "accept"));
  const done = outs.flatMap((o) => (o?.ok ? [o] : []));
  const failed = outs.filter((o) => o && !o.ok).length;
  const t = REQUEST_WORDS();
  if (done.length === 0) return report(outs.find((o) => o !== null) ?? null, "", tell);
  const undo = async () => {
    const back: Outcome[] = [];
    for (const o of done) if (o.undo) back.push(await o.undo());
    const bad = back.some((o) => o && !o.ok);
    tell(bad ? { tone: "danger", text: t.actFailed } : { tone: "success", text: t.said.undone });
  };
  const text = failed ? `${t.said.allDone(done.length)} ${t.said.notClosed(failed)}` : t.said.allDone(done.length);
  tell({ tone: failed ? "info" : "success", text, undo: () => void undo() });
}

/** The second click of a double click would land on the button that just took the first one's place. */
export const once = (e: Pick<MouseEvent, "detail">, run: () => void): void => {
  if (e.detail <= 1) run();
};

/** A day of his own to put the request off to, at 09:00 local. */
function DateForm({ pick, onBack }: { pick: (until: number) => void; onBack: () => void }) {
  const t = REQUEST_WORDS();
  const [date, setDate] = useState("");
  const picked = atNineOn(date);
  const day = (days: number) => new Intl.DateTimeFormat("en-CA", { year: "numeric", month: "2-digit", day: "2-digit" }).format(atNine(days));
  return (
    <form className="flex min-w-0 flex-col gap-2 py-1" onSubmit={(e) => { e.preventDefault(); if (picked && picked > Date.now()) pick(picked); }}>
      <label className="flex flex-col gap-1.5 text-xs font-medium">{t.pickDate}
        <input type="date" autoFocus required value={date} min={day(1)} max={day(365)} onChange={(e) => setDate(e.target.value)} className={inputClass} />
      </label>
      <div className={cn("flex justify-end gap-2", TAP_ROW)}>
        <Button type="button" size="xs" variant="ghost" className={TAP} onClick={onBack}>{t.back}</Button>
        <Button type="submit" size="xs" className={TAP} disabled={!picked}>{t.act.later}</Button>
      </div>
    </form>
  );
}

/** The action is about to move or change the row: the focus goes to the row itself, which stays. */
const keepFocus = (e: { currentTarget: Element }) => e.currentTarget.closest?.("li")?.querySelector?.<HTMLElement>("[aria-expanded]")?.focus();

/** The one way out of a request nobody was told about: a link to start a manager, or a write that gives it to one. */
export type NobodyAct = { label: string; href: string } | { label: string; click: () => void };

/** The row's one line of actions. It sits beside the row's toggle, never inside it, so a click neither opens nor closes the row. */
export function RequestActions({ name, now, start, ...run }: Run & { name: string; now: number; start?: NobodyAct }) {
  const t = REQUEST_WORDS();
  const [dating, setDating] = useState(false);
  const { row, onAsk } = run;
  const go = (act: Act, until?: number) => void runAct(run, act, until);
  const point = () => { pickTask(row.id!, row.title); onAsk!(); };
  const kind = mainAction(row, now);
  const main = kind === "answer" ? (onAsk ? { label: t.answer, click: point } : null)
    : kind ? { label: t.act[kind], click: () => go(kind) }
    : null;
  const valid = validActs(row);
  const item = (label: string, onClick: () => void, heading?: string): CardMenuItem => ({ label, name: t.actOn(heading ? `${heading} ${label}` : label, name), heading, onClick });
  const later = valid.includes("later")
    ? [
        item(t.tomorrow, () => go("later", atNine(1)), t.act.later),
        item(t.nextWeek, () => go("later", atNine(7))),
        item(t.pickDate, () => setDating(true)),
      ]
    : [];
  const more = [...valid.filter((a) => a !== "later" && a !== kind).map((a) => item(t.act[a], () => go(a))), ...later];
  const button = (label: string, click: () => void, variant: "outline" | "ghost", className?: string) => (
    <Button type="button" size="xs" variant={variant} className={cn("shrink-0", TAP, className)} aria-label={t.actOn(label, name)} onClick={(e) => once(e, () => { keepFocus(e); click(); })}>{label}</Button>
  );
  if (dating) return <DateForm pick={(until) => { setDating(false); go("later", until); }} onBack={() => setDating(false)} />;
  return (
    <CardActions
      main={!main ? start && ("href" in start
        ? <a href={start.href} className={buttonVariants({ size: "xs", variant: "outline" })} aria-label={t.actOn(start.label, name)}>{start.label}</a>
        : button(start.label, start.click, "outline")) : (
        <>
          {button(main.label, main.click, "outline")}
          {/* "Not right yet" stands beside "Done" only where the row is wide enough for both. */}
          {kind === "accept" && button(t.act.reopen, () => go("reopen"), "ghost", "hidden @[20rem]:inline-flex @[54rem]:hidden @[60rem]:inline-flex")}
        </>
      )}
      ask={onAsk && <AskButton label={t.askAbout(name)} title={t.ask} onClick={point} />}
      more={more}
      moreLabel={t.moreFor(name)}
    />
  );
}
