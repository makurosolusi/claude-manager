import { useState } from "react";
import { Monitor } from "lucide-react";
import { DesktopAsk } from "@/components/desktop.ask.tsx";
import { DesktopSetup, setupRows } from "@/components/desktop.setup.tsx";
import { DesktopPicture, DesktopWho } from "@/components/desktop.stage.tsx";
import { ConfirmDialog } from "@/components/confirm.dialog.tsx";
import { NoticeBar } from "@/components/notice.bar.tsx";
import { PageHeader } from "@/components/page.header.tsx";
import { Button } from "@/components/ui/button.tsx";
import { Card, CardContent } from "@/components/ui/card.tsx";
import { Skeleton } from "@/components/ui/skeleton.tsx";
import { SAY, sentence, useDesktop, type DesktopView, type Run } from "@/lib/desktop.ts";
import { SECOND_TICK_MS, useNow } from "@/lib/now.ts";

/** The header's one button for this state; a state with its button in the card has none here. */
function MainButton({ view, run, onTurnOff }: { view: DesktopView; run: Run; onTurnOff: () => void }) {
  const t = SAY();
  const s = view.status!;
  const busy = (action: "enable" | "disable" | "allow" | "setup") => view.pending.has(action) && "run";
  const turnOff = <Button variant="ghost" busy={busy("disable")} onClick={onTurnOff}>{t.turnOff}</Button>;
  if (s.hint === "reset-failed") return <Button busy={busy("disable")} onClick={() => run("disable")}>{t.tryAgain}</Button>;
  if (s.hint === "no-service") return <Button busy={busy("setup")} onClick={() => run("setup")}>{t.setUp}</Button>;
  if (s.state === "off") return <Button busy={busy("enable")} onClick={() => run("enable")}>{t.turnOn}</Button>;
  if (s.state === "stopped") return <><Button busy={busy("allow")} onClick={() => run("allow")}>{t.allowAgain}</Button>{turnOff}</>;
  if (s.state === "ready" || s.state === "needs-grant") return turnOff;
  return null;
}

export function DesktopScreen({ view, run, now }: { view: DesktopView; run: Run; now: number }) {
  const t = SAY();
  const [askOff, setAskOff] = useState(false);
  const s = view.old ? null : view.status;
  const idle = !s || s.state === "off" || s.state === "unsupported";
  // With a permission missing no agent can work; only a live view still shows something without Accessibility.
  const blind = !!s?.lost && !(s.canWatch && s.lost === "ax" && s.grants.screen);
  return (
    <div className="flex flex-col gap-4">
      <PageHeader title={t.title} icon={Monitor}
        description={s && <span className="break-words">{sentence(s, view.opened)}</span>}
        actions={s && <MainButton view={view} run={run} onTurnOff={() => setAskOff(true)} />} />
      {view.old && <NoticeBar tone="warning">{t.old}</NoticeBar>}
      {!view.old && view.stale && <NoticeBar tone="warning">{t.stale}</NoticeBar>}
      {!view.old && view.note && <NoticeBar tone={view.note === "card" || view.note === "gone" ? "info" : "danger"}>{t.note[view.note]}</NoticeBar>}
      {s?.hint === "no-service" && view.setupError && <NoticeBar tone="danger">{view.setupError}</NoticeBar>}
      {!s && !view.old && !view.stale && <Skeleton label={t.loading} rows={3} className="rounded-lg bg-card" />}
      {s && (
        <Card className="gap-0 py-4">
          <CardContent className="flex flex-col gap-3 px-4">
            {s.notDone && !idle && <p className="break-words text-sm text-muted-foreground">{t.notDone(s.notDone)}</p>}
            {s.state === "off" && !s.hint && <p className="text-sm">{t.offNext}</p>}
            {s.state === "unsupported" && <p className="text-sm">{t.unsupportedNext}</p>}
            {s.state === "off" && s.hint === "reset-failed" && <p className="text-sm text-muted-foreground">{t.offBody}</p>}
            <DesktopWho status={s} view={view} run={run} />
            {s.state === "asking" && s.ask && <DesktopAsk ask={s.ask} canAnswer={s.canAnswer} view={view} run={run} />}
            {setupRows(s).length > 0 && <DesktopSetup status={s} view={view} run={run} />}
            {!idle && !blind && s.state !== "needs-grant" && <DesktopPicture status={s} now={now} />}
          </CardContent>
        </Card>
      )}
      <ConfirmDialog open={askOff} title={t.offTitle} body={t.offBody} confirmLabel={t.turnOff} destructive
        onConfirm={() => { setAskOff(false); run("disable"); }} onCancel={() => setAskOff(false)} />
    </div>
  );
}

/** `#/desktop`: turn it on, give the two permissions, see what an agent does on the Mac, stop it and answer its questions. */
export function DesktopPage() {
  const { view, run } = useDesktop();
  const now = useNow(SECOND_TICK_MS);
  return <DesktopScreen view={view} run={run} now={now} />;
}
