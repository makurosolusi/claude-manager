import { useState } from "react";
import { Check, Lock, Shield, ShieldBan, ShieldCheck, SquareTerminal } from "lucide-react";
import { TONE_CLASSES } from "@/lib/color.tokens.ts";
import type { Approval } from "../../host/approvals.ts";
import { words } from "../../lang/lang.ts";
import { GONE_BY } from "@/components/manager.session.model.tsx";
import { denialKind, denialText } from "../../policy/policy.denial.ts";
import { RelativeTime } from "@/components/relative.time.tsx";
import { ToneBadge } from "@/components/tone.badge.tsx";
import { buttonVariants } from "@/components/ui/button.tsx";
import { RUN_HINT } from "@/lib/approval.codes.ts";
import { decidedByManager, endedByItself, whoAnswered } from "@/lib/approval.summary.ts";
import { cn } from "@/lib/cn.ts";
import { hashHref } from "@/lib/hash.route.ts";
import { ManagersApiError } from "@/lib/managers.client.ts";
import { fmtDuration } from "@/lib/format.ts";
import { SECOND_TICK_MS, useNow } from "@/lib/now.ts";
import { refreshInbox } from "@/lib/use.managers.ts";
import { settingsHref } from "@/lib/settings.routes.ts";

export { RUN_HINT };
/** Stands for an item that left the pending list without an answer from this page. A code: `AnsweredLine` draws the sentence. */
export const GONE_TEXT = "approval-gone";

const SAY = words(
  {
    request: "Approval request",
    checking: "Checking if this still needs you…", gone:"No longer waiting (answered elsewhere or expired)", readOnly: "Read-only: answer from the terminal with",
    answeredFrom: (allowed: boolean, who: string) => `${allowed ? "Allowed" : "Denied"} from ${who}`,
    verdict: (allowed: boolean) => (allowed ? "Allowed" : "Denied"),
    planReady: "Plan ready —", review: "review the plan above", inChat: "in the chat",
    waiting: (tool: string) => `${tool} waiting in terminal`, waitingIn: "Waiting in terminal", openTerminal: "Open terminal",
    blocked: (tool: string) => `Blocked by Protection: ${tool || "tool"}, one step was stopped.`, rules: "Review rules", details: "Details", denial: denialText,
    changed: "Not allowed: the project or file changed while this waited, so nothing ran", expired: "Not allowed: this request had already expired, so nothing ran",
  },
  {
    request: "Permintaan persetujuan",
    checking: "Memeriksa apakah masih menunggu Anda…", gone: "Sudah tidak menunggu (dijawab di tempat lain atau kedaluwarsa)", readOnly: "Hanya baca: jawab dari terminal dengan",
    answeredFrom: (allowed, who) => `${allowed ? "Diizinkan" : "Ditolak"} dari ${who}`,
    verdict: (allowed) => (allowed ? "Diizinkan" : "Ditolak"),
    planReady: "Rencana siap —", review: "tinjau rencana di atas", inChat: "di chat",
    waiting: (tool) => `${tool} menunggu di terminal`, waitingIn: "Menunggu di terminal", openTerminal: "Buka terminal",
    blocked: (tool) => `Diblokir oleh Protection: ${tool || "tool"}, satu langkah dihentikan.`, rules: "Tinjau aturan", details: "Rincian",
    denial: (kind, tool) => (kind === "connection"
      ? "Satu langkah yang bisa membaca kunci masuk Anda yang tersimpan dihentikan. Tidak ada yang dibaca."
      : `Satu langkah ${tool || "tool"} dihentikan: aturan keamanan claude-manager tidak mengizinkannya.`),
    changed: "Tidak diizinkan: proyek atau filenya berubah selama menunggu, jadi tidak ada yang dijalankan", expired: "Tidak diizinkan: permintaan ini sudah kedaluwarsa, jadi tidak ada yang dijalankan",
  },
);
/** The chat was not read since it was shown or linked: an open card is not to be pressed. `stale`: for long enough to say so. */
export type Checking = "quiet" | "stale";
export const CheckingLine = () => <p role="status" className="text-xs text-muted-foreground">{SAY().checking}</p>;

