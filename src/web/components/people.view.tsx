import { MessagesSquare } from "lucide-react";
import { EmptyState } from "@/components/empty.state.tsx";
import { PeopleList, type PeopleListProps } from "@/components/people.list.tsx";
import { PeopleThread } from "@/components/people.thread.tsx";
import { cn } from "@/lib/cn.ts";
import { words } from "../../lang/lang.ts";

const SAY = words({ choose: "Choose a chat" }, { choose: "Pilih chat" });

export interface PeopleViewProps extends Pick<PeopleListProps, "inviteHref" | "codeHref" | "store"> {
  /** The open conversation; null shows the list. */
  device: string | null;
  onOpen: (device: string | null) => void;
  className?: string;
}

/** The whole chat: in a narrow place the list, then the conversation with a back arrow; from 768 px of its own width both side by side. */
export function PeopleView({ device, onOpen, inviteHref, codeHref, store, className }: PeopleViewProps) {
  return (
    <div data-drive="private" className={cn("@container min-h-0 flex-1 overflow-hidden", className)}>
      <div className="flex h-full min-h-0">
        <PeopleList current={device} onOpen={onOpen} inviteHref={inviteHref} codeHref={codeHref} store={store} className={cn("w-full bg-background @3xl:w-80 @3xl:shrink-0 @3xl:border-r @5xl:w-96", device !== null && "hidden @3xl:flex")} />
        {device !== null ? <div className="min-w-0 flex-1"><PeopleThread device={device} onBack={() => onOpen(null)} backClass="@3xl:hidden" store={store} /></div>
          : <div className="hidden min-w-0 flex-1 items-center justify-center bg-muted/50 @3xl:flex"><EmptyState size="compact" icon={MessagesSquare} title={SAY().choose} /></div>}
      </div>
    </div>
  );
}
