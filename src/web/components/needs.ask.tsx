import { useRef, useState, type KeyboardEvent, type ReactNode } from "react";
import { MessageCircleQuestion } from "lucide-react";
import type { NeedItem } from "../../needs/needs.types.ts";
import type { ManagerRow } from "../../server/managers.types.ts";
import { Button } from "@/components/ui/button.tsx";
import { Input } from "@/components/ui/input.tsx";
import { hashHref } from "@/lib/hash.route.ts";
import { ASK_MAX, askNeed, askTarget, dropAsk, otherChats, useAsks, type Asked } from "@/lib/needs.ask.ts";
import { chatTitle } from "@/lib/workspace.use.ts";
import { words } from "../../lang/lang.ts";

/** From this many letters or lines an answer is cut, with "Show all". */
const FOLD_ANSWER = 320;
const FOLD_LINES = 6;

const SAY = words(
  {
    ask: "Ask", askAbout: (title: string) => `Ask about: ${title}`, box: (title: string) => `Question about: ${title}`, to: (name: string) => `To ${name}`, pick: "choose another chat",
    others: "Other chats", noChat: "No chat by that name", quick: ["Explain simply", "What do you advise?", "What if I wait?"], field: "Ask in your own words…", send: "Send question",
    waits: (name: string) => `${name} answers after its current step`, reading: "Reading the chat…", retry: "Try again", closed: "a closed chat", all: "Show all", less: "Show less",
    stands: "Read from the chat; the manager waits for your answer", old: "Read from the chat; the manager does not see this",
  },
  {
    ask: "Tanya", askAbout: (title) => `Tanya tentang: ${title}`, box: (title) => `Pertanyaan tentang: ${title}`, to: (name) => `Ke ${name}`, pick: "pilih chat lain",
    others: "Chat lain", noChat: "Tidak ada chat dengan nama itu", quick: ["Jelaskan dengan sederhana", "Apa saran Anda?", "Kalau saya tunda?"], field: "Tulis pertanyaan sendiri…", send: "Kirim pertanyaan",
    waits: (name) => `${name} menjawab setelah langkahnya selesai`, reading: "Membaca chat…", retry: "Coba lagi", closed: "chat yang sudah ditutup", all: "Tampilkan semua", less: "Ringkas lagi",
    stands: "Dibaca dari chat; manager menunggu jawaban Anda", old: "Dibaca dari chat; manager tidak melihatnya",
  },
);

const LINK = "rounded-sm text-xs text-primary hover:underline focus-ring max-sm:min-h-11 max-sm:min-w-11";
const MUTED = "text-xs [overflow-wrap:anywhere] text-muted-foreground";

function Answer({ text }: { text: string }) {
  const [whole, setWhole] = useState(false);
  const t = SAY();
  const long = text.length > FOLD_ANSWER || text.split("\n").length > FOLD_LINES;
  return (
    <>
      <p className={`text-sm [overflow-wrap:anywhere] whitespace-pre-wrap ${long && !whole ? "line-clamp-6" : ""}`}>{text}</p>
      {long && <button type="button" aria-expanded={whole} onClick={() => setWhole((w) => !w)} className={`${LINK} self-start`}>{whole ? t.less : t.all}</button>}
    </>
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
  const others = to && listing ? otherChats(chats, to).filter((c) => chatTitle(c).toLowerCase().includes(wanted)) : [];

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

  const nameOf = (a: Asked) => {
    const chat = chats.find((c) => c.id === a.managerId);
    return chat ? chatTitle(chat) : t.closed;
  };
  const who = (a: Asked) => {
    const chat = chats.find((c) => c.id === a.managerId);
    return chat ? <a href={hashHref("/workspace", { root: chat.cwd, chat: chat.id })} onClick={onLeave} className={LINK}>{nameOf(a)}</a> : <span>{nameOf(a)}</span>;
  };

  const history = asks.length > 0 && (
    <ul aria-live="polite" className="flex min-w-0 flex-col gap-2">
      {asks.map((a, i) => (
        <li key={a.id} className="flex min-w-0 flex-col gap-0.5">
          <p className={MUTED}>{a.text} · {who(a)}</p>
          {a.state === "sent" && <p className={MUTED}>{a.aside ? t.reading : t.waits(nameOf(a))}</p>}
          {a.state === "answered" && <Answer text={a.answer ?? ""} />}
          {a.state === "answered" && a.aside && <p className={MUTED}>{a.aside === "stands" ? t.stands : t.old}</p>}
          {a.state === "failed" && <p role="alert" className="text-xs [overflow-wrap:anywhere] text-tone-danger-fg">{a.why}</p>}
          {a.state === "failed" && !readOnly && i === asks.length - 1 && (
            <Button type="button" size="xs" variant="outline" className="self-start" onClick={() => { dropAsk(item.key, a); ask(a.managerId, a.text); }}>{t.retry}</Button>
          )}
        </li>
      ))}
    </ul>
  );

  const form = !readOnly && shown && to && (
    <div role="group" aria-label={t.box(title)} onKeyDown={onKeyDown} className="flex min-w-0 flex-col gap-1.5 rounded-md border border-dashed p-2">
      <button type="button" aria-expanded={listing} aria-label={`${t.to(chatTitle(to))}, ${t.pick}`} onClick={() => setPicking((p) => !p)} className={`${LINK} flex min-w-0 items-center gap-1 self-start text-left [overflow-wrap:anywhere]`}>
        <MessageCircleQuestion aria-hidden className="size-3.5 shrink-0" />{t.to(chatTitle(to))}
      </button>
      {listing && (
        <ul aria-label={t.others} className="flex max-h-40 min-w-0 flex-col overflow-y-auto">
          {others.map((c) => <li key={c.id} className="min-w-0"><button type="button" onClick={() => pick(c.id)} className="block w-full rounded-sm py-1 text-left text-xs [overflow-wrap:anywhere] hover:bg-accent focus-ring max-sm:min-h-11">{chatTitle(c)}</button></li>)}
          {!others.length && <li className={MUTED}>{t.noChat}</li>}
        </ul>
      )}
      <div className="flex min-w-0 flex-wrap gap-1.5">
        {t.quick.map((q) => <Button key={q} type="button" size="xs" variant="outline" className="h-auto min-h-6 max-w-full py-1 text-left whitespace-normal" disabled={waiting} onClick={() => ask(to.id, q)}>{q}</Button>)}
      </div>
      <form className="flex min-w-0 flex-wrap gap-1.5" onSubmit={(e) => { e.preventDefault(); submit(); }}>
        <Input ref={field} aria-label={t.box(title)} value={text} maxLength={ASK_MAX} placeholder={t.field} className="h-7 min-w-32 flex-1 px-2 text-sm" onChange={(e) => setText(e.target.value)} />
        <Button type="submit" size="xs" variant="outline" className="h-7" disabled={waiting || !text.trim()}>{t.send}</Button>
      </form>
    </div>
  );

  return {
    button: to && !readOnly && <Button ref={opener} type="button" size="xs" variant="outline" className="max-sm:min-w-11" aria-expanded={shown} aria-label={t.askAbout(title)} onClick={() => setShown((s) => !s)}>{t.ask}</Button>,
    box: (history || form) && <>{history}{form}</>,
  };
}
