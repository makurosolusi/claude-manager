// The text of one live request card (docs/plans/live-card.md): the card draws only this, in the words of "Your requests".
import { Clock3 } from "lucide-react";
import type { RequestCard } from "../../board/request.card.types.ts";
import type { Proof } from "../../proofs/proofs.types.ts";
import { rowFacts } from "@/components/requests.row.tsx";
import { sentenceOf } from "@/lib/requests.smart.ts";
import { dayOf } from "@/lib/requests.store.ts";
import { askedText, dateText, REQUEST_WORDS, resultText, spanText, stateWord } from "@/lib/requests.words.ts";
import { taskText } from "@/lib/workspace.team.ts";
import { words } from "../../lang/lang.ts";

export const CARD_WORDS = words(
  {
    label: (name: string) => `Your request: ${name}`, more: (n: number) => `+${n} more`,
    opened: (when: string) => `Opened again ${when}`, unread: (when: string) => `Not checked yet · last read ${when}`,
    go: "Go to it", goNeeds: "Answer under Needs you", addedTo: (name: string) => `Added to: ${name}`,
  },
  {
    label: (name) => `Permintaan Anda: ${name}`, more: (n) => `+${n} lagi`,
    opened: (when) => `Dibuka lagi ${when}`, unread: (when) => `Belum diperiksa · terakhir dibaca ${when}`,
    go: "Ke sana", goNeeds: "Jawab di Perlu Anda", addedTo: (name) => `Ditambahkan ke: ${name}`,
  },
);

/** A clock time today, else with its date. */
function whenText(at: number, now: number): string {
  const time = new Date(at).toLocaleTimeString(REQUEST_WORDS().locale, { hour: "2-digit", minute: "2-digit" });
  return dayOf(at) === dayOf(now) ? time : `${dateText(at)} ${time}`;
}

const capital = (text: string): string => text.charAt(0).toUpperCase() + text.slice(1);

export interface CardOptions {
  now: number;
  /** The card is from this read and no newer one worked: after a reload or a failed read. */
  unreadSince?: number;
  cost?: string;
  hidePaths: boolean | undefined;
}

export function cardLines(card: RequestCard, { now, unreadSince, cost, hidePaths }: CardOptions) {
  const t = REQUEST_WORDS();
  const say = CARD_WORDS();
  const { row } = card;
  const facts = rowFacts(row, now, hidePaths);
  const kind = sentenceOf(row, now);
  const closed = row.state === "done" || row.state === "cancelled";
  const unread = unreadSince === undefined ? undefined : say.unread(whenText(unreadSince, now));
  // An old read of an open request says nothing about what happens now.
  const stale = !closed && unread !== undefined;

  let body = facts.sentence.text;
  let since: string | undefined;
  let more: string | undefined;
  const run = kind === "working" ? card.runs[0] : undefined;
  if (run) {
    body = t.sentence.working(t.who[run.who as keyof typeof t.who] ?? run.who, taskText(run.step, hidePaths));
    since = spanText(now - run.since);
    if (card.running > 1) more = say.more(card.running - 1);
  } else if (kind === "working") {
    // With no helper out it is the chat's own turn: an older "started" event must not name one.
    body = t.sentence.working(null, null);
  }
  // Without a recorded decision the result code is what tells who dropped it.
  if (kind === "cancelled" && !row.decision) {
    const result = resultText(row, row.result);
    if (result) body = taskText(result, hidePaths);
  }

  const opened = !closed && !stale && row.decision?.act === "reopen" ? say.opened(whenText(row.decision.at, now)) : undefined;
  const go = stale || (kind !== "waiting" && kind !== "checking") ? undefined : row.step && kind === "waiting" ? say.goNeeds : say.go;
  const proof: Proof | undefined = card.proof && (kind === "done" || kind === "checking" || kind === "reviewing") && !stale
    ? { ...card.proof, caption: taskText(card.proof.caption, hidePaths) }
    : undefined;

  const state = capital(stateWord(row));
  // A line that only says the state again, or that the chat is at it under "Working", is left out.
  const said = (kind === "working" && !run) || state.toLowerCase().startsWith(body.toLowerCase());

  return {
    name: facts.name,
    state: stale ? undefined : state,
    age: closed && facts.still ? t.took(spanText(facts.still.ms)) : askedText(row.askedAt, now),
    body: stale ? unread! : said ? undefined : body,
    since: stale ? undefined : since,
    tone: stale ? ("neutral" as const) : facts.sentence.tone,
    Icon: stale ? Clock3 : facts.sentence.Icon,
    motion: stale ? undefined : facts.sentence.motion,
    more: stale ? undefined : more,
    opened,
    foot: [kind === "done" ? cost : undefined, closed ? unread : undefined].filter(Boolean).join(" · ") || undefined,
    go,
    proof,
  };
}
