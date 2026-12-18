import { useEffect, useRef, useState, type ReactNode } from "react";
import { Copy, Square } from "lucide-react";
import { SidePanel } from "@/components/side.panel.tsx";
import { ToneBadge } from "@/components/tone.badge.tsx";
import { Button } from "@/components/ui/button.tsx";
import { useTaskHref } from "@/components/work.board.tsx";
import { fmtTime } from "@/lib/format.ts";
import { stopShell, useShellTail } from "@/lib/shells.client.ts";
import { chipTone, expectedText, jumpToTool } from "@/lib/shells.view.ts";
import { whyFailed } from "@/lib/workspace.files.ts";
import type { ShellInfo } from "../../host/shells.types.ts";

const H = "text-xs font-semibold tracking-wide text-muted-foreground uppercase";
const STATE_WORD = { ok: "Running", late: "Running late", "very-late": "Running very late" } as const;

const Row = ({ label, children }: { label: string; children: ReactNode }) => (
  <div className="flex flex-col gap-0.5"><h3 className={H}>{label}</h3><div className="min-w-0 break-words">{children}</div></div>
);

/** The progress bar of a command that prints `[progress] i/n`: "7 of 40" with the bar. */
export function ShellProgressBar({ info }: { info: ShellInfo }) {
  const p = info.progress;
  if (!p) return null;
  const pct = p.total > 0 ? Math.min(100, Math.round((p.done / p.total) * 100)) : 0;
  return (
    <Row label="Progress">
      <div role="progressbar" aria-valuemin={0} aria-valuemax={p.total} aria-valuenow={p.done} aria-label={`${p.done} of ${p.total}`} className="h-2 overflow-hidden rounded-full bg-muted">
        <div className="h-full bg-primary" style={{ width: `${pct}%` }} />
      </div>
      <p className="mt-1 text-xs text-muted-foreground tabular-nums">{p.done} of {p.total}{p.label ? ` · ${p.label}` : ""}</p>
    </Row>
  );
}

/** Stop with a confirm step; only rendered for the owner. */
export function StopControl({ managerId, taskId }: { managerId: string; taskId: string }) {
  const [step, setStep] = useState<"idle" | "confirm" | "busy" | "sent">("idle");
  const [error, setError] = useState<string | null>(null);
  const stop = async () => {
    setStep("busy");
    try { await stopShell(managerId, taskId); setStep("sent"); setError(null); } catch (e) { setError(whyFailed(e)); setStep("idle"); }
  };
  return (
    <section aria-label="Owner actions" className="flex flex-col gap-2 border-t pt-4">
      {error && <p role="alert" className="text-xs text-tone-danger-fg">{error}</p>}
      {step === "sent" ? <p role="status" className="text-muted-foreground">Stop sent. The chat keeps running.</p>
        : step === "confirm" || step === "busy" ? (
          <div className="flex flex-wrap items-center gap-2">
            <span>Stop this command? The chat keeps running.</span>
            <Button size="sm" variant="destructive" disabled={step === "busy"} onClick={() => void stop()}>Stop it</Button>
            <Button size="sm" variant="outline" disabled={step === "busy"} onClick={() => setStep("idle")}>Keep running</Button>
          </div>
        ) : <Button variant="outline" size="sm" onClick={() => setStep("confirm")} className="self-start max-sm:min-h-11"><Square aria-hidden className="size-3.5" />Stop command</Button>}
    </section>
  );
}

interface Props {
  /** The open shell's task id, or null when closed. */
  taskId: string | null;
  /** The shells the host lists now; the drawer keeps the last one it saw, so a command that ends still shows what it was. */
  shells: readonly ShellInfo[];
  managerId: string;
  /** Read-only dashboard: no Stop. */
  readOnly: boolean;
  onClose: () => void;
}

/** The drawer of one background command: full command, where and why, expected time, progress, a live output tail and Stop (owner). */
export function ShellDrawer({ taskId, shells, managerId, readOnly, onClose }: Props) {
  const taskHref = useTaskHref();
  const live = shells.find((s) => s.taskId === taskId);
  const last = useRef<ShellInfo | null>(null);
  if (live) last.current = live;
  const info = live ?? (last.current?.taskId === taskId ? last.current : null);
  const running = !!live;
  const { tail, error } = useShellTail(managerId, taskId, taskId !== null && running);
  const out = useRef<HTMLPreElement>(null);
  useEffect(() => { out.current?.scrollTo({ top: out.current.scrollHeight }); }, [tail?.text]);
  const [copied, setCopied] = useState(false);
  const copy = () => { void navigator.clipboard?.writeText(info?.cmd ?? "").then(() => { setCopied(true); setTimeout(() => setCopied(false), 1500); }, (e: unknown) => console.warn(`copy failed: ${String(e)}`)); };
  const tone = chipTone(info?.state);
  const expected = info ? expectedText(info) : null;
  return (
    <SidePanel open={taskId !== null} title="Background command" description={info && <ToneBadge tone={running ? (tone ?? "info") : "neutral"}>{running ? STATE_WORD[info.state] : "Ended"}</ToneBadge>} onClose={onClose}>
      <div className="flex min-h-0 flex-1 flex-col gap-4 overflow-y-auto px-4 py-4 text-sm sm:px-6">
        {!info && <p role="status" className="text-muted-foreground">This command is no longer listed.</p>}
        {info && (
          <>
            <Row label="Command">
              <pre className="max-h-48 overflow-auto rounded-md border bg-muted/40 p-2 font-mono text-xs break-all whitespace-pre-wrap">{info.cmd}</pre>
              <Button variant="outline" size="sm" onClick={copy} className="mt-1 max-sm:min-h-11"><Copy aria-hidden className="size-3.5" />{copied ? "Copied" : "Copy command"}</Button>
            </Row>
            <Row label="Folder"><code className="text-xs break-all">{info.cwd}</code></Row>
            <Row label="Started by">{info.startedBy === "manager" ? "The manager" : "A worker"}{info.why ? ` · ${info.why}` : ""}</Row>
            {info.task && <Row label="Task"><a href={taskHref(info.task.ref)} className="inline-flex min-h-8 items-center text-primary underline-offset-2 hover:underline max-sm:min-h-11"><span className="mr-1 font-mono text-xs">{info.task.ref}</span>{info.task.title}</a></Row>}
            {info.toolUseId && <Button variant="outline" size="sm" onClick={() => { onClose(); setTimeout(() => void jumpToTool(info.toolUseId!), 50); }} className="self-start max-sm:min-h-11">Show the call in the chat</Button>}
            <Row label="Started"><time dateTime={new Date(info.startedAt).toISOString()}>{fmtTime(new Date(info.startedAt).toISOString())}</time></Row>
            {expected && <Row label="Expected">{expected}</Row>}
            <ShellProgressBar info={info} />
            <Row label="Output">
              {error && <p role="alert" className="text-xs text-tone-danger-fg">Could not read the output: {error}</p>}
              <pre ref={out} aria-label="Output tail" className="max-h-72 min-h-24 overflow-auto rounded-md border bg-muted/40 p-2 font-mono text-xs break-all whitespace-pre-wrap">{tail ? tail.text || "(no output yet)" : "Loading…"}</pre>
            </Row>
            {!readOnly && running && <StopControl managerId={managerId} taskId={info.taskId} />}
          </>
        )}
      </div>
    </SidePanel>
  );
}
