// The window a request's details open in (docs/plans/smart-request-cards.md): its own buttons stay in sight, Previous and Next walk
// the list he came from, and a decision is said here with its Undo.
import { useContext, useRef, useState, type ReactNode } from "react";
import type { RequestRow } from "../../tasks/requests.types.ts";
import { REOPEN_WHY_MAX } from "../../tasks/tasks.types.ts";
import { TAP, TAP_ROW } from "@/components/card.actions.tsx";
import { DetailWindow } from "@/components/detail.window.tsx";
import { RequestActions, runAct, type Notice } from "@/components/requests.actions.tsx";
import { RequestDetails } from "@/components/requests.details.tsx";
import { inputClass } from "@/components/requests.input.ts";
import { rowFacts, StartManager, type Opened, type RowContext } from "@/components/requests.row.tsx";
import { RequestTitle } from "@/components/requests.title.tsx";
import { Button } from "@/components/ui/button.tsx";
import { cn } from "@/lib/cn.ts";
import { TONE_CLASSES } from "@/lib/color.tokens.ts";
import { pickTask } from "@/lib/companion.focus.ts";
import { seeStepList } from "@/lib/requests.act.ts";
import { patchRequests, requestsState } from "@/lib/requests.store.ts";
import { askedText, fullDate, REQUEST_WORDS, sentenceText, spanText } from "@/lib/requests.words.ts";
import { words } from "../../lang/lang.ts";

const SAY = words(
  { stepsDone: (steps: string) => `${steps} steps`, wrong: "What is not right yet?", send: "Send to the manager", sending: "Sending…" },
  { stepsDone: (steps) => `${steps} langkah`, wrong: "Apa yang belum beres?", send: "Kirim ke manager", sending: "Mengirim…" },
);

/** What was said after a click in the window; `decided`: it was a decision, so the next item is the obvious move. */
type Said = Notice & { decided: boolean };

function setDraft(project: string, key: string, text: string): void {
  const { [key]: _old, ...rest } = requestsState(project).drafts;
  patchRequests(project, { drafts: text ? { ...rest, [key]: text } : rest });
}

/** Asks what is wrong before the request is opened again; what he typed stays until it is sent. */
function WhyForm({ project, row, tell, focus, onDone, onBack }: { project: string; row: RequestRow; tell: (n: Notice) => void; focus: boolean; onDone: () => void; onBack: () => void }) {
  const t = SAY();
  const draft = requestsState(project).drafts[row.key] ?? "";
  const [sending, setSending] = useState(false);
  const send = async (form: Element) => {
    const why = draft.trim();
    if (!why || sending) return;
    // The form goes once it is sent: the focus stays in the window's foot.
    form.closest?.<HTMLElement>("[data-keep]")?.focus?.();
    setSending(true);
    const out = await runAct({ project, row, tell }, "reopen", undefined, why);
    setSending(false);
    if (!out?.ok) return;
    setDraft(project, row.key, "");
    onDone();
  };
  return (
    <form className="flex min-w-0 flex-col gap-2" onSubmit={(e) => { e.preventDefault(); void send(e.currentTarget); }}>
      <label className="flex min-w-0 flex-col gap-1.5 text-sm font-medium">{t.wrong}
        <textarea autoFocus={focus} required rows={3} maxLength={REOPEN_WHY_MAX} value={draft} className={cn(inputClass, "w-full py-1.5 font-normal")} onChange={(e) => setDraft(project, row.key, e.target.value)} />
      </label>
      <div className={cn("flex flex-wrap justify-end gap-2", TAP_ROW)}>
        <Button type="button" size="xs" variant="ghost" className={TAP} onClick={onBack}>{REQUEST_WORDS().back}</Button>
        <Button type="submit" size="xs" className={TAP} disabled={sending || !draft.trim()}>{sending ? t.sending : t.send}</Button>
      </div>
    </form>
  );
}

interface Props {
  opened: Opened | null;
  onOpened: (opened: Opened | null) => void;
  /** The list as last read; a row it no longer carries is shown as it was. */
  rows: readonly RequestRow[];
  ctx: RowContext;
  /** The open request's row, to give the focus back to. */
  opener: (key: string) => HTMLElement | null | undefined;
  /** What stands in the window while the open request's row is not on hand. */
  missing?: { title: string; body: ReactNode };
}

