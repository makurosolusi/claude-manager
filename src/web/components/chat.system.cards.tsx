import { useState } from "react";
import { Shrink } from "lucide-react";
import { ActMark } from "@/components/act.mark.tsx";
import { words } from "../../lang/lang.ts";
import { fmtInt, plural } from "@/lib/format.ts";
import type { Approval } from "../../host/approvals.ts";
import { EndsLine, PressButton, RequestDetails } from "@/components/approval.actions.tsx";
import { actionWords, requestDetails, warningOf } from "@/lib/approval.sentence.ts";
import { alreadyAnswered } from "@/lib/approval.summary.ts";
import { AnsweredLine, ApprovalMark, ApprovalReadOnlyHint, BTN, GONE_TEXT, settledText, useAnswer, CheckingLine, type Checking, NEEDS_YOU_BG } from "@/components/approval.parts.tsx";
import { CodeBlock } from "@/components/claude.md.preview.tsx";
import { RelativeTime } from "@/components/relative.time.tsx";
import { Button } from "@/components/ui/button.tsx";
import { CopyText } from "@/components/workspace.message.tsx";
import { useWriteMode } from "@/lib/agent.write.ts";
import type { SysMessage } from "@/lib/chat.system.ts";
import type { TidyProps } from "@/components/tidy.scene.tsx";
import { lazyPage } from "@/lib/lazy.page.tsx";
import { answerApproval } from "@/lib/managers.client.ts";
import { needAnchor } from "@/lib/needs.jump.ts";
import { stripTaskId } from "@/lib/task.title.ts";

/** What an approval card needs from the page (a subset of SysCtx, kept here so the two files do not import each other). */
export interface ApprovalCtx { approvals?: readonly Approval[]; deviceNames?: Record<string, string>; readOnly?: boolean; checking?: Checking }

const SAY = words(
  {
    auto: (deadline: string) => `Denied automatically if nobody answers ${deadline}`, ownerFirst: "The owner may answer first",
    region: (helper: string) => `Approval request for ${helper}`, helper: "Helper", wants: "wants to run", copyCommand: "Copy command", refused: "Refused by itself",
    compacted: "Memory tidied", tidying: "Tidying memory…", carried: (n: number) => `${plural(n, "open thing")} carried over`,
  },
  {
    auto: (deadline) => `Ditolak otomatis jika tidak ada yang menjawab ${deadline}`, ownerFirst: "Pemilik bisa menjawab lebih dulu",
    region: (helper) => `Permintaan persetujuan untuk ${helper}`, helper: "Helper", wants:"ingin menjalankan", copyCommand: "Salin perintah", refused: "Ditolak otomatis",
    compacted: "Ingatan dirapikan", tidying: "Merapikan ingatan…", carried: (n) => `${fmtInt(n)} hal terbuka ikut terbawa`,
  },
);

