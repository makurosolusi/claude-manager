import { useState } from "react";
import { CopyButton } from "@/components/agent.copy.tsx";
import { ConfirmDialog } from "@/components/confirm.dialog.tsx";
import { NoticeBar } from "@/components/notice.bar.tsx";
import { Button } from "@/components/ui/button.tsx";
import { applyToAllRemotes, failureText, generateFeedbackTokens, tokensExist, type ApplyAnswer, type FeedbackView, type GeneratedTokens } from "@/lib/feedback.client.ts";
import { plural } from "@/lib/format.ts";

// Settings › Feedback › Guide: Generate makes the tokens on this computer and shows the server env lines once, with copy
// buttons and what to restart; Apply sends each remote its own device token over ssh. The lines live only in this
// component's state, so leaving the page (or Hide) loses them for good.

const BTN = "max-sm:min-h-11";
/** What to do with a new device line from Apply (the remote side needs nothing more). */
export const APPLY_RESTART = "Replace the FEEDBACK_DEVICE_TOKENS line in the cm-feedback site env with this one, then press \"Save and restart\".";

/** One env line with its copy button. */
function EnvLine({ line, label }: { line: string; label: string }) {
  return (
    <div className="flex items-start gap-2 rounded-md border bg-muted/40 p-2">
      <code className="min-w-0 flex-1 font-mono text-xs break-all">{line}</code>
      <CopyButton text={line} label={label} withLabel />
    </div>
  );
}

/** Lines shown once: a warning, the lines, and what to do next. */
export function ShownOnce({ lines, restart, onHide }: { lines: { line: string; label: string }[]; restart: string; onHide: () => void }) {
  return (
    <div className="flex flex-col gap-2">
      <p role="alert" className="text-xs font-medium text-tone-warning-fg">Shown once. Copy them now: they are not shown again after you leave this page.</p>
      {lines.map((l) => <EnvLine key={l.label} line={l.line} label={l.label} />)}
      <p className="text-xs text-muted-foreground">{restart}</p>
      <div><Button type="button" size="sm" variant="outline" className={BTN} onClick={onHide}>I copied them, hide</Button></div>
    </div>
  );
}

/** Per-remote results of Apply. */
export function ApplyResults({ answer }: { answer: ApplyAnswer }) {
  if (!answer.results.length) return <p role="status" className="text-sm text-muted-foreground">No remotes are registered on this computer.</p>;
  return (
    <ul className="flex flex-col gap-1 text-sm" aria-label="Apply results">
      {answer.results.map((r) => (
        <li key={r.node} className="flex flex-wrap gap-x-2">
          <span className="font-medium">{r.node}</span>
          {r.ok ? <span className="text-tone-success-fg">token stored</span> : <span className="text-tone-danger-fg">not done: {r.reason ?? "no answer"}</span>}
        </li>
      ))}
    </ul>
  );
}

/** Generate and Apply to all remotes. */
export function FeedbackGuide({ view, disabled, onChanged }: { view: FeedbackView; disabled: boolean; onChanged: () => void }) {
  const [busy, setBusy] = useState<"generate" | "apply" | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [ask, setAsk] = useState(false);
  const [made, setMade] = useState<GeneratedTokens | null>(null);
  const [applied, setApplied] = useState<ApplyAnswer | null>(null);
  const missing = view.remotes.filter((r) => !r.hasToken).length;

  async function generate(replace: boolean) {
    setAsk(false);
    setBusy("generate");
    setError(null);
    try {
      setMade(await generateFeedbackTokens(replace));
      onChanged();
    } catch (err) {
      if (tokensExist(err)) setAsk(true);
      else setError(failureText(err));
    } finally {
      setBusy(null);
    }
  }
  async function apply() {
    setBusy("apply");
    setError(null);
    try {
      setApplied(await applyToAllRemotes());
      onChanged();
    } catch (err) {
      setError(failureText(err));
    } finally {
      setBusy(null);
    }
  }

  return (
    <div className="flex flex-col gap-4 text-sm">
      <ol className="list-decimal space-y-1 pl-5 text-foreground">
        <li>Press Generate. It makes a strong token for this computer, one for each remote, and the admin token, and saves them here.</li>
        <li>Copy both lines into the feedback server's env and restart it.</li>
        <li>Press Apply to all remotes, so each remote gets its own device token.</li>
      </ol>
      {error && <NoticeBar tone="danger" onClose={() => setError(null)}>{error}</NoticeBar>}
      {made
        ? <ShownOnce restart={made.restart} onHide={() => setMade(null)}
            lines={[{ line: made.lines.devices, label: "Copy the device tokens line" }, { line: made.lines.admin, label: "Copy the admin token line" }]} />
        : <div><Button type="button" size="sm" className={BTN} disabled={disabled || busy !== null} onClick={() => generate(false)}>{busy === "generate" ? "Generating…" : "Generate tokens"}</Button></div>}
      {view.remotes.length > 0 && (
        <div className="flex flex-col gap-2 border-t pt-3">
          <p>{missing ? `${plural(missing, "remote")} without a token.` : `All ${plural(view.remotes.length, "remote")} have a token.`}</p>
          <div><Button type="button" size="sm" variant="outline" className={BTN} disabled={disabled || busy !== null} onClick={apply}>{busy === "apply" ? "Applying…" : "Apply to all remotes"}</Button></div>
          {applied && <ApplyResults answer={applied} />}
          {applied?.line && <ShownOnce restart={APPLY_RESTART} onHide={() => setApplied({ ...applied, line: null })} lines={[{ line: applied.line, label: "Copy the new device tokens line" }]} />}
        </div>
      )}
      <ConfirmDialog open={ask} title="Replace the feedback tokens?" confirmLabel="Replace" destructive busy={busy !== null} onConfirm={() => generate(true)} onCancel={() => setAsk(false)}
        body="Tokens already exist. New ones replace them on this computer; until the server env has the new lines and is restarted, reports get 401 and wait in the queue, and each remote needs Apply again." />
    </div>
  );
}
