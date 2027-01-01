import { useEffect, useRef, useState, type ReactNode } from "react";
import { Copy, Square } from "lucide-react";
import { words } from "../../lang/lang.ts";
import { ActMark } from "@/components/act.mark.tsx";
import { SidePanel } from "@/components/side.panel.tsx";
import { ToneBadge } from "@/components/tone.badge.tsx";
import { Button } from "@/components/ui/button.tsx";
import { useTaskHref } from "@/components/work.board.tsx";
import { fmtInt, fmtTime } from "@/lib/format.ts";
import { stopShell, useShellTail } from "@/lib/shells.client.ts";
import { chipTone, expectedText, helperName, jumpToTool } from "@/lib/shells.view.ts";
import { stripTaskId } from "@/lib/task.title.ts";
import { whyFailed } from "@/lib/workspace.files.ts";
import type { ShellInfo } from "../../host/shells.types.ts";

const H = "text-xs font-semibold tracking-wide text-muted-foreground uppercase";

const SAY = words(
  {
    ok: "Running", late: "Running late", veryLate: "Running very late", ended: "Ended",
    progress: "Progress", of: (done: number, total: number) => `${done} of ${total}`, actions: "Owner actions",
    sent: "Stop sent. The chat keeps running.", ask: "Stop this command? The chat keeps running.", stopIt: "Stop it", keep: "Keep running", stop: "Stop command",
    title: "Background command", gone: "This command is no longer listed.", command: "Command", copied: "Copied", copy: "Copy command",
    folder: "Folder", startedBy: "Started by", manager: "The manager", helper: "A helper", task: "Task", call: "Show the call in the chat",
    started: "Started", expected: "Expected", output: "Output", failed: (why: string) => `Could not read the output: ${why}`,
    tail: "Output tail", empty: "(no output yet)", loading: "Loading…",
    noOutput: "Live output isn't available for this helper's command.", endsWith: "It shows as ended when the helper finishes.",
  },
  {
    ok: "Sedang berjalan", late: "Berjalan lebih lama", veryLate: "Berjalan jauh lebih lama", ended: "Berakhir",
    progress: "Kemajuan", of: (done, total) => `${fmtInt(done)} dari ${fmtInt(total)}`, actions: "Tindakan pemilik",
    sent: "Permintaan berhenti terkirim. Chat tetap berjalan.", ask: "Hentikan perintah ini? Chat tetap berjalan.", stopIt: "Hentikan", keep: "Biarkan berjalan", stop: "Hentikan perintah",
    title: "Perintah latar belakang", gone: "Perintah ini tidak ada lagi di list.", command: "Perintah", copied: "Tersalin", copy: "Salin perintah",
    folder: "Folder", startedBy: "Dijalankan oleh", manager: "Manager", helper: "Helper", task: "Tugas", call: "Lihat panggilannya di chat",
    started: "Mulai", expected: "Perkiraan", output: "Keluaran", failed: (why) => `Keluaran tidak bisa dibaca: ${why}`,
    tail: "Akhir keluaran", empty: "(belum ada keluaran)", loading: "Memuat…",
    noOutput: "Keluaran langsung tidak tersedia untuk perintah helper ini.", endsWith: "Ditandai berakhir saat helper-nya selesai.",
  },
);
const STATE_WORD = { ok: "ok", late: "late", "very-late": "veryLate" } as const;

const Row = ({ label, children }: { label: string; children: ReactNode }) => (
  <div className="flex flex-col gap-0.5"><h3 className={H}>{label}</h3><div className="min-w-0 break-words">{children}</div></div>
);