/** A helper's request to run something: what it does in a sentence, the reason, and its two buttons inline until someone answers. */
export function ApprovalRequestCard({ msg, ctx, at }: { msg: SysMessage; ctx?: ApprovalCtx; at: string | null }) {
  const t = SAY();
  const ap = msg.approval!;
  const mode = useWriteMode();
  const readOnly = ctx?.readOnly ?? mode !== true; // unknown (null) counts as read-only
  const names = ctx?.deviceNames ?? {};
  const live = ctx?.approvals?.find((a) => a.id === ap.id);
  const [done, setDone] = useState<{ text: string; at?: string } | null>(null);
  const { busy, error, send } = useAnswer((e) => (setDone({ text: alreadyAnswered(e.serverMessage, names) }), true));
  const checking = ctx?.checking;
  const answer = (decision: "allow" | "deny") => {
    if (!checking) send(() => answerApproval(ap.id, { decision }), (a) => setDone({ text: settledText(a, names), at: a.answeredAt }));
  };
  const settled = done ?? (live && live.status !== "pending" ? { text: settledText(live, names), at: live.answeredAt } : null);
  const gone = !settled && ctx?.approvals !== undefined && !live;
  const reason = typeof live?.input.description === "string" ? stripTaskId(live.input.description) : null;
  const pending = !settled && !gone && live?.status === "pending" && live.kind === "tool";
  // From the request itself, never from the message, whose command may be cut.
  const words = pending ? actionWords(live) : null;
  return (
    <article id={needAnchor(`approval:${ap.id}`)} aria-label={t.region(ap.worker)} className={`group/reply flex min-w-0 flex-col gap-2.5 rounded-xl ${NEEDS_YOU_BG} px-4 py-3 motion-safe:transition-[opacity,translate] motion-safe:duration-200 starting:opacity-0 motion-safe:starting:translate-y-1`}>
      <header className="flex flex-wrap items-center gap-2 text-sm">
        <ApprovalMark />
        <span className="min-w-0 break-words">{t.helper} <strong className="font-medium">{ap.worker}</strong> {t.wants}</span>
        <span className="ml-auto flex items-center gap-1 text-xs text-muted-foreground tabular-nums"><CopyText text={ap.command || ap.tool} label={t.copyCommand} /><RelativeTime iso={at} clock /></span>
      </header>
      {words ? (
        <>
          <h3 className="text-base leading-snug font-medium [overflow-wrap:anywhere]">{words.title}</h3>
          <RequestDetails warning={warningOf(words)} details={requestDetails(live!.input)} shown={words.neutral} />
        </>
      ) : <CodeBlock code={ap.command || ap.tool} lang={ap.tool === "Bash" ? "bash" : ap.tool} />}
      {reason && <p className="text-sm text-muted-foreground">{reason}</p>}
      {settled && <AnsweredLine {...settled} />}
      {gone && <AnsweredLine text={GONE_TEXT} />}
      {words && !readOnly && (
        <div className="flex flex-wrap gap-2" inert={!!checking}>
          <PressButton label={words.allow} twice={words.twice} variant={words.twice ? "outline" : "default"} disabled={busy || checking === "stale"} onPress={() => answer("allow")} />
          <Button size="sm" variant="outline" disabled={busy || checking === "stale"}className={BTN} onClick={() => answer("deny")}>{words.deny}</Button>
        </div>
      )}
      {pending && readOnly && <ApprovalReadOnlyHint />}
      {pending && checking === "stale" && <CheckingLine />}
      {pending && live.expiresAt ? <EndsLine expiresAt={live.expiresAt} what={t.refused} />
        : !settled && !gone && ap.deadline && <p className="text-xs text-muted-foreground">{ap.minutes ? t.auto(ap.deadline) : t.ownerFirst}</p>}
      {error && <p role="alert" className="text-xs text-tone-danger-fg">{error}</p>}
    </article>
  );
}

/** The moving scene shown while it runs, downloaded at its first use; the thin line stands in until then. */
const LazyTidyScene = lazyPage("TidyScene", () => import("@/components/tidy.scene.tsx").then((m) => m.TidyScene), { fallback: (p) => p.line });

/**
 * "Memory tidied · 2m ago", one quiet line of its own; a click opens the summary. Never merged with a message.
 * `carried`: how many open things came along, when the host counted any; `running`: it goes on right now, shown as a scene with `self`,
 * the chat's manager.
 */
export function CompactedDivider({ at, summary, carried, running, self }: { at: string | null; summary?: string; carried?: number; running?: boolean; self?: TidyProps["self"] }) {
  const t = SAY();
  const label = running ? t.tidying : t.compacted;
  const line = (
    <>
      <span aria-hidden className="h-px flex-1 bg-border" />
      <span className="inline-flex items-center gap-1.5">{running ? <ActMark act="think" /> : <Shrink aria-hidden className="size-3.5" />}{label}{!!carried && ` · ${t.carried(carried)}`}{!running && at && <> · <RelativeTime iso={at} clock /></>}</span>
      <span aria-hidden className="h-px flex-1 bg-border" />
    </>
  );
  if (!summary) {
    const divider = <div role="separator" aria-label={label} className="flex items-center gap-3 py-1 text-xs text-muted-foreground">{line}</div>;
    return running ? <LazyTidyScene at={at} self={self} line={divider} /> : divider;
  }
  return (
    <details className="py-1 text-xs text-muted-foreground">
      <summary className="flex min-h-6 cursor-pointer list-none items-center gap-3 rounded-md outline-hidden hover:text-foreground focus-visible:outline-2 focus-visible:outline-solid focus-visible:outline-ring max-sm:min-h-11 [&::-webkit-details-marker]:hidden">{line}</summary>
      <p className="mx-auto mt-1 max-h-60 max-w-prose overflow-auto rounded-md bg-muted/50 p-2 whitespace-pre-wrap">{summary}</p>
    </details>
  );
}
