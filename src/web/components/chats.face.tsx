import { useEffect } from "react";
import { Bookmark } from "lucide-react";
import type { ChatRow } from "../../chats/chats.types.ts";
import { faceColor, initials } from "@/components/people.list.tsx";
import { cn } from "@/lib/cn.ts";
import { faceKey, type ChatsStore, type ChatsView } from "@/lib/chats.store.ts";
import { chatTitle } from "@/lib/chats.words.ts";

/** A conversation's round picture; initials on its colour until that came, and where there is none. Decoration: the name is written beside it. */
export function ChatFace({ chat, faces, store, size = 36 }: { chat: Pick<ChatRow, "id" | "name" | "kind" | "avatar">; faces: ChatsView["faces"]; store: ChatsStore; size?: number }) {
  const key = faceKey(chat);
  const src = key === null ? undefined : faces.get(key);
  useEffect(() => { if (key !== null) store.wantFace(chat); }, [key, store]);
  return (
    <span aria-hidden data-chat-face="" style={{ width: size, height: size, fontSize: size * 0.36 }} className={cn("flex shrink-0 items-center justify-center overflow-hidden rounded-full font-semibold select-none", faceColor(chat.id))}>
      {src ? <img src={src} alt="" className="size-full object-cover" /> : chat.kind === "self" ? <Bookmark style={{ width: size * 0.45, height: size * 0.45 }} /> : initials(chatTitle(chat))}
    </span>
  );
}
