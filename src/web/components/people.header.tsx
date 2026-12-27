import { useState } from "react";
import { ArrowLeft, Bell, BellOff, Download, MoreVertical, Pencil, Timer, Trash2 } from "lucide-react";
import { KEEP_DAYS, NICKNAME_MAX_CHARS, type ChatPatch, type ChatSummary, type KeepDays } from "../../people/people.types.ts";
import { ActMark } from "@/components/act.mark.tsx";
import { ConfirmDialog } from "@/components/confirm.dialog.tsx";
import { DeviceName } from "@/components/name.mark.tsx";
import { PeopleFace } from "@/components/people.list.tsx";
import { MenuRows } from "@/components/people.menu.tsx";
import { IconButton } from "@/components/ui/icon.button.tsx";
import { Input } from "@/components/ui/input.tsx";
import { Popover } from "@/components/ui/popover.tsx";
import { cn } from "@/lib/cn.ts";
import { shown } from "@/lib/inbox.thread.view.ts";
import { PEOPLE_SAY } from "@/lib/people.say.ts";
import { chatName, keepLabel, seenText } from "@/lib/people.words.ts";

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
  const say = PEOPLE_SAY();
  const close = () => setAsking(null);
  const saveName = () => { close(); if (nickname.trim() !== (chat.nickname ?? "")) onPatch(say.changeName, { nickname: nickname.trim() }); };
  return (
    <header className="flex h-14 shrink-0 items-center gap-2.5 border-b bg-background px-2">
      {onBack && <IconButton label={say.allChats}onClick={onBack} className={cn("-mr-1", backClass)}><ArrowLeft aria-hidden className="size-5" /></IconButton>}
      <PeopleFace chat={chat} size={36} />
      <div className="min-w-0 flex-1">
        <h2 className="truncate text-[15px] leading-5 font-semibold" title={chat.nickname ? shown(chat.name) : name}>{chat.nickname ? name : <DeviceName name={name} className="flex" />}</h2>
        {chat.link === "linked" && <p className={cn("flex items-center gap-1 truncate text-xs", chat.online ? "text-tone-success-fg" : "text-muted-foreground")}>{!chat.online && <ActMark act="offline" size={12} still />}{seenText(chat, now)}{chat.muted && <BellOff role="img" aria-label={say.muted}className="size-3" />}</p>}
      </div>
      <Popover align="end" label={say.chatOptions} trigger={(t) => <IconButton label={say.chatOptions} {...t}><MoreVertical aria-hidden className="size-5" /></IconButton>}>
        <MenuRows label={say.chatOptions} items={[
          { label: say.nickname, icon: Pencil, hint: chat.nickname ? say.theirDevice(shown(chat.name)) : null, onClick: () => { setNickname(chat.nickname ?? ""); setAsking("nickname"); } },
          chat.muted ? { label: say.unmute, icon: Bell, onClick: () => onPatch(say.unmuteIt, { muted: false }) } : { label: say.mute, icon: BellOff, onClick: () => onPatch(say.muteIt, { muted: true }) },
          { label: say.keepMessages, icon: Timer, hint: keepLabel(chat.keep), onClick: () => { setKeep(chat.keep); setAsking("keep"); } },
          { label: say.exportChat, icon: Download, onClick: () => setAsking("export") },
          { label: say.deleteChat, icon: Trash2, danger: true, onClick: () => setAsking("delete") },
        ]} />
      </Popover>
      <ConfirmDialog open={asking === "nickname"} title={say.nicknameFor(shown(chat.name))} confirmLabel={say.save} onCancel={close} onConfirm={saveName}
        body={(
          <span className="flex flex-col gap-2 py-1">
            <Input value={nickname} maxLength={NICKNAME_MAX_CHARS} aria-label={say.nickname} placeholder={shown(chat.name)} onChange={(e) => setNickname(e.target.value)} onKeyDown={(e) => { if (e.key === "Enter") { e.preventDefault(); saveName(); } }} />
            <span>{say.nicknameHelp}</span>
          </span>
        )} />
      <ConfirmDialog open={asking === "keep"} title={say.keepMessages} confirmLabel={say.save} onCancel={close} onConfirm={() => { close(); if (keep !== chat.keep) onPatch(say.changeKeep, { keep }); }}
        body={(
          <span role="radiogroup" aria-label={say.keepMessages}className="flex flex-col">
            {KEEP_DAYS.map((d) => (
              <label key={d} className="flex min-h-9 cursor-pointer items-center gap-3 text-foreground max-sm:min-h-touch"><input type="radio" name={`keep-${chat.device}`} className="size-4 accent-primary" checked={keep === d} onChange={() => setKeep(d)} />{keepLabel(d)}</label>
            ))}
            {keep !== 0 && <span className="pt-2">{say.keepText(keep, name)}</span>}
          </span>
        )} />
      <ConfirmDialog open={asking === "export"} title={say.exportChat} confirmLabel={say.exportIt} onCancel={close} onConfirm={() => { close(); onExport(); }} body={<>{say.exportBody(name)} {say.exportWarning}</>} />
      <ConfirmDialog open={asking === "delete"} destructive title={say.deleteChatAsk(name)} confirmLabel={say.deleteChat} onCancel={close} onConfirm={() => { close(); onDelete(); }} body={say.deleteChatText(name)} />
    </header>
  );
}
