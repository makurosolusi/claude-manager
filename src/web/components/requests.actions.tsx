// The decisions on a request's row: the one obvious move, Ask, the rest under "⋯", and what is said after a click.
import { useState, type MouseEvent } from "react";
import { Check, Undo2, type LucideIcon } from "lucide-react";
import type { RequestRow } from "../../tasks/requests.types.ts";
import { isOpen } from "../../tasks/tasks.types.ts";
import { AskButton, CardActions, TAP, TAP_ROW, type CardMenuItem } from "@/components/card.actions.tsx";
import { AgainAction } from "@/components/matter.again.tsx";
import { inputClass } from "@/components/requests.input.ts";
import { SendBackForm } from "@/components/tasks.sendback.tsx";
import { Button, buttonVariants } from "@/components/ui/button.tsx";
import { cn } from "@/lib/cn.ts";
import { pickTask } from "@/lib/companion.focus.ts";
import { atNine, atNineOn, decide, doFirst, stepDone, stepNotYet, type Act, type Outcome } from "@/lib/requests.act.ts";
import { atManager, mainAction } from "@/lib/requests.smart.ts";
import { dateText, REQUEST_WORDS } from "@/lib/requests.words.ts";

/** The line shown after a click. */
export interface Notice {
  tone: "success" | "danger" | "info";
  text: string;
  undo?: () => void;
}

/** A notice to show, numbered so that one saying the same as the last still gets its own full time. */
export const nextNotice = (shown: (Notice & { n: number }) | null, notice: Notice): Notice & { n: number } => ({ ...notice, n: (shown?.n ?? 0) + 1 });