/** The progress bar of a command that prints `[progress] i/n`: "7 of 40" with the bar. */
export function ShellProgressBar({ info }: { info: ShellInfo }) {
  const p = info.progress;
  if (!p) return null;
  const pct = p.total > 0 ? Math.min(100, Math.round((p.done / p.total) * 100)) : 0;
  const t = SAY();
  return (
    <Row label={t.progress}>
      <div role="progressbar" aria-valuemin={0} aria-valuemax={p.total} aria-valuenow={p.done} aria-label={t.of(p.done, p.total)} className="h-2 overflow-hidden rounded-full bg-muted">
        <div className="h-full bg-primary" style={{ width: `${pct}%` }} />
      </div>
      <p className="mt-1 text-xs text-muted-foreground tabular-nums">{t.of(p.done, p.total)}{p.label ? ` · ${p.label}` : ""}</p>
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
  const t = SAY();
  return (
    <section aria-label={t.actions} className="flex flex-col gap-2 border-t pt-4">
      {error && <p role="alert" className="text-xs text-tone-danger-fg">{error}</p>}
      {step === "sent" ? <p role="status" className="text-muted-foreground">{t.sent}</p>
        : step === "confirm" || step === "busy" ? (
          <div className="flex flex-wrap items-center gap-2">
            <span>{t.ask}</span>
            <Button size="sm" variant="destructive" disabled={step === "busy"} onClick={() => void stop()}>{t.stopIt}</Button>
            <Button size="sm" variant="outline" disabled={step === "busy"} onClick={() => setStep("idle")}>{t.keep}</Button>
          </div>
        ) : <Button variant="outline" size="sm" onClick={() => setStep("confirm")} className="self-start max-sm:min-h-11"><Square aria-hidden className="size-3.5" />{t.stop}</Button>}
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
  const byHelper = info?.startedBy === "worker";
  const noOutput = byHelper && !info.outputFile;
  // A helper's row under its call id has no task the CLI would stop.
  const stoppable = !!info && !(byHelper && info.taskId === info.toolUseId);
  const { tail, error } = useShellTail(managerId, taskId, taskId !== null && running && !noOutput);
  const out = useRef<HTMLPreElement>(null);
  useEffect(() => { out.current?.scrollTo({ top: out.current.scrollHeight }); }, [tail?.text]);
  const [copied, setCopied] = useState(false);
  const copy = () => { void navigator.clipboard?.writeText(info?.cmd ?? "").then(() => { setCopied(true); setTimeout(() => setCopied(false), 1500); }, (e: unknown) => console.warn(`copy failed: ${String(e)}`)); };
  const tone = chipTone(info?.state);
  const expected = info ? expectedText(info) : null;
  const t = SAY();
  // Who, their job and why: a part that repeats another (a helper named by its job) is said once.
  const startedBy = info && [...new Set([byHelper ? t.helper : t.manager, helperName(info), info.helperJob, info.why].flatMap((x) => (x ? [stripTaskId(x)] : [])))].join(" · ");
  return (
    <SidePanel open={taskId !== null} title={t.title} description={info && <ToneBadge tone={running ? (tone ?? "info") : "neutral"} lead={running && <ActMark act="run" className="text-current" />}>{running ? t[STATE_WORD[info.state]] : t.ended}</ToneBadge>} onClose={onClose}>
      <div className="flex min-h-0 flex-1 flex-col gap-4 overflow-y-auto px-4 py-4 text-sm sm:px-6">
        {!info && <p role="status" className="text-muted-foreground">{t.gone}</p>}
        {info && (
          <>
            <Row label={t.command}>
              <pre className="max-h-48 overflow-auto rounded-md bg-foreground/[0.04] p-2 font-mono text-xs break-all whitespace-pre-wrap">{info.cmd}</pre>
              <Button variant="outline" size="sm" onClick={copy} className="mt-1 max-sm:min-h-11"><Copy aria-hidden className="size-3.5" />{copied ? t.copied : t.copy}</Button>
            </Row>
            <Row label={t.folder}><code className="text-xs break-all">{info.cwd}</code></Row>
            <Row label={t.startedBy}>{startedBy}</Row>
            {info.task && <Row label={t.task}><a href={taskHref(info.task.ref)} className="inline-flex min-h-8 items-center text-primary underline-offset-2 hover:underline max-sm:min-h-11"><span className="mr-1 font-mono text-xs">{info.task.ref}</span>{info.task.title}</a></Row>}
            {info.toolUseId && !byHelper && <Button variant="outline" size="sm" onClick={() => { onClose(); setTimeout(() => void jumpToTool(info.toolUseId!), 50); }} className="self-start max-sm:min-h-11">{t.call}</Button>}
            <Row label={t.started}><time dateTime={new Date(info.startedAt).toISOString()}>{fmtTime(new Date(info.startedAt).toISOString())}</time></Row>
            {expected && <Row label={t.expected}>{expected}</Row>}
            <ShellProgressBar info={info} />
            <Row label={t.output}>
              {error && <p role="alert" className="text-xs text-tone-danger-fg">{t.failed(error)}</p>}
              {noOutput ? <p className="text-muted-foreground">{t.noOutput}{running && info.endedAt === undefined ? ` ${t.endsWith}` : ""}</p>
                : <pre ref={out} aria-label={t.tail} className="max-h-72 min-h-24 overflow-auto rounded-md bg-foreground/[0.04] p-2 font-mono text-xs break-all whitespace-pre-wrap">{tail ? tail.text || t.empty : <><ActMark act="look" className="mr-1.5 align-middle" />{t.loading}</>}</pre>}
            </Row>
            {!readOnly && running && stoppable && <StopControl managerId={managerId} taskId={info.taskId} />}
          </>
        )}
      </div>
    </SidePanel>
  );
}
