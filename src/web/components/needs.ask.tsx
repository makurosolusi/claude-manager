import { useRef, useState, type KeyboardEvent, type ReactNode } from "react";
import { ChevronDown, MessageCircleQuestion } from "lucide-react";
import type { NeedItem } from "../../needs/needs.types.ts";
import type { ManagerRow } from "../../server/managers.types.ts";
import { Markdown } from "@/components/claude.md.preview.tsx";
import { TAP, TAP_ROW, TAP_SPACE } from "@/components/card.actions.tsx";
import { ManagerAvatar } from "@/components/manager.avatar.tsx";
import { Button } from "@/components/ui/button.tsx";
import { Input } from "@/components/ui/input.tsx";
import { isCentralRow } from "@/lib/central.ts";
import { cn } from "@/lib/cn.ts";
import { hashHref } from "@/lib/hash.route.ts";
import { callNameOf } from "@/lib/manager.callname.ts";
import { ASK_MAX, askNeed, askTarget, dropAsk, otherChats, plainWhy, useAsks, type Asked } from "@/lib/needs.ask.ts";
import { chatTitle } from "@/lib/workspace.use.ts";
import { words } from "../../lang/lang.ts";
import { plainMarkers } from "../../voice/voice.plain.ts";

/** From this many letters or lines an answer is cut, with "Show all". */
const FOLD_ANSWER = 320;
const FOLD_LINES = 6;

const SAY = words(
  {
    ask: "Ask", askAbout: (title: string) => `Ask about: ${title}`, box: (title: string) => `Question about: ${title}`, to: "To", pick: "choose another chat",
    others: "Other chats", noChat: "No chat by that name", quick: ["Explain simply", "What do you advise?", "What if I wait?"], field: "Ask in your own words…", send: "Send question",
    waits: "answers after its current step", reading: "Reading the chat…", retry: "Try again", closed: "a closed chat", all: "Show all", less: "Show less",
    stands: "Read from the chat; the manager waits for your answer", old: "Read from the chat; the manager does not see this",
  },
  {
    ask: "Tanya", askAbout: (title) => `Tanya tentang: ${title}`, box: (title) => `Pertanyaan tentang: ${title}`, to: "Ke", pick: "pilih chat lain",
    others: "Chat lain", noChat: "Tidak ada chat dengan nama itu", quick: ["Jelaskan dengan sederhana", "Apa saran Anda?", "Kalau saya tunda?"], field: "Tulis pertanyaan sendiri…", send: "Kirim pertanyaan",
    waits: "menjawab setelah langkahnya selesai", reading: "Membaca chat…", retry: "Coba lagi", closed: "chat yang sudah ditutup", all: "Tampilkan semua", less: "Ringkas lagi",
    stands: "Dibaca dari chat; manager menunggu jawaban Anda", old: "Dibaca dari chat; manager tidak melihatnya",
  },
);

const LINK = "rounded-sm text-xs text-primary hover:underline focus-ring max-sm:min-h-11 max-sm:min-w-11";
const MUTED = "text-xs [overflow-wrap:anywhere] text-muted-foreground";

/** A chat in words: the manager's call name, then the chat's title; Central has its name only. */
const whoText = (chat: ManagerRow): string => (isCentralRow(chat) ? callNameOf(chat) : `${callNameOf(chat)} · ${chatTitle(chat)}`);

/** The same in one line with the manager's face; the title is what gets cut. */
function Who({ chat }: { chat: ManagerRow }) {
  return (
    <span className="inline-flex max-w-full min-w-0 items-center gap-1 align-bottom whitespace-nowrap">
      <ManagerAvatar animal={chat.animal} call={callNameOf(chat)} size={16} name className="shrink-0" />
      {!isCentralRow(chat) && <span className="truncate text-muted-foreground"> · {chatTitle(chat)}</span>}
    </span>
  );
}

