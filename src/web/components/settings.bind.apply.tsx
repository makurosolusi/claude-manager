import { useEffect, useState } from "react";
import { ConfirmDialog } from "@/components/confirm.dialog.tsx";
import { TelegramQr } from "@/components/telegram.qr.tsx";
import { Button } from "@/components/ui/button.tsx";
import { getSession, loadSession } from "@/lib/api.write.ts";
import { applyBind, openWhenUp, shareUrl, type RebindAnswer } from "@/lib/bind.client.ts";
import { failureOf } from "@/lib/smart.client.ts";
import type { SessionInfo } from "../../server/agents.types.ts";

/** The two settings that take effect only when the dashboard restarts on them. */
export const BIND_KEYS: readonly string[] = ["dashboardHost", "dashboardPort"];

const addr = (b: { host: string; port: number }) => `${b.host}:${b.port}`;
const ASK = "The dashboard restarts on the saved address and port, and this page moves there by itself. Open terminals in the dashboard close; chats and workers keep running. If the new address is not confirmed within 30 seconds, the old one comes back.";

/** "Apply now" under the address and port: restarts the dashboard on the saved values, then shows the new URLs with a QR code for a phone. */
export function BindApply({ onDone }: { onDone: () => void }) {
  const [asking, setAsking] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [applied, setApplied] = useState<RebindAnswer | null>(null);
  const [reverted, setReverted] = useState<SessionInfo["bindReverted"]>(getSession()?.bindReverted ?? null);
  const [gaveUp, setGaveUp] = useState(false);

  useEffect(() => {
    let alive = true;
    loadSession().then((s) => { if (alive) setReverted(s.bindReverted ?? null); }, () => undefined); // no session: the note is only a hint
    return () => { alive = false; };
  }, []);

  const apply = async () => {
    setAsking(false);
    setBusy(true);
    setError(null);
    try {
      const answer = await applyBind();
      setApplied(answer);
      setBusy(false);
      if (!(await openWhenUp(answer.urls, answer.confirmWithinMs))) setGaveUp(true);
      onDone();
    } catch (err) {
      setBusy(false);
      setError(failureOf(err).text);
    }
  };

  const link = applied ? shareUrl(applied.urls) : undefined;
  return (
    <div className="flex flex-col items-start gap-2 sm:items-end">
      <ConfirmDialog open={asking} title="Restart the dashboard on the new address?" body={ASK} confirmLabel="Apply now" busy={busy} onCancel={() => setAsking(false)} onConfirm={() => void apply()} />
      {!applied && <Button type="button" size="sm" variant="outline" disabled={busy} onClick={() => setAsking(true)}>Apply now</Button>}
      {error && <span role="alert" className="text-xs text-tone-danger-fg">{error}</span>}
      {reverted && !applied && (
        <span role="status" className="text-xs text-tone-warning-fg">
          {addr(reverted.attempted)} did not work ({reverted.reason || "no confirmation"}), so {addr(reverted.previous)} is back.
        </span>
      )}
      {applied && link && (
        <div role="status" className="flex flex-col gap-2">
          <span className="text-xs text-muted-foreground">
            {gaveUp ? "Nothing answered at the new address; the old one comes back by itself." : "Restarting. This page opens the new address as soon as it answers."}
          </span>
          <TelegramQr link={link} label={`QR code for ${link}`} open="Open new address" />
        </div>
      )}
    </div>
  );
}