/** Button class shared by the cards: full-width tap targets at phone width. */
export const BTN = "max-sm:min-h-11 max-sm:flex-1";

/** Read-only dashboard: no buttons, the terminal is the way to answer. */
export function ApprovalReadOnlyHint() {
  return (
    <p className="flex items-center gap-1.5 text-xs text-muted-foreground">
      <Lock aria-hidden className="size-3.5 shrink-0" />
      {SAY().readOnly} <code className="font-mono">{RUN_HINT}</code>.
    </p>
  );
}

/** Why his yes became a no; null for any other answer. */
export const voidedText = (a: Pick<Approval, "voided" | "by">): string | null => (a.voided ? (a.by === "timeout" ? SAY().expired : SAY().changed) : null);

/** "Allowed from Laptop", "Allowed · Decided by Manager parrot", or how it ended without an answer from him ("Answered in the terminal": its outcome is unknown). */
export const settledText = (a: Pick<Approval, "status" | "by" | "voided">, names: Record<string, string>): string => {
  const ended = voidedText(a) ?? endedByItself(a.by);
  if (ended) return ended;
  if (a.by === GONE_BY) return SAY().gone;
  const allowed = a.status === "allowed";
  const manager = decidedByManager(a.by, names);
  return manager ? `${SAY().verdict(allowed)} · ${manager}` : SAY().answeredFrom(allowed, whoAnswered(a.by, names));
};

/** Rule suggestions the CLI attached to a tool prompt ("Always allow in this project"); none for questions, plans and prompts without any. */
export const suggestionsOf = (a: Approval): unknown[] => {
  const s = (a as { suggestions?: unknown }).suggestions;
  return a.kind === "tool" && Array.isArray(s) ? s : [];
};

/** DOM id of a chat message row (manager.chat.list.tsx), the target of the plan link. */
export const messageAnchor = (id: string): string => `msg-${id}`;

/** "Plan ready — review the plan above in the chat", with the middle part scrolling to the message that holds the plan. */
export function PlanLink({ planId }: { planId: string }) {
  const go = () => document.getElementById(messageAnchor(planId))?.scrollIntoView({ behavior: "smooth", block: "start" });
  return (
    <p className="text-sm">
      {SAY().planReady}{" "}
      <button type="button" onClick={go} className="min-h-11 rounded-sm font-medium underline underline-offset-4 outline-hidden focus-visible:outline-2 focus-visible:outline-solid focus-visible:outline-ring sm:min-h-0">
        {SAY().review}
      </button>{" "}
      {SAY().inChat}
    </p>
  );
}

/** The surface of a card that needs the owner: amber, at half strength in the dark so a wide card is not a brown slab. */
export const NEEDS_YOU_BG = "bg-tone-warning-bg dark:bg-tone-warning-bg/50";
/** A badge or mark on that surface: the amber fill would vanish, so one neutral step darker. */
export const ON_AMBER = "bg-foreground/[0.08]";

/** The head of an approval card, the same wherever it shows: a shield and what kind of answer is asked. */
export function ApprovalMark({ label }: { label?: string }) {
  // A permission has no label of its own; a question and a plan bring theirs.
  const Icon = label ? Shield : ShieldCheck;
  return (
    <>
      <span aria-hidden className={`inline-flex size-7 shrink-0 items-center justify-center rounded-full ${ON_AMBER} ${TONE_CLASSES.warning.text}`}><Icon className="size-4" /></span>
      {/* No picture: the circle beside it is the one. */}
      <ToneBadge tone="warning" icon={null} className={ON_AMBER}>{label ?? SAY().request}</ToneBadge>
    </>
  );
}