function Answer({ text }: { text: string }) {
  const [whole, setWhole] = useState(false);
  const t = SAY();
  const long = text.length > FOLD_ANSWER || text.split("\n").length > FOLD_LINES;
  return (
    <div className="flex min-w-0 flex-col gap-1 rounded-md bg-muted/50 p-2">
      {/* A block, not a flex box: the line cut counts across its paragraphs and lists. */}
      <div className={cn("min-w-0 text-sm [overflow-wrap:anywhere] [&_h1]:text-sm [&_h2]:text-sm [&_h3]:text-sm [&>*+*]:mt-1.5", long && !whole && "line-clamp-6")}>
        <Markdown text={plainMarkers(text)} />
      </div>
      {long && <button type="button" aria-expanded={whole} onClick={() => setWhole((w) => !w)} className={`${LINK} self-start`}>{whole ? t.less : t.all}</button>}
    </div>
  );
}

interface AskProps {
  item: NeedItem;
  /** The row's own words, for the labels and for a side question. */
  title: string;
  detail?: string;
  chats: readonly ManagerRow[];
  /** The open chat. */
  open?: string;
  readOnly: boolean;
  onLeave?: () => void;
}

/** The row's Ask button, and under the buttons what was asked with its answers and the box to ask in. No chat to ask: no button. */
export function useNeedAsk({ item, title, detail, chats, open, readOnly, onLeave }: AskProps): { button: ReactNode; box: ReactNode } {
  const asks = useAsks(item);
  const [shown, setShown] = useState(false);
  const [picked, setPicked] = useState<string>();
  const [picking, setPicking] = useState(false);
  const [text, setText] = useState("");
  const opener = useRef<HTMLButtonElement>(null);
  const field = useRef<HTMLInputElement>(null);
  const t = SAY();
  const to = chats.find((c) => c.id === picked) ?? askTarget(item, chats, open);
  const waiting = asks.some((a) => a.state === "sent");
  const listing = picking || text.startsWith("@");
  const wanted = text.startsWith("@") ? text.slice(1).trim().toLowerCase() : "";
  const others = to && listing ? otherChats(chats, to).filter((c) => [chatTitle(c), callNameOf(c)].some((n) => n.toLowerCase().includes(wanted))) : [];

  const ask = (chat: string, question: string) => void askNeed({ item, to: chat, text: question, title, detail });
  const pick = (chat: string) => {
    setPicked(chat);
    setPicking(false);
    if (text.startsWith("@")) setText("");
    field.current?.focus?.();
  };
  const submit = () => {
    if (listing && text.startsWith("@")) { if (others[0]) pick(others[0].id); return; } // a name being typed is no question
    if (!to || waiting || !text.trim()) return;
    ask(to.id, text.trim());
    setText("");
  };
  const onKeyDown = (e: KeyboardEvent) => {
    if (e.key !== "Escape" || e.nativeEvent.isComposing) return;
    e.preventDefault();
    e.stopPropagation();
    if (listing) { setPicking(false); if (text.startsWith("@")) setText(""); return; }
    setShown(false);
    opener.current?.focus?.();
  };

  const who = (a: Asked) => {
    const chat = chats.find((c) => c.id === a.managerId);
    return chat ? <a href={hashHref("/workspace", { root: chat.cwd, chat: chat.id })} onClick={onLeave} className={cn(LINK, "inline-flex max-w-full items-center align-bottom")}><Who chat={chat} /></a> : <span>{t.closed}</span>;
  };
  const waits = (a: Asked) => {
    const chat = chats.find((c) => c.id === a.managerId);
    return <>{chat ? <Who chat={chat} /> : t.closed} {t.waits}</>;
  };

  const history = asks.length > 0 && (
    <ul aria-live="polite" className="flex min-w-0 flex-col gap-2">
      {asks.map((a, i) => (
        <li key={a.id} className="flex min-w-0 flex-col gap-0.5">
          <p className={MUTED}>{a.text} · {who(a)}</p>
          {a.state === "sent" && <p className={MUTED}>{a.aside ? t.reading : waits(a)}</p>}
          {a.state === "answered" && <Answer text={a.answer ?? ""} />}
          {a.state === "answered" && a.aside && <p className={MUTED}>{a.aside === "stands" ? t.stands : t.old}</p>}
          {a.state === "failed" && <p role="alert" className="text-xs [overflow-wrap:anywhere] text-tone-danger-fg">{plainWhy(a.why ?? "")}</p>}
          {a.state === "failed" && !readOnly && i === asks.length - 1 && (
            <Button type="button" size="xs" variant="outline" className={cn("self-start", TAP, TAP_SPACE)} onClick={() => { dropAsk(item.key, a); ask(a.managerId, a.text); }}>{t.retry}</Button>
          )}
        </li>
      ))}
    </ul>
  );

  const form = !readOnly && shown && to && (
    <div role="group" aria-label={t.box(title)} onKeyDown={onKeyDown} className="flex min-w-0 flex-col gap-1.5 rounded-md border border-dashed p-2">
      <button type="button" aria-expanded={listing} aria-label={`${t.to} ${whoText(to)}, ${t.pick}`} onClick={() => setPicking((p) => !p)} className="flex max-w-full min-w-0 items-center gap-1 self-start rounded-sm px-1 py-0.5 text-left text-xs hover:bg-accent focus-ring max-sm:min-h-11 max-sm:min-w-11">
        <span className="shrink-0 text-muted-foreground">{t.to} </span>
        <Who chat={to} />
        <ChevronDown aria-hidden className={cn("size-3.5 shrink-0 text-muted-foreground motion-safe:transition-transform", listing && "rotate-180")} />
      </button>
      {listing && (
        <ul aria-label={t.others} className="flex max-h-40 min-w-0 flex-col overflow-y-auto">
          {others.map((c) => <li key={c.id} className="min-w-0"><button type="button" onClick={() => pick(c.id)} className="flex w-full min-w-0 items-center rounded-sm py-1 text-left text-xs hover:bg-accent focus-ring max-sm:min-h-11"><Who chat={c} /></button></li>)}
          {!others.length && <li className={MUTED}>{t.noChat}</li>}
        </ul>
      )}
      <div className={cn("flex min-w-0 flex-wrap gap-1.5", TAP_ROW)}>
        {t.quick.map((q) => <Button key={q} type="button" size="xs" variant="outline" className={cn("h-auto min-h-6 max-w-full py-1 text-left whitespace-normal", asks.length > 0 && "min-h-5 rounded-full px-2 py-0.5 text-[11px]", TAP)} disabled={waiting} onClick={() => ask(to.id, q)}>{q}</Button>)}
      </div>
      <form className={cn("flex min-w-0 flex-wrap items-center gap-1.5", TAP_ROW)} onSubmit={(e) => { e.preventDefault(); submit(); }}>
        <Input ref={field} aria-label={t.box(title)} value={text} maxLength={ASK_MAX} placeholder={t.field} className="h-7 min-w-32 flex-1 px-2 text-sm" onChange={(e) => setText(e.target.value)} />
        <Button type="submit" size="xs" variant="outline" className={TAP} disabled={waiting || !text.trim()}>{t.send}</Button>
      </form>
    </div>
  );

  return {
    // With its word: in this row the icon alone stands away from what it asks about.
    button: to && !readOnly && (
      <Button ref={opener} type="button" size="xs" variant="ghost" className={cn(TAP, "text-muted-foreground")} aria-label={t.askAbout(title)} title={t.ask} aria-expanded={shown} onClick={() => setShown((s) => !s)}>
        <MessageCircleQuestion aria-hidden />{t.ask}
      </Button>
    ),
    box: (history || form) && <>{history}{form}</>,
  };
}
