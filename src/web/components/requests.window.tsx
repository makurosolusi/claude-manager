// The window a request's details open in (docs/plans/smart-request-cards.md): its own buttons stay in sight, Previous and Next walk
// the list he came from, and a decision is said here with its Undo.
import { useContext, useRef, useState, type ReactNode } from "react";
import type { RequestRow } from "../../tasks/requests.types.ts";
import { TAP, TAP_ROW } from "@/components/card.actions.tsx";
import { DetailWindow } from "@/components/detail.window.tsx";
import { RequestActions, type Notice } from "@/components/requests.actions.tsx";
import { RequestDetails } from "@/components/requests.details.tsx";
import { rowFacts, StartManager, type Opened, type RowContext } from "@/components/requests.row.tsx";
import { RequestTitle } from "@/components/requests.title.tsx";
import { TopicTag } from "@/components/topic.tag.tsx";
import { WhyForm } from "@/components/requests.why.tsx";
import { Button } from "@/components/ui/button.tsx";
import { discussRow } from "@/lib/chat.matter.ts";
import { cn } from "@/lib/cn.ts";
import { TONE_CLASSES } from "@/lib/color.tokens.ts";
import { pickTask } from "@/lib/companion.focus.ts";
import type { RequestRef } from "@/lib/request.open.ts";
import { seeStepList } from "@/lib/requests.act.ts";
import { requestsState } from "@/lib/requests.store.ts";
import { askedText, fullDate, REQUEST_WORDS, sentenceText, spanText } from "@/lib/requests.words.ts";

/** What was said after a click in the window; `decided`: it was a decision, so the next item is the obvious move. */
type Said = Notice & { decided: boolean };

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
  /** The short names he clicked to get here, by row key: said again over the long title, so he sees it is the same thing. */
  names?: ReadonlyMap<string, RequestRef>;
}

export function RequestWindow({ opened, onOpened, rows, ctx, opener, missing, names }: Props) {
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
  const clicked = names?.get(row.key);
  const draft = requestsState(ctx.project).drafts[row.key];
  const asking = !!ctx.tell && (ask ?? !!draft);
  const onAsk = ctx.askFor ? ctx.askFor(row) : ctx.onAsk;
  // The message box is behind the window: it closes first, so the box can take the focus.
  const askThere = onAsk && (() => { close(); setTimeout(() => { pickTask(row.id!, row.title); onAsk(); }, 0); });
  const againThere = onAsk && (!ctx.askFor || row.chatOpen)
    ? () => { close(); setTimeout(() => discussRow(row.id!, row.title, onAsk), 0); }
    : undefined;
  const setAsk = (next: boolean) => onOpened({ key: row.key, keys, ask: next });
  const about = [
    facts.steps ?? facts.progress?.text,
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
      about={clicked && clicked.name !== row.title && <TopicTag topic={clicked} hidePaths={ctx.hidePaths} className="text-xs font-medium" />}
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
            : <RequestActions key={row.key} name={facts.name} project={ctx.project} row={row} now={ctx.now} tell={tellFor(row.key, true)} onAsk={askThere} onAgain={againThere} onReopen={() => setAsk(true)} start={facts.nobody ? startFor?.(row) : undefined} />}
        </fieldset>
      )}
    >
      <RequestDetails key={row.key} row={row} hidePaths={ctx.hidePaths} now={ctx.now} />
    </DetailWindow>
  );
}
