import type { ReactNode } from "react";
import { MousePointer2 } from "lucide-react";
import type { Topic } from "../../board/board.types.ts";
import { repliedTopic } from "@/lib/answer.topic.ts";
import type { PendingSend } from "@/components/manager.session.actions.tsx";
import { PictureText } from "@/components/chat.picture.mark.tsx";
import { SentText, VoiceChip } from "@/components/pointing.chip.tsx";
import { MentionText } from "@/components/workspace.mention.chips.tsx";
import { HIS_ROW, HisLine } from "@/components/workspace.fate.tsx";
import { UserBubble } from "@/components/workspace.message.tsx";
import { QueuedLine } from "@/components/workspace.queue.tsx";
import { words } from "../../lang/lang.ts";

// His messages that are on their way, or did not get there, under the conversation.

const SAY = words(
  {
    withImages: (n: number) => `With ${n === 1 ? "1 image" : `${n} images`}`, unconfirmed: "Not confirmed", notSent: "Not sent",
    retry: "Try again", edit: "Edit", dismiss: "Dismiss", screen: "On screen", unsent: (n: number) => `${n === 1 ? "1 image was" : `${n} images were`} not sent.`,
  },
  {
    withImages: (n) => `Dengan ${n} gambar`, unconfirmed: "Belum pasti terkirim", notSent: "Belum terkirim",
    retry: "Coba lagi", edit: "Ubah", dismiss: "Tutup", screen: "Di layar", unsent: (n) => `${n} gambar tidak terkirim.`,
  },
);

const ACT = "ml-2 underline outline-hidden focus-visible:outline-2 focus-visible:outline-solid focus-visible:outline-ring max-sm:min-h-11";

/** What a failed send says about its images (Try again sends them, Edit puts them back in the message box). */
export const unsentImages = (n: number): string => SAY().unsent(n);

interface Props {
  pending: readonly PendingSend[];
  running: boolean;
  /** Who reads them. */
  name: string;
  known?: (path: string) => boolean;
  /** The requests the page knows, to name the one a reply is about. */
  topics?: readonly Topic[];
  onDismissPending: (key: string) => void;
  onRetryPending?: (key: string) => void;
  onEditPending?: (key: string) => void;
  onTakeBack?: (key: string, change: boolean) => void;
  /** Rows of the list that stand right behind the message with this uuid. */
  behind?: (uuid: string) => readonly ReactNode[];
}

export function PendingBubbles({ pending, running, name, known, topics, onDismissPending, onRetryPending, onEditPending, onTakeBack, behind }: Props) {
  const t = SAY();
  return pending.map((p) => ({ p, rows: (p.uuid && behind?.(p.uuid)) || [] })).flatMap(({ p, rows }) => [
    <li key={p.key} data-move={p.key} data-hero="sent">
      <UserBubble images={p.images}><SentText text={p.context ? `${p.text}\n\n[${p.context}]` : p.text} topic={repliedTopic(topics, p.text)} unlinked>{(said) => <PictureText text={said}>{(x) => <MentionText text={x} known={known} />}</PictureText>}</SentText></UserBubble>
      {p.screen ? (
        // As under the finished order (quick.past.row.tsx), so nothing moves when it ends.
        <div className="mt-1 flex min-w-0 flex-wrap items-center justify-end gap-2">
          <VoiceChip label={t.screen} icon={MousePointer2} />
          {!!p.at && <HisLine at={new Date(p.at).toISOString()} />}
        </div>
      ) : !!p.at && <div className={HIS_ROW}><HisLine at={new Date(p.at).toISOString()} /></div>}
      {!!p.imageCount && !p.images && !p.error && <p data-companion-row="" className="mt-1 text-right text-xs text-muted-foreground">{t.withImages(p.imageCount)}</p>}
      {!p.screen && <p data-companion-row="" className="mt-1 text-right text-xs text-muted-foreground" role="status">
        {p.error ? (
          <span className="text-tone-danger-fg">
            {p.unconfirmed ? t.unconfirmed : t.notSent}: {p.error}{p.imageCount && !p.unconfirmed ? ` ${unsentImages(p.imageCount)}` : ""}
            {onRetryPending && !p.bare && <button type="button" className={ACT} onClick={() => onRetryPending(p.key)}>{t.retry}</button>}
            {onEditPending && !p.unconfirmed && <button type="button" className={ACT} onClick={() => onEditPending(p.key)}>{t.edit}</button>}
            <button type="button" className={ACT} onClick={() => onDismissPending(p.key)}>{t.dismiss}</button>
          </span>
        ) : <QueuedLine message={p} running={running} name={name} answered={rows.length > 0} onTakeBack={onTakeBack && ((change) => onTakeBack(p.key, change))} onEdit={onEditPending && (() => onEditPending(p.key))} onDismiss={() => onDismissPending(p.key)} />}
      </p>}
    </li>,
    ...rows,
  ]);
}
