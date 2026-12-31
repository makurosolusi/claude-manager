import { useState } from "react";
import type { State } from "../../desktop/desktop.types.ts";
import { DesktopAsk } from "@/components/desktop.ask.tsx";
import { DesktopChoice } from "@/components/desktop.choice.tsx";
import { DesktopSetup, setupRows } from "@/components/desktop.setup.tsx";
import { DesktopPicture, DesktopWho } from "@/components/desktop.stage.tsx";
import { ConfirmDialog } from "@/components/confirm.dialog.tsx";
import { NoticeBar } from "@/components/notice.bar.tsx";
import { PageHeader } from "@/components/page.header.tsx";
import { Button } from "@/components/ui/button.tsx";
import { Card, CardContent } from "@/components/ui/card.tsx";
import { Skeleton } from "@/components/ui/skeleton.tsx";
import { haltedLine, notDoneLine, SAY, sentence, useDesktop, type DesktopView, type Run } from "@/lib/desktop.ts";
import { NAV_ICON } from "@/lib/icon.map.ts";
import { useLine } from "@/lib/line.ts";
import { SECOND_TICK_MS, useNow } from "@/lib/now.ts";
import { usePrivacy } from "@/lib/privacy.ts";

/** The states in which an agent holds the Mac: without the line he cannot stop it from here. */
const HELD: ReadonlySet<State> = new Set<State>(["working", "paused", "asking", "locked"]);

/** The header's one button for this state; a state with its button in the card has none here. */
function MainButton({ view, run, onTurnOff }: { view: DesktopView; run: Run; onTurnOff: () => void }) {
  const t = SAY();
  const s = view.status!;
  const busy = (action: "enable" | "disable" | "setup") => view.pending.has(action) && "run";
  // [Allow again] is in the card: here it would stand where [Stop] was, and a double click would take the Stop back.
  const turnOff = <Button variant="ghost" busy={busy("disable")} onClick={onTurnOff}>{t.turnOff}</Button>;
  if (s.hint === "reset-failed") return <Button busy={busy("disable")} onClick={() => run("disable")}>{t.tryAgain}</Button>;
  if (s.hint === "no-service") return <Button busy={busy("setup")} onClick={() => run("setup")}>{t.setUp}</Button>;
  if (s.state === "stopped" || s.state === "ready" || s.state === "needs-grant") return turnOff;
  return null;
}

/** A button and what comes of it on one row; on a narrow phone the sentence goes under the button. */
function ButtonRow({ label, text, busy, onClick }: { label: string; text: string; busy: boolean; onClick: () => void }) {
  return (
    <div className="flex flex-wrap items-center gap-x-3 gap-y-2">
      <Button className="shrink-0" busy={busy && "run"} onClick={onClick}>{label}</Button>
      <p className="min-w-0 flex-1 basis-56 text-sm">{text}</p>
    </div>
  );
}

export function DesktopScreen({ view, run, now, lineLost = false, privacy }: { view: DesktopView; run: Run; now: number; lineLost?: boolean; privacy?: boolean }) {
  const t = SAY();
  const [askOff, setAskOff] = useState(false);
  const s = view.old ? null : view.status;
  const idle = !s || s.state === "off" || s.state === "unsupported";
  // With a permission missing no agent can work; only a live view still shows something without Accessibility.
  const blind = !!s?.lost && !(s.canWatch && s.lost === "ax" && s.grants.screen);
  const escOnly = lineLost && !!s && HELD.has(s.state);
  // "Stopped" is the server's word alone; until then the question takes no answer either.
  const stopping = view.pending.has("stop");
  const askView = stopping ? { ...view, pending: new Set(view.pending).add("answer") } : view;
  return (
    <div className="flex flex-col gap-4">
      <PageHeader title={t.title} icon={NAV_ICON.desktop}
        description={s && <span className="break-words">{stopping ? t.stopping : sentence(s, view.opened)}</span>}
        actions={s && <MainButton view={view} run={run} onTurnOff={() => setAskOff(true)} />} />
      {view.old && <NoticeBar tone="warning">{t.old}</NoticeBar>}
      {escOnly && <NoticeBar tone="warning">{t.lineLost}</NoticeBar>}
      {!view.old && view.stale && !escOnly && <NoticeBar tone="warning">{t.stale}</NoticeBar>}
      {!view.old && view.note && <NoticeBar tone={view.note === "card" || view.note === "gone" || view.note === "other-card" ? "info" : "danger"}>{t.note[view.note]}</NoticeBar>}
      {s?.hint === "no-service" && view.setupError && <NoticeBar tone="danger">{view.setupError}</NoticeBar>}
      {!s && !view.old && !view.stale && <Skeleton label={t.loading} rows={3} className="rounded-lg bg-card" />}
      {s && !(s.state === "off" && s.hint) && (
        <Card className="gap-0 py-4">
          <CardContent className="flex flex-col gap-3 px-4">
            {s.notDone && !idle && <p className="break-words text-sm text-muted-foreground">{notDoneLine(s.notDone, now)}</p>}
            {s.state === "stopped" && s.halted && <p className="break-words text-sm text-muted-foreground">{haltedLine(s.halted)}</p>}
            {s.state === "stopped" && <ButtonRow label={t.allowAgain} text={t.allowNext} busy={view.pending.has("allow")} onClick={() => run("allow")} />}
            {s.state === "off" && <ButtonRow label={t.turnOn} text={t.offNext} busy={view.pending.has("enable")} onClick={() => run("enable")} />}
            {s.state === "unsupported" && <p className="text-sm">{t.unsupportedNext}</p>}
            <DesktopWho status={s} view={view} run={run} />
            {s.state === "asking" && s.ask && <DesktopAsk ask={s.ask} canAnswer={s.canAnswer} view={askView} run={run} />}
            {setupRows(s).length > 0 && <DesktopSetup status={s} view={view} run={run} />}
            {!idle && !blind && s.state !== "needs-grant" && <DesktopPicture status={s} now={now} privacy={privacy} />}
          </CardContent>
        </Card>
      )}
      {!idle && <DesktopChoice asks={s.asks ?? "risky"} busy={view.pending.has("choose")} here={!s.canAnswer} choosing={s.choosing === true} onChoose={(ask) => run("choose", { ask })} />}
      <ConfirmDialog open={askOff} title={t.offTitle} body={t.offBody} confirmLabel={t.turnOff} destructive
        onConfirm={() => { setAskOff(false); run("disable"); }} onCancel={() => setAskOff(false)} />
    </div>
  );
}

/** `#/desktop`: turn it on, give the two permissions, see what an agent does on the Mac, stop it and answer its questions. */
export function DesktopPage() {
  const { view, run } = useDesktop();
  const now = useNow(SECOND_TICK_MS);
  const { lost } = useLine();
  const privacy = usePrivacy();
  return <DesktopScreen view={view} run={run} now={now} lineLost={lost} privacy={privacy} />;
}
