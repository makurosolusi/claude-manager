import { useState } from "react";
import { HostDownNotice } from "@/components/host.down.notice.tsx";
import { Block } from "@/components/tools.detail.tsx";
import { Button } from "@/components/ui/button.tsx";
import type { ShareAct, ToolboxFacts } from "../../tools/tools.types.ts";
import { useWriteMode } from "@/lib/agent.write.ts";
import { refreshNeeds } from "@/lib/needs.store.ts";
import { shareTool, type ShareFailure } from "@/lib/tools.share.act.ts";
import { SHARE_SAY, shareLines } from "@/lib/tools.share.words.ts";
import { currentLang } from "../../lang/lang.ts";

/** May every project use it: the question, or his standing answer with the way to change it. `onActed` reads the tool again. */
export function ToolboxSharing({ id, facts, onActed }: { id: string; facts: ToolboxFacts; onActed: () => void }) {
  const say = SHARE_SAY();
  const writable = useWriteMode() !== false;
  const [busy, setBusy] = useState(false);
  const [failure, setFailure] = useState<ShareFailure>();
  // What he did counts until the tool is read again: then `facts` is another object.
  const [did, setDid] = useState<{ act: ShareAct; on: ToolboxFacts }>();
  const done = did?.on === facts ? did.act : undefined;
  const { share } = facts;
  if (facts.problem || facts.state === "archived" || facts.state === null) return null;

  const every = done?.action === "approve" ? done.version : done?.action === "withdraw" ? null : facts.live;
  const asked = !done && share && !share.answered ? share : undefined;
  const standing = done?.action === "withdraw" ? false : done?.action === "approve" || facts.sharing === "yes";
  const paused = every === null && standing;
  const stayed = !done && !share && facts.sharing === "no";
  const no = done ? done.action !== "approve" : share?.answered || stayed;
  const offer = !done && share?.answered ? share : undefined;
  const later = !done && !share && !paused && !stayed && every === null && (facts.state === "draft" || facts.state === "tested") && !facts.may?.secrets.length;
  if (every === null && !paused && !asked && !no && !later) return null;
  const kept = offer?.version ?? (done?.action === "refuse" ? done.version : undefined);

  const act = async (a: ShareAct) => {
    if (busy) return;
    setBusy(true);
    setFailure(undefined);
    const failed = await shareTool(a);
    if (failed) setFailure(failed);
    else setDid({ act: a, on: facts });
    setBusy(false);
    void refreshNeeds();
    onActed(); // also after a failure: it may have been done all the same
  };
  // The second click of a double click is dropped: the buttons change once the first is done.
  const button = (label: string, a: ShareAct, main = false) => writable && (
    <Button type="button" variant={main ? "default" : "outline"} size="sm" className="h-auto min-h-8 max-w-full py-1 whitespace-normal" aria-disabled={busy}
      onClick={(e) => { if (!(e.detail > 1)) void act(a); }}>{label}</Button>
  );
  // The page shows the purpose and reach of the newest version above, so for that one they are not said again.
  const about = (ask: NonNullable<ToolboxFacts["share"]>) => {
    const above = ask.version === facts.version;
    const [reach, ...checked] = shareLines(ask.may);
    return (
      <div className="flex flex-col gap-1 text-sm [overflow-wrap:anywhere]">
        {!above && <p className="text-xs text-muted-foreground">{say.version(ask.version)}</p>}
        {(above ? checked : [ask.purpose[currentLang()], reach, ...checked]).map((text, n) => <p key={n}>{text}</p>)}
      </div>
    );
  };
  const to = (ask: NonNullable<ToolboxFacts["share"]>, action: "approve" | "refuse"): ShareAct => ({ action, id, version: ask.version, sha256: ask.sha256 });

  return (
    <Block title={say.block}>
      {(every !== null || paused) && <>
        <p className="text-sm">{every === null ? say.paused : say.every(every)}</p>
        <div className="flex flex-wrap gap-2">{button(say.stop, { action: "withdraw", id })}</div>
      </>}
      {asked && <>
        <p className="text-sm font-medium [overflow-wrap:anywhere]">{say.ask(id)}</p>
        {about(asked)}
        <div className="flex flex-wrap gap-2">{button(say.yes, to(asked, "approve"), true)}{button(say.no, to(asked, "refuse"))}</div>
      </>}
      {no && <p className="text-sm">{(every !== null || paused) && kept ? say.staysVersion(kept) : say.stays}</p>}
      {offer && <>
        {about(offer)}
        <div className="flex flex-wrap gap-2">{button(say.anyway, to(offer, "approve"))}</div>
      </>}
      {later && <p className="text-sm text-muted-foreground">{say.later}</p>}
      {busy && <p role="status" className="text-sm text-muted-foreground">{say.busy}</p>}
      {failure?.hostDown && <HostDownNotice said={failure.text} onStarted={() => void act(failure.act)} />}
      {failure && !failure.hostDown && <p role="alert" className="text-sm font-medium [overflow-wrap:anywhere]">{failure.text}</p>}
    </Block>
  );
}