/** Every decision the server takes for this row. "accept" is listed only while the manager checks it; else it is a main button. */
export function validActs({ status, state, yourCheck }: Pick<RequestRow, "status" | "state" | "yourCheck">): Act[] {
  if (!status) return [];
  return (["accept", "first", "continue", "keep", "drop", "reopen", "later"] as const).filter((a) => {
    if (a === "accept") return status === "review" && atManager({ state, yourCheck });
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
  const { undo, lost } = out;
  tell({ tone: lost ? "danger" : "success", text: lost ?? `${said}${finishing}`, undo: undo && (() => void undo().then((back) => report(back && back.ok ? { ...back, finishing: 0 } : back, t.said.undone, (n) => tell({ ...n, undo: undefined })))) });
}

/** One decision, from the click to the line that reports it. `why`: what he says is not right yet. */
export async function runAct({ project, row, tell }: Run, act: Act, until?: number, why?: string): Promise<Outcome> {
  const out = await (act === "first" ? doFirst(project, row) : decide(project, row, act, until, why));
  const t = REQUEST_WORDS();
  report(out, act === "later" ? t.said.later(dateText(until!)) : t.said[act], tell);
  return out;
}

/** "It's done", or "Not yet" with his words if any (`note`), on the step the request waits on. */
export async function runStep({ project, row, tell }: Run, note?: string): Promise<Outcome> {
  const out = await (note === undefined ? stepDone(project, row) : stepNotYet(project, row, note));
  const t = REQUEST_WORDS().step;
  report(out, note === undefined ? t.saidDone : t.saidNot, tell);
  return out;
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

/** The action is about to move or change the row: the focus goes to what stays, the row itself or the window's foot. */
const keepFocus = (e: { currentTarget: Element }) => {
  const box = e.currentTarget.closest?.<HTMLElement>("li, [data-keep]");
  (box?.querySelector?.<HTMLElement>("[aria-haspopup=dialog]") ?? box)?.focus?.();
};

/** The one way out of a request nobody was told about: a link to start a manager, or a write that gives it to one. */
export type NobodyAct = { label: string; href: string } | { label: string; click: () => void };

/** On a row the second answer stands beside the first only where the row has room for both; else it is under "⋯". */
const ROW_SECOND = "hidden @[24rem]:inline-flex @[54rem]:hidden @[60rem]:inline-flex";

/**
 * The actions, on the row (beside its button, so a click does not open it) and in its window. `onReopen` asks what is not right
 * yet. `fold`: on a row, where room is short.
 */
export function RequestActions({ name, now, start, onReopen, onAgain, fold, ...run }: Run & { name: string; now: number; start?: NobodyAct; onReopen: () => void; /** "Discuss again"; absent where its chat cannot be written to. */ onAgain?: () => void; fold?: boolean }) {
  const t = REQUEST_WORDS();
  const [dating, setDating] = useState(false);
  /** The words of an open "Not yet" box; Esc keeps them in `kept`. */
  const [notYet, setNotYet] = useState<string | null>(null);
  const [kept, setKept] = useState("");
  const { row, onAsk } = run;
  const go = (act: Act, until?: number) => void runAct(run, act, until);
  const point = () => { pickTask(row.id!, row.title); onAsk!(); };
  const kind = mainAction(row, now);
  const step = row.step && kind === "answer" ? REQUEST_WORDS().step : null;
  const main = step ? { label: step.done, click: () => void runStep(run) }
    : kind === "answer" ? (onAsk ? { label: t.answer, click: point } : null)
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
  const notDone = fold && step ? [item(step.not, () => setNotYet(kept))] : [];
  // "Not yet" and "Not right yet" read the same in Indonesian: the step's own takes the place. Off a row it has its own button.
  const rest = valid.filter((a) => a !== "later" && a !== kind && !(a === "reopen" && (notDone.length || (!fold && kind === "accept"))));
  const more = [...notDone, ...rest.map((a) => item(t.act[a], () => (a === "reopen" ? onReopen() : go(a)))), ...later];
  const button = (label: string, click: () => void, variant: "outline" | "ghost", className?: string, Icon?: LucideIcon) => (
    <Button type="button" size="xs" variant={variant} className={cn("shrink-0", TAP, className)} aria-label={t.actOn(label, name)} onClick={(e) => once(e, () => { keepFocus(e); click(); })}>{Icon && <Icon aria-hidden />}{label}</Button>
  );
  if (dating) return <DateForm pick={(until) => { setDating(false); go("later", until); }} onBack={() => setDating(false)} />;
  if (step && notYet !== null) {
    return (
      <SendBackForm size="xs" optional note={notYet} onNote={setNotYet} busy={false} onSend={(note) => { setNotYet(null); setKept(""); void runStep(run, note); }}
        onEsc={(note) => { setKept(note); setNotYet(null); }} onCancel={() => { setKept(""); setNotYet(null); }} />
    );
  }
  return (
    <CardActions
      main={!main ? start && ("href" in start
        ? <a href={start.href} className={buttonVariants({ size: "xs", variant: "outline" })} aria-label={t.actOn(start.label, name)}>{start.label}</a>
        : button(start.label, start.click, "outline")) : (
        <>
          {button(main.label, main.click, "outline", undefined, step || kind === "accept" ? Check : undefined)}
          {step && button(step.not, () => setNotYet(kept), "ghost", fold ? ROW_SECOND : undefined, Undo2)}
          {/* "Not right yet" stands beside "Done"; on a row only where it is wide enough for both. */}
          {kind === "accept" && button(t.act.reopen, onReopen, "ghost", fold ? ROW_SECOND : undefined, Undo2)}
        </>
      )}
      ask={(onAsk || onAgain) && (
        // Two buttons with words do not fit a 320 px row side by side everywhere: they wrap, never cut.
        <span className="flex min-w-0 flex-wrap items-center gap-1.5 max-sm:gap-5 pointer-coarse:gap-5">
          {onAsk && <AskButton label={t.askAbout(name)} title={t.ask} onClick={point} />}
          {onAgain && <AgainAction name={name} className={cn(TAP, "text-muted-foreground")} onClick={(e) => once(e, onAgain)} />}
        </span>
      )}
      more={more}
      moreLabel={t.moreFor(name)}
    />
  );
}
