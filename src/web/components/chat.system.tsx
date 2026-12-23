import { useState } from "react";
import { Info, Monitor, SquareTerminal } from "lucide-react";
import { words } from "../../lang/lang.ts";
import type { Approval } from "../../host/approvals.ts";
import { ApprovalRequestCard, CompactedDivider } from "@/components/chat.system.cards.tsx";
import { RelativeTime } from "@/components/relative.time.tsx";
import { ToneBadge } from "@/components/tone.badge.tsx";
import { Face } from "@/components/workspace.team.tsx";
import { CopyText, Prose } from "@/components/workspace.message.tsx";
import { classifySystemMessage, type SysKind, type SysMessage } from "@/lib/chat.system.ts";
import type { ToneKey } from "@/lib/color.tokens.ts";
import { managerHash } from "@/lib/continue.session.ts";
import { normalizeInlineLists } from "@/lib/markdown.lists.ts";

/** What a system card may need from the page: the approvals (live), who answered from which device, read-only mode, manager names. */
export interface SysCtx {
  approvals?: readonly Approval[];
  deviceNames?: Record<string, string>;
  readOnly?: boolean;
  nameOf?: (id: string) => string | undefined;
}

/** A body over this many characters or lines starts folded behind Show more. */
const FOLD_CHARS = 600;
const FOLD_LINES = 10;
const TITLE_LINE_MAX = 80;
const TONES: Record<SysKind, ToneKey> = { order: "info", addendum: "info", report: "success", peer: "neutral", notice: "neutral", approval: "warning", compacted: "neutral" };
const SAY = words(
  {
    badge: { order: "Order", addendum: "Addendum", report: "Report", peer: "Message", notice: "Notice", approval: "Approval request", compacted: "Compacted" },
    openChat: (name: string) => `Open the chat of ${name}`, from: (badge: string, name: string) => `${badge} from ${name}`,
    more: "Show more", less: "Show less", elsewhere: "from another machine", copy: "Copy message",
  },
  {
    badge: { order: "Perintah", addendum: "Tambahan", report: "Laporan", peer: "Pesan", notice: "Pemberitahuan", approval: "Permintaan persetujuan", compacted: "Dipadatkan" },
    openChat: (name) => `Buka chat ${name}`, from: (badge, name) => `${badge} dari ${name}`,
    more: "Tampilkan lebih banyak", less: "Tampilkan lebih sedikit", elsewhere: "dari komputer lain", copy: "Salin pesan",
  },
);
const CARD = "group/reply min-w-0 motion-safe:transition-[opacity,translate] motion-safe:duration-200 starting:opacity-0 motion-safe:starting:translate-y-1";

const isoOf = (at: number | string | null | undefined): string | null => {
  if (at === null || at === undefined || at === "") return null;
  const d = new Date(at);
  return Number.isNaN(d.getTime()) ? null : d.toISOString();
};

function Avatar({ msg }: { msg: SysMessage }) {
  if (msg.sender.type === "manager") return <Face role="manager" size={22} />;
  const Icon = msg.sender.type === "owner-cli" ? SquareTerminal : Info;
  return <span aria-hidden className="inline-flex size-[22px] shrink-0 items-center justify-center rounded-full bg-muted text-muted-foreground"><Icon className="size-3.5" /></span>;
}

function SenderName({ msg }: { msg: SysMessage }) {
  const { name, managerId } = msg.sender;
  if (!managerId) return <span className="font-medium">{name}</span>;
  return <a href={managerHash(managerId)} aria-label={SAY().openChat(name)} className="rounded-sm font-medium outline-hidden hover:underline focus-visible:outline-2 focus-visible:outline-solid focus-visible:outline-ring">{name}</a>;
}

/** The body as markdown (inline "1. a 2. b" become a list); a long one is folded to a few lines behind Show more. */
function CardBody({ msg }: { msg: SysMessage }) {
  const [open, setOpen] = useState(false);
  const lines = msg.body.split("\n");
  const first = lines.find((l) => l.trim())?.trim() ?? "";
  const rest = lines.slice(lines.findIndex((l) => l.trim()) + 1).join("\n").trim();
  // The first line stands out as a title only when it is short, plain text; anything else renders whole.
  const split = msg.kind !== "notice" && rest !== "" && first.length <= TITLE_LINE_MAX && first === msg.title;
  const long = !!msg.lead || msg.body.length > FOLD_CHARS || lines.length > FOLD_LINES;
  return (
    <div className="flex min-w-0 flex-col gap-1 text-sm">
      {split && <p className="font-medium break-words">{msg.title}</p>}
      {msg.lead && <p>{msg.lead}</p>}
      {(open || !msg.lead) && (
        <div className={long && !open ? "max-h-28 overflow-hidden [mask-image:linear-gradient(to_bottom,black_60%,transparent)]" : undefined}>
          <Prose text={normalizeInlineLists(split ? rest : msg.body)} />
        </div>
      )}
      {long && (
        <button type="button" aria-expanded={open} onClick={() => setOpen(!open)} className="min-h-6 w-fit rounded-sm text-xs font-medium text-muted-foreground outline-hidden hover:text-foreground focus-visible:outline-2 focus-visible:outline-solid focus-visible:outline-ring max-sm:min-h-11">
          {open ? SAY().less : SAY().more}
        </button>
      )}
    </div>
  );
}

/** One message card: sender chip, kind badge, time and copy, then the body. A notice is the slim variant (no border). */
function MessageCard({ msg }: { msg: SysMessage }) {
  const t = SAY();
  const label = t.badge[msg.kind];
  const slim = msg.kind === "notice";
  return (
    <article aria-label={t.from(label, msg.sender.name)}className={`${CARD} flex flex-col gap-1.5 ${slim ? "rounded-lg bg-muted/40 px-3 py-2" : "rounded-xl border bg-card px-3.5 py-3 shadow-xs hover:border-foreground/20 motion-safe:transition-colors"}`}>
      <header className="flex flex-wrap items-center gap-2 text-sm">
        <Avatar msg={msg} />
        <SenderName msg={msg} />
        {msg.sender.remote && <ToneBadge tone="info" icon={Monitor}>{t.elsewhere}</ToneBadge>}
        <ToneBadge tone={TONES[msg.kind]}>{label}</ToneBadge>
        <span className="ml-auto flex items-center gap-1 text-xs text-muted-foreground">
          <RelativeTime iso={msg.time} />
          <CopyText text={msg.body} label={t.copy} />
        </span>
      </header>
      <CardBody msg={msg} />
    </article>
  );
}

/**
 * A host, CLI or peer message, or a notice, in the chat: a left-aligned card with its sender, kind and time (an approval request
 * gets its Allow/Deny card, a compaction a divider). Text that is none of these shows as the plain line it always did.
 */
export function SystemMessage(p: { text: string; role: "user" | "notice"; system?: string; at?: number | string | null; summary?: string; ctx?: SysCtx }) {
  const time = isoOf(p.at);
  const msg = classifySystemMessage(p.text, { role: p.role, system: p.system, at: time, nameOf: p.ctx?.nameOf });
  if (!msg) return <p role="note" className="mx-auto max-w-full px-2 text-center text-xs break-words text-muted-foreground">{p.text}</p>;
  if (msg.kind === "compacted") return <CompactedDivider at={time} summary={p.summary} carried={msg.carried} running={msg.running} />;
  if (msg.kind === "approval") return <ApprovalRequestCard msg={msg} ctx={p.ctx} at={time} />;
  return <MessageCard msg={msg} />;
}
