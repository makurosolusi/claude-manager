import { useState, type ReactNode } from "react";
import type { NeedItem } from "../../needs/needs.types.ts";
import type { ManagerRow } from "../../server/managers.types.ts";
import { Markdown } from "@/components/claude.md.preview.tsx";
import { AskButton, TAP, TAP_SPACE } from "@/components/card.actions.tsx";
import { ManagerAvatar } from "@/components/manager.avatar.tsx";
import { Button } from "@/components/ui/button.tsx";
import { isCentralRow } from "@/lib/central.ts";
import { cn } from "@/lib/cn.ts";
import { hashHref } from "@/lib/hash.route.ts";
import { callNameOf } from "@/lib/manager.callname.ts";
import { askNeed, dropAsk, plainWhy, useAsks, type Asked } from "@/lib/needs.ask.ts";
import { askAbout, needChat } from "@/lib/needs.point.ts";
import { chatTitle } from "@/lib/workspace.use.ts";
import { words } from "../../lang/lang.ts";
import { plainMarkers } from "../../voice/voice.plain.ts";

/** From this many letters or lines an answer is cut, with "Show all". */
const FOLD_ANSWER = 320;
const FOLD_LINES = 6;

const SAY = words(
  {
    ask: "Ask", askAbout: (title: string) => `Ask about: ${title}`,
    waits: "answers after its current step", reading: "Reading the chat…", retry: "Try again", closed: "a closed chat", all: "Show all", less: "Show less",
    stands: "Read from the chat; the manager waits for your answer", old: "Read from the chat; the manager does not see this",
  },
  {
    ask: "Tanya", askAbout: (title) => `Tanya tentang: ${title}`,
    waits: "menjawab setelah langkahnya selesai", reading: "Membaca chat…", retry: "Coba lagi", closed: "chat yang sudah ditutup", all: "Tampilkan semua", less: "Ringkas lagi",
    stands: "Dibaca dari chat; manager menunggu jawaban Anda", old: "Dibaca dari chat; manager tidak melihatnya",
  },
);

const LINK = "rounded-sm text-xs text-primary hover:underline focus-ring max-sm:min-h-11 max-sm:min-w-11";
const MUTED = "text-xs [overflow-wrap:anywhere] text-muted-foreground";

/** A chat in one line: the manager's face and call name, then the chat's title, which is what gets cut; Central has its name only. */
export function Who({ chat }: { chat: ManagerRow }) {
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

/** The row's Ask button, which takes the item to the message box of a chat, and under the buttons what was asked with its answers. No chat to ask: no button. */
export function useNeedAsk({ item, title, detail, chats, open, readOnly, onLeave }: AskProps): { button: ReactNode; history: ReactNode } {
  const asks = useAsks(item);
  const t = SAY();
  const to = needChat(item, chats, open);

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
            <Button type="button" size="xs" variant="outline" className={cn("self-start", TAP, TAP_SPACE)} onClick={() => { dropAsk(item.key, a); void askNeed({ item, to: a.managerId, text: a.text, title, detail, still: a.aside === "stands" }); }}>{t.retry}</Button>
          )}
        </li>
      ))}
    </ul>
  );

  return {
    button: to && !readOnly && <AskButton label={t.askAbout(title)} title={t.ask} onClick={() => askAbout({ item, title, detail }, to, onLeave)} />,
    history,
  };
}