/** A prompt waiting in a terminal manager's TUI: answered only there, so the card opens the terminal instead of Allow/Deny. */
export function TerminalWaitCard({ approval, compact }: { approval: Approval; compact: boolean }) {
  return (
    <article aria-label={SAY().waiting(approval.tool)} className={cn("flex min-w-0 flex-col rounded-lg", NEEDS_YOU_BG, compact ? "gap-2 p-3" : "gap-3 p-4")}>
      <header className="flex flex-wrap items-center gap-2">
        <ToneBadge tone="warning" icon={SquareTerminal} className={ON_AMBER}>{approval.tool}</ToneBadge>
        <span className="text-sm font-medium text-foreground">{SAY().waitingIn}</span>
        <span className="ml-auto text-xs text-muted-foreground"><RelativeTime iso={approval.createdAt} clock /></span>
      </header>
      <a href={hashHref(`/managers/${encodeURIComponent(approval.managerId)}`)} className={cn(buttonVariants({ size: "sm" }), "min-h-11 sm:min-h-8 sm:self-start")}>
        {SAY().openTerminal}
      </a>
    </article>
  );
}

/**
 * A step Protection stopped on its own. `reason` is the agent message that came with the block, when the chat has it: a claude-manager
 * guard then says why in plain words (and the raw message sits in a closed "Details" fold). Without it the cause is unknown, so it never
 * claims the tool is not allowed; it links to the rules page.
 */
export function BlockedRow({ tool, reason }: { tool: string; reason?: string | null }) {
  const kind = denialKind(reason ?? undefined);
  return (
    <div role="status" className="flex flex-col gap-1 rounded-lg bg-tone-danger-bg px-3 py-2 text-sm text-tone-danger-fg">
      <p className="flex items-center gap-2">
        <ShieldBan aria-hidden className="size-4 shrink-0" />
        <span className="min-w-0 break-words">
          {kind ? SAY().denial(kind, tool) : <>{SAY().blocked(tool)}<a href={settingsHref("protection")} className="underline underline-offset-2">{SAY().rules}</a></>}
        </span>
      </p>
      {kind && reason && (
        <details className="text-xs">
          <summary className="flex min-h-11 cursor-pointer items-center sm:min-h-0">{SAY().details}</summary>
          <p className="break-words">{reason}</p>
        </details>
      )}
    </div>
  );
}

/** The collapsed card once someone answered: "Allowed from Laptop · 4s". */
export function AnsweredLine({ text, at }: { text: string; at?: string }) {
  const now = useNow(SECOND_TICK_MS);
  const t = at ? Date.parse(at) : NaN;
  return (
    <p role="status" className="flex items-center gap-2 rounded-lg bg-foreground/[0.04] px-3 py-2 text-sm text-muted-foreground">
      <Check aria-hidden className="size-4 shrink-0 text-tone-success" />
      <span className="min-w-0 break-words">{text === GONE_TEXT ? SAY().gone : text}{Number.isNaN(t) ? "" : ` · ${fmtDuration(now - t)}`}</span>
    </p>
  );
}

/**
 * One answer click: runs `call`, then `onOk`. A 409 the card recognises (already answered, policy changed) collapses it through
 * `onConflict`; any other failure comes back as the text to show on the card. Always refreshes the inbox when nothing is left to show.
 */
export async function answerFlow<T>(call: () => Promise<T>, onOk: (v: T) => void, onConflict: (err: ManagersApiError) => boolean, refresh: () => void = refreshInbox): Promise<string | null> {
  try {
    onOk(await call());
    refresh();
    return null;
  } catch (e) {
    if (e instanceof ManagersApiError && e.status === 409 && onConflict(e)) {
      refresh();
      return null;
    }
    return e instanceof ManagersApiError ? e.serverMessage : (e as Error).message;
  }
}

/** Runs one answer call: tracks busy and the error text (see `answerFlow`). */
export function useAnswer(onConflict: (err: ManagersApiError) => boolean) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const send = async <T,>(call: () => Promise<T>, onOk: (v: T) => void) => {
    setBusy(true);
    setError(null);
    setError(await answerFlow(call, onOk, onConflict));
    setBusy(false);
  };
  return { busy, error, send };
}
