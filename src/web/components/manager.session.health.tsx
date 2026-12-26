import { useState } from "react";
import { CircleAlert, CircleCheck, Info, LoaderCircle, TriangleAlert, X } from "lucide-react";
import type { HealthItem } from "../../server/managers.types.ts";
import { Button } from "@/components/ui/button.tsx";
import { TONE_CLASSES } from "@/lib/color.tokens.ts";
import { cn } from "@/lib/cn.ts";
import { runHealthAction, type HealthHandlers } from "@/lib/health.action.ts";
import { ManagersApiError, updateClaudeCode } from "@/lib/managers.client.ts";
import { CLAUDE_NEWEST_UNDO_VERB, CLAUDE_RECHECK_VERB, checkedText, recheckClaude, undoNewestClaude } from "@/lib/claude.version.client.ts";
import { sayWarning } from "@/lib/host.say.ts";
import { isClosable } from "@/lib/health.closed.ts";
import { isLoopbackHost } from "@/components/devices.pair.tsx";
import { words } from "../../lang/lang.ts";

const SAY = words(
  {
    region: "Health", run: "Run", updating: "Updating Claude Code…", checking: "Checking…", recheck: "Re-check", dismiss: "Dismiss", details: "Details",
    checkFailed: (why: string) => `Couldn't check Claude Code. ${why}`, undoFailed: (why: string) => `Couldn't undo. ${why}`, updateFailed: (why: string) => `Couldn't update Claude Code. ${why}`,
  },
  {
    region: "Kondisi chat", run: "Jalankan", updating: "Memperbarui Claude Code…", checking: "Memeriksa…", recheck: "Periksa lagi", dismiss: "Tutup", details: "Rincian",
    checkFailed: (why) => `Claude Code tidak bisa diperiksa. ${why}`, undoFailed: (why) => `Tidak bisa diurungkan. ${why}`, updateFailed: (why) => `Claude Code tidak bisa diperbarui. ${why}`,
  },
);
const whyOf = (e: unknown): string => (e instanceof ManagersApiError ? e.serverMessage : (e as Error).message);

const SEVERITY = {
  info: { tone: "info", icon: Info },
  warn: { tone: "warning", icon: TriangleAlert },
  error: { tone: "danger", icon: CircleAlert },
} as const;

/** The text keeps a readable basis: with `flex-1` (basis 0) it never wrapped below the action and shrank to one character a line. */
export const MESSAGE = "min-w-0 flex-[1_1_12rem] [overflow-wrap:anywhere]";

/** Verbs `runHealthAction` runs; any other warning without a link shows its message only. */
const HOST_VERBS = ["recover", "continue", "checkpoint", "connection.restart"];
export const CLAUDE_UPDATE_VERB = "claude.update";

/** The Update button's run: `busy` while `claude update` runs, then the host's plain answer (or the error). */
export type UpdateState = { busy: true } | { busy: false; ok: boolean; message: string; binary?: string | null } | null;

/** The update installs software on the computer running the dashboard: only a writable page opened there gets the button (the server checks too). */
export const canUpdateClaude = (readOnly: boolean, hostname = typeof location === "undefined" ? "127.0.0.1" : location.hostname) => !readOnly && isLoopbackHost(hostname);

/** The one control a warning gets: a host call, a dashboard link, or a CLI hint. */
function PrimaryAction({ item, readOnly, busy, handlers, update, onUpdate }: { item: HealthItem; readOnly: boolean; busy: boolean; handlers: HealthHandlers; update: UpdateState; onUpdate: () => void }) {
  const a = item.primaryAction;
  const label = sayWarning(item).action;
  if (a.verb === CLAUDE_UPDATE_VERB && canUpdateClaude(readOnly)) {
    return (
      <Button size="sm" disabled={update?.busy} onClick={onUpdate} className="max-sm:min-h-11">
        {update?.busy && <LoaderCircle aria-hidden className="motion-safe:animate-spin" />}{update?.busy ? SAY().updating : label}
      </Button>
    );
  }
  if (item.link && "cli" in item.link) {
    return <span className="text-xs">{SAY().run} <code className="rounded-sm bg-muted px-1 font-mono">{item.link.cli}</code></span>;
  }
  if (item.link) {
    return (
      <a href={item.link.href} className="inline-flex min-h-8 items-center rounded-md border bg-background px-3 text-xs font-medium outline-hidden hover:bg-accent focus-visible:outline-2 focus-visible:outline-solid focus-visible:outline-ring max-sm:min-h-11">
        {label}
      </a>
    );
  }
  if (readOnly || !HOST_VERBS.includes(a.verb) || (a.verb === "connection.restart" && !handlers.restartConnection)) return null;
  return <Button size="sm" variant="outline" disabled={busy} onClick={() => runHealthAction(a, handlers)} className="max-sm:min-h-11">{label}</Button>;
}

interface Props {
  health: HealthItem[];
  readOnly: boolean;
  busy: boolean;
  handlers: HealthHandlers;
  /** He closes a warning that does not stop the chat; the caller keeps what is closed (health.closed.ts). */
  onClose?: (code: string) => void;
  /** Over the message box, whose column already sets the edges. */
  inStack?: boolean;
}

