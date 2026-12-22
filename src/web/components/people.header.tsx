import { useState } from "react";
import { ArrowLeft, Bell, BellOff, Download, MoreVertical, Pencil, Timer, Trash2 } from "lucide-react";
import { KEEP_DAYS, NICKNAME_MAX_CHARS, type ChatPatch, type ChatSummary, type KeepDays } from "../../people/people.types.ts";
import { ConfirmDialog } from "@/components/confirm.dialog.tsx";
import { PeopleFace } from "@/components/people.list.tsx";
import { MenuRows } from "@/components/people.menu.tsx";
import { IconButton } from "@/components/ui/icon.button.tsx";
import { Input } from "@/components/ui/input.tsx";
import { Popover } from "@/components/ui/popover.tsx";
import { cn } from "@/lib/cn.ts";
import { shown } from "@/lib/inbox.thread.view.ts";
import { chatName, deleteChatText, EXPORT_WARNING, KEEP_LABEL, keepText, seenText } from "@/lib/people.words.ts";

type Asking = "nickname" | "keep" | "export" | "delete";

export interface PeopleHeaderProps {
  chat: ChatSummary;
  now: number;
  /** Back to the list; the arrow hides itself where list and conversation stand side by side. */
  onBack?: () => void;
  backClass?: string;
  onPatch: (what: string, patch: ChatPatch) => void;
  onExport: () => void;
  onDelete: () => void;
}

/** Who it is, whether they are there, and what can be changed about this conversation. */
export function PeopleHeader({ chat, now, onBack, backClass, onPatch, onExport, onDelete }: PeopleHeaderProps) {
  const [asking, setAsking] = useState<Asking | null>(null);
  const [nickname, setNickname] = useState("");
  const [keep, setKeep] = useState<KeepDays>(0);
  const name = chatName(chat);
  const close = () => setAsking(null);
  const saveName = () => { close(); if (nickname.trim() !== (chat.nickname ?? "")) onPatch("change the name", { nickname: nickname.trim() }); };
  return (
    <header className="flex h-14 shrink-0 items-center gap-2.5 border-b bg-background px-2">
      {onBack && <IconButton label="Back to all chats" onClick={onBack} className={cn("-mr-1", backClass)}><ArrowLeft aria-hidden className="size-5" /></IconButton>}
      <PeopleFace chat={chat} size={36} />
      <div className="min-w-0 flex-1">
        <h2 className="truncate text-[15px] leading-5 font-semibold" title={chat.nickname ? shown(chat.name) : name}>{name}</h2>
        {chat.link === "linked" && <p className={cn("flex items-center gap-1 truncate text-xs", chat.online ? "text-tone-success-fg" : "text-muted-foreground")}>{seenText(chat, now)}{chat.muted && <BellOff role="img" aria-label="Muted" className="size-3" />}</p>}
      </div>
      <Popover align="end" label="Chat options" trigger={(t) => <IconButton label="Chat options" {...t}><MoreVertical aria-hidden className="size-5" /></IconButton>}>
        <MenuRows label="Chat options" items={[
          { label: "Nickname", icon: Pencil, hint: chat.nickname ? `Their device: ${shown(chat.name)}` : null, onClick: () => { setNickname(chat.nickname ?? ""); setAsking("nickname"); } },
          chat.muted ? { label: "Unmute", icon: Bell, onClick: () => onPatch("unmute this chat", { muted: false }) } : { label: "Mute", icon: BellOff, onClick: () => onPatch("mute this chat", { muted: true }) },
          { label: "Keep messages", icon: Timer, hint: KEEP_LABEL[chat.keep], onClick: () => { setKeep(chat.keep); setAsking("keep"); } },
          { label: "Export chat", icon: Download, onClick: () => setAsking("export") },
          { label: "Delete chat", icon: Trash2, danger: true, onClick: () => setAsking("delete") },
        ]} />
      </Popover>
      <ConfirmDialog open={asking === "nickname"} title={`Nickname for ${shown(chat.name)}`} confirmLabel="Save" onCancel={close} onConfirm={saveName}
        body={(
          <span className="flex flex-col gap-2 py-1">
            <Input value={nickname} maxLength={NICKNAME_MAX_CHARS} aria-label="Nickname" placeholder={shown(chat.name)} onChange={(e) => setNickname(e.target.value)} onKeyDown={(e) => { if (e.key === "Enter") { e.preventDefault(); saveName(); } }} />
            <span>Only you see it. Leave it empty to use their device's name.</span>
          </span>
        )} />
      <ConfirmDialog open={asking === "keep"} title="Keep messages" confirmLabel="Save" onCancel={close} onConfirm={() => { close(); if (keep !== chat.keep) onPatch("change how long messages are kept", { keep }); }}
        body={(
          <span role="radiogroup" aria-label="Keep messages" className="flex flex-col">
            {KEEP_DAYS.map((d) => (
              <label key={d} className="flex min-h-9 cursor-pointer items-center gap-3 text-foreground max-sm:min-h-touch"><input type="radio" name={`keep-${chat.device}`} className="size-4 accent-primary" checked={keep === d} onChange={() => setKeep(d)} />{KEEP_LABEL[d]}</label>
            ))}
            {keep !== 0 && <span className="pt-2">{keepText(keep, name)}</span>}
          </span>
        )} />
      <ConfirmDialog open={asking === "export"} title="Export chat" confirmLabel="Export" onCancel={close} onConfirm={() => { close(); onExport(); }} body={<>Saves all messages with {name} as a text file, without the files themselves. {EXPORT_WARNING}</>} />
      <ConfirmDialog open={asking === "delete"} destructive title={`Delete the chat with ${name}?`} confirmLabel="Delete chat" onCancel={close} onConfirm={() => { close(); onDelete(); }} body={deleteChatText(name)} />
    </header>
  );
}