export function RequestWindow({ opened, onOpened, rows, ctx, opener, missing }: Props) {
  const t = REQUEST_WORDS();
  seeStepList(ctx.project);
  const [said, setSaid] = useState<Readonly<Record<string, Said>>>({});
  const [renaming, setRenaming] = useState(false);
  const seen = useRef(new Map<string, RequestRow>());
  // The last one opened: the window closes from it, and the focus goes to its row.
  const last = useRef(opened);
  if (opened) last.current = opened;
  const shown = useRef(!!opened);
  shown.current = !!opened;
  const key = last.current?.key;
  const row = key === undefined ? undefined : rows.find((r) => r.key === key) ?? seen.current.get(key);
  if (row) seen.current.set(row.key, row);
  const startFor = useContext(StartManager);

  /** Inside the window while it is open (a line behind it could not be pressed), in the list once it is closed. */
  const tellFor = (of: string, decided: boolean) => (n: Notice) => {
    if (shown.current) setSaid((s) => ({ ...s, [of]: { ...n, decided } }));
    else ctx.tell?.(n);
  };
  const close = () => {
    // The Undo of what he decided here stays reachable.
    const undoable = Object.values(said).findLast((n) => n.undo);
    if (undoable) ctx.tell?.(undoable);
    setSaid({});
    setRenaming(false);
    onOpened(null);
  };

  if (!row || !last.current) {
    const { keys = [], key: at = "" } = last.current ?? {};
    const walk = keys.includes(at) ? { at: keys.indexOf(at), of: keys.length, onStep: (by: -1 | 1) => onOpened({ key: keys[keys.indexOf(at) + by]!, keys }) } : undefined;
    return <DetailWindow open={!!opened && !!missing} onClose={close} opener={() => opener(at)} walk={walk} title={missing?.title ?? ""}>{missing?.body}</DetailWindow>;
  }
  const { keys, ask } = last.current;
  const at = keys.indexOf(row.key);
  const facts = rowFacts(row, ctx.now, ctx.hidePaths, ctx.journeys);
  const { sentence, still } = facts;
  // A finished row's sentence is its result, which stands first in the body: up here only the state is said.
  const stands = row.state === "done" ? sentenceText({ ...row, result: null }, "done") : sentence.text;
  const note = said[row.key];
  const draft = requestsState(ctx.project).drafts[row.key];
  const asking = !!ctx.tell && (ask ?? !!draft);
  const onAsk = ctx.askFor ? ctx.askFor(row) : ctx.onAsk;
  // The message box is behind the window: it closes first, so the box can take the focus.
  const askThere = onAsk && (() => { close(); setTimeout(() => { pickTask(row.id!, row.title); onAsk(); }, 0); });
  const setAsk = (next: boolean) => onOpened({ key: row.key, keys, ask: next });
  const about = [
    facts.steps && SAY().stepsDone(facts.steps),
    askedText(row.askedAt, ctx.now),
    still && (still.kind === "took" ? t.tookLabel(spanText(still.ms)) : t.stillFor(spanText(still.ms))),
  ].filter(Boolean);
  return (
    <DetailWindow
      open={!!opened}
      onClose={close}
      guard={!!draft?.trim() || renaming}
      opener={() => opener(row.key)}
      walk={at < 0 ? undefined : { at, of: keys.length, nextMain: !!note?.decided && !!note.undo, onStep: (by) => { setRenaming(false); onOpened({ key: keys[at + by]!, keys }); } }}
      title={ctx.tell && !ctx.stale ? <RequestTitle key={row.key} project={ctx.project} row={row} hidePaths={ctx.hidePaths} tell={tellFor(row.key, false)} onTyping={setRenaming} /> : facts.name}
      state={(
        <div className="flex min-w-0 flex-col gap-0.5 text-xs">
          <span className={cn("flex min-w-0 items-start gap-1", sentence.tone === "neutral" ? "text-muted-foreground" : TONE_CLASSES[sentence.tone].text)}>
            <sentence.Icon aria-hidden className="mt-0.5 size-3 shrink-0" />
            <span className="min-w-0 break-words">{stands}</span>
          </span>
          <time className="text-muted-foreground" dateTime={new Date(row.askedAt).toISOString()} title={fullDate(row.askedAt)}>{about.join(" · ")}</time>
        </div>
      )}
      footer={ctx.tell && (
        // Focus lands here when the button he pressed is gone, so the arrow keys keep working.
        <fieldset disabled={ctx.stale} data-keep tabIndex={-1} className="@container flex min-w-0 flex-col gap-2 outline-hidden">
          {note && (
            <div role={note.tone === "danger" ? "alert" : "status"} className={cn("flex min-w-0 flex-wrap items-center gap-2 text-sm", note.tone === "danger" && "text-tone-danger-fg", TAP_ROW)}>
              <span className="min-w-0 break-words">{note.text}</span>
              {note.undo && <Button type="button" size="xs" variant="outline" className={TAP} onClick={() => { const { undo } = note; setSaid((s) => ({ ...s, [row.key]: { ...note, undo: undefined } })); undo!(); }}>{t.undo}</Button>}
            </div>
          )}
          {asking
            ? <WhyForm key={row.key} project={ctx.project} row={row} tell={tellFor(row.key, true)} focus={!!ask} onDone={() => setAsk(false)} onBack={() => setAsk(false)} />
            : <RequestActions key={row.key} name={facts.name} project={ctx.project} row={row} now={ctx.now} tell={tellFor(row.key, true)} onAsk={askThere} onReopen={() => setAsk(true)} start={facts.nobody ? startFor?.(row) : undefined} />}
        </fieldset>
      )}
    >
      <RequestDetails key={row.key} row={row} hidePaths={ctx.hidePaths} now={ctx.now} />
    </DetailWindow>
  );
}