/** A Claude Code warning's binary, "Last checked" and Re-check: the host reads the version again and the pushed health follows. */
function ClaudeCheck({ item, readOnly, recheck, onRecheck }: { item: HealthItem; readOnly: boolean; recheck: boolean; onRecheck: () => void }) {
  if (!item.claude) return null;
  return (
    <span className="flex basis-full flex-wrap items-center gap-x-2 gap-y-1 text-xs opacity-80">
      {item.claude.path && <code className="font-mono [overflow-wrap:anywhere]">{item.claude.path}</code>}
      <span>{checkedText(item.claude.checkedAt)}</span>
      {!readOnly && item.primaryAction.verb !== CLAUDE_RECHECK_VERB && <Button size="sm" variant="ghost" disabled={recheck} onClick={onRecheck} className="h-6 px-2 max-sm:min-h-11">{recheck ? SAY().checking : SAY().recheck}</Button>}
    </span>
  );
}

/** Health warnings under the header (spec §7.5), each with its one primary action. */
export function HealthStrip({ health, readOnly, busy, handlers, onClose, inStack }: Props) {
  const [update, setUpdate] = useState<UpdateState>(null);
  const [recheck, setRecheck] = useState(false);
  const onRecheck = () => {
    setRecheck(true);
    recheckClaude().then(
      () => setRecheck(false),
      (e: unknown) => (setRecheck(false), setUpdate({ busy: false, ok: false, message: SAY().checkFailed(whyOf(e)) })),
    );
  };
  const onUndoNewest = () => {
    setRecheck(true);
    undoNewestClaude().then(
      () => setRecheck(false),
      (e: unknown) => (setRecheck(false), setUpdate({ busy: false, ok: false, message: SAY().undoFailed(whyOf(e)) })),
    );
  };
  const onUpdate = () => {
    setUpdate({ busy: true });
    updateClaudeCode().then(
      (r) => setUpdate({ busy: false, ok: r.ok, message: r.message, binary: r.binary }),
      (e: unknown) => setUpdate({ busy: false, ok: false, message: SAY().updateFailed(whyOf(e)) }),
    );
  };
  // The outdated warning goes once the host re-reads the version; the result line stays until the page changes.
  const done = update && !update.busy ? update : null;
  if (health.length === 0 && !done) return null;
  const t = SAY();
  return (
    <ul aria-label={t.region} className={cn("flex flex-col gap-1.5", !inStack && "border-b px-3 py-2 sm:px-4")}>
      {done && (
        <li role="status" className={cn("flex flex-wrap items-center gap-x-3 gap-y-1.5 rounded-md border px-3 py-1.5 text-sm", TONE_CLASSES[done.ok ? "success" : "danger"].badge)}>
          {done.ok ? <CircleCheck aria-hidden className="size-4 shrink-0" /> : <CircleAlert aria-hidden className="size-4 shrink-0" />}
          <span className={MESSAGE}>{done.message}{done.binary && <> <code className="font-mono text-xs">{done.binary}</code></>}</span>
          <Button size="sm" variant="ghost" onClick={() => setUpdate(null)} className="max-sm:min-h-11">{t.dismiss}</Button>
        </li>
      )}
      {health.map((h) => {
        const s = SEVERITY[h.severity];
        const { text, action } = sayWarning(h);
        const closable = onClose && isClosable(h);
        return (
          <li key={h.code} className={cn("flex flex-wrap items-center gap-x-3 gap-y-1.5 rounded-md border px-3 py-1.5 text-sm", TONE_CLASSES[s.tone].badge, closable && "max-sm:relative max-sm:pr-12")}>
            <s.icon aria-hidden className="size-4 shrink-0" />
            <span className={MESSAGE}>{text}</span>
            {h.primaryAction.verb === CLAUDE_RECHECK_VERB && !readOnly
              ? <Button size="sm" variant="outline" disabled={recheck} onClick={onRecheck} className="max-sm:min-h-11">{recheck ? t.checking : action}</Button>
              : h.primaryAction.verb === CLAUDE_NEWEST_UNDO_VERB && !readOnly
              ? <Button size="sm" variant="outline" disabled={recheck} onClick={onUndoNewest} className="max-sm:min-h-11">{action}</Button>
              : <PrimaryAction item={h} readOnly={readOnly} busy={busy} handlers={handlers} update={update} onUpdate={onUpdate} />}
            {closable && (
              <Button size="sm" variant="ghost" aria-label={t.dismiss} title={t.dismiss} onClick={() => onClose(h.code)} className="size-8 p-0 max-sm:absolute max-sm:top-0 max-sm:right-0 max-sm:size-11">
                <X aria-hidden />
              </Button>
            )}
            <ClaudeCheck item={h} readOnly={readOnly} recheck={recheck} onRecheck={onRecheck} />
            {h.code === "brain-failing" && h.facts?.why ? (
              <details className="basis-full text-xs opacity-80">
                <summary className="flex min-h-11 w-fit cursor-pointer items-center focus-ring sm:min-h-0">{t.details}</summary>
                <code className="font-mono [overflow-wrap:anywhere]">{String(h.facts.why)}</code>
              </details>
            ) : null}
          </li>
        );
      })}
    </ul>
  );
}
