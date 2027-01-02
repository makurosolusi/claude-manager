import { ClipboardCheck, ClipboardList, FilePlus2, Laptop, MessageSquare, SquareTerminal, type LucideIcon } from "lucide-react";
import { words } from "../../lang/lang.ts";
import type { Approval } from "../../host/approvals.ts";
import { Folded, isLong, NoticeCard, type NoticeCtx } from "@/components/chat.notice.tsx";
import { ApprovalRequestCard, CompactedDivider } from "@/components/chat.system.cards.tsx";
import { RelativeTime } from "@/components/relative.time.tsx";
import { ToneBadge } from "@/components/tone.badge.tsx";
import { Face } from "@/components/workspace.team.tsx";
import { CopyText, Prose } from "@/components/workspace.message.tsx";
import { classifySystemMessage, type SysKind, type SysMessage } from "@/lib/chat.system.ts";
import type { ToneKey } from "@/lib/color.tokens.ts";
import { managerHash } from "@/lib/continue.session.ts";
import { normalizeInlineLists } from "@/lib/markdown.lists.ts";

/** What a system card may need from the page: the approvals (live), who answered from which device, read-only mode, manager names, and what a notice names. */
export interface SysCtx extends NoticeCtx {
  approvals?: readonly Approval[];
  deviceNames?: Record<string, string>;
  readOnly?: boolean;
  /** Approval cards are held unpressable until the chat is read again. */
  checking?: "quiet" | "stale";
  nameOf?: (id: string) => string | undefined;
  /** This chat's manager: its face and name in the scene of a running memory tidying. */
  self?: { name: string; animal?: string | null };
}

const TITLE_LINE_MAX = 80;
type CardKind = Exclude<SysKind, "notice" | "approval" | "compacted">;
const TONES: Record<CardKind, ToneKey> = { order: "info", addendum: "info", report: "success", peer: "neutral" };
const ICONS: Record<CardKind, LucideIcon> = { order: ClipboardList, addendum: FilePlus2, report: ClipboardCheck, peer: MessageSquare };
const SAY = words(
  {
    badge: { order: "Order", addendum: "Addendum", report: "Report", peer: "Message" },
    openChat: (name: string) => `Open the chat of ${name}`, from: (badge: string, name: string) => `${badge} from ${name}`,
    elsewhere: "from another machine", copy: "Copy message",
  },
  {
    badge: { order: "Perintah", addendum: "Tambahan", report: "Laporan", peer: "Pesan" },
    openChat: (name) => `Buka chat ${name}`, from: (badge, name) => `${badge} dari ${name}`,
    elsewhere: "dari komputer lain", copy: "Salin pesan",
  },
);
const CARD = "group/reply min-w-0 motion-safe:transition-[opacity,translate] motion-safe:duration-200 starting:opacity-0 motion-safe:starting:translate-y-1";

const isoOf = (at: number | string | null | undefined): string | null => {
  if (at === null || at === undefined || at === "") return null;
  const d = new Date(at);
  return Number.isNaN(d.getTime()) ? null : d.toISOString();
};

function Avatar({ msg }: { msg: SysMessage }) {
  if (msg.sender.type === "manager") return <Face role="manager" size={28} />;
  return <span aria-hidden className="inline-flex size-7 shrink-0 items-center justify-center rounded-full bg-muted text-muted-foreground"><SquareTerminal className="size-4" /></span>;
}

function SenderName({ msg }: { msg: SysMessage }) {
  const { name, managerId } = msg.sender;
  if (!managerId) return <span className="font-medium">{name}</span>;
  return <a href={managerHash(managerId)} aria-label={SAY().openChat(name)} className="rounded-sm font-medium outline-hidden hover:underline focus-visible:outline-2 focus-visible:outline-solid focus-visible:outline-ring">{name}</a>;
}

/** The body as markdown (inline "1. a 2. b" become a list); a long one is folded to a few lines behind Show more. */
function CardBody({ msg }: { msg: SysMessage }) {
  const lines = msg.body.split("\n");
  const first = lines.find((l) => l.trim())?.trim() ?? "";
  const rest = lines.slice(lines.findIndex((l) => l.trim()) + 1).join("\n").trim();
  // The first line stands out as a title only when it is short, plain text; anything else renders whole.
  const split = rest !== "" && first.length <= TITLE_LINE_MAX && first === msg.title;
  return (
    <div className="flex min-w-0 flex-col gap-1 text-sm">
      {split && <p className="font-medium break-words">{msg.title}</p>}
      <Folded long={isLong(msg.body)}><Prose text={normalizeInlineLists(split ? rest : msg.body)} /></Folded>
    </div>
  );
}

/** One message card: sender chip, kind badge, time and copy, then the body. */
function MessageCard({ msg, kind }: { msg: SysMessage; kind: CardKind }) {
  const t = SAY();
  const label = t.badge[kind];
  return (
    <article aria-label={t.from(label, msg.sender.name)} className={`${CARD} flex flex-col gap-1.5 rounded-xl bg-card px-3.5 py-3`}>
      <header className="flex flex-wrap items-center gap-2 text-sm">
        <Avatar msg={msg} />
        <SenderName msg={msg} />
        {msg.sender.remote && <ToneBadge tone="info" icon={Laptop}>{t.elsewhere}</ToneBadge>}
        <ToneBadge tone={TONES[kind]} icon={ICONS[kind]}>{label}</ToneBadge>
        <span className="ml-auto flex items-center gap-1 text-xs text-muted-foreground tabular-nums">
          <RelativeTime iso={msg.time} clock />
          <CopyText text={msg.body} label={t.copy} />
        </span>
      </header>
      <CardBody msg={msg} />
    </article>
  );
}

/**
 * A host, CLI or peer message, or a notice, in the chat: a left-aligned card with its sender, kind and time (a notice says in
 * plain words what happened, an approval request gets its Allow/Deny card, a compaction a divider). Text that is none of these shows as the plain line it always did.
 */
export function SystemMessage(p: { text: string; role: "user" | "notice"; system?: string; at?: number | string | null; summary?: string; ctx?: SysCtx }) {
  const time = isoOf(p.at);
  const msg = classifySystemMessage(p.text, { role: p.role, system: p.system, at: time, nameOf: p.ctx?.nameOf });
  if (!msg) return <p role="note" className="mx-auto max-w-full px-2 text-center text-xs break-words text-muted-foreground">{p.text}</p>;
  if (msg.kind === "compacted") return <CompactedDivider at={time} summary={p.summary} carried={msg.carried} running={msg.running} self={p.ctx?.self} />;
  if (msg.kind === "approval") return <ApprovalRequestCard msg={msg} ctx={p.ctx} at={time} />;
  if (msg.kind === "notice") return <NoticeCard text={p.text} at={time} ctx={p.ctx} />;
  return <MessageCard msg={msg} kind={msg.kind} />;
}
