import { AgentAvatar } from "@/components/agent.avatar.tsx";
import { ToolboxArchive } from "@/components/tools.archive.tsx";
import { NewMark, ReachChips } from "@/components/tools.chips.tsx";
import { ToolboxSharing } from "@/components/tools.share.tsx";
import { Block, ExactName, WhoUsed } from "@/components/tools.detail.tsx";
import { Button } from "@/components/ui/button.tsx";
import { Fold } from "@/components/ui/fold.tsx";
import { toolKey, type ToolboxDetail, type ToolboxFacts, type ToolboxRun, type ToolboxVersion, type ToolRow } from "../../tools/tools.types.ts";
import { botName } from "@/lib/bot.persona.ts";
import { cn } from "@/lib/cn.ts";
import { TONE_CLASSES } from "@/lib/color.tokens.ts";
import { fmtTime } from "@/lib/format.ts";
import { reachNet } from "@/lib/tools.share.words.ts";
import { purposeOf, useLine, whoName, type UseMap } from "@/lib/tools.view.ts";
import { BOX_SAY, withReason } from "@/lib/tools.toolbox.words.ts";
import { TOOLS_SAY } from "@/lib/tools.words.ts";

export interface ToolboxViewProps {
  row: ToolRow & { toolbox: ToolboxFacts };
  use: UseMap;
  useFailed: boolean;
  /** Undefined while it loads. */
  detail: ToolboxDetail | undefined;
  detailFailed: boolean;
  onRetry: () => void;
  /** He archived the tool or brought it back: read it again, here and in the list. */
  onActed: () => void;
  hideProjects: boolean;
  now: number;
}

const Muted = ({ children }: { children: string }) => <p className="text-sm text-muted-foreground">{children}</p>;

function Facts({ facts, hideProjects }: { facts: ToolboxFacts; hideProjects: boolean }) {
  const say = BOX_SAY();
  const lines: [string, string][] = [
    [say.madeBy, facts.madeBy ? botName(whoName(facts.madeBy)) : say.unknown],
    ...(hideProjects ? [] : [[say.bornIn, facts.bornIn || say.unknown] as [string, string]]),
    [say.newest, facts.version === null ? say.unknown : `${say.version(facts.version)}${facts.state ? ` · ${say.states[facts.state]}` : ""}`],
    [say.live, facts.live === null ? say.noLive : say.version(facts.live)],
  ];
  return (
    <dl className="flex flex-col gap-1">
      {lines.map(([label, value]) => (
        <div key={label} className="grid grid-cols-1 gap-x-2 min-[24rem]:grid-cols-[11rem_minmax(0,1fr)]">
          <dt className="text-xs text-muted-foreground">{label}</dt>
          <dd className="text-sm break-words">{value}</dd>
        </div>
      ))}
    </dl>
  );
}

function MayReach({ row }: { row: ToolboxViewProps["row"] }) {
  const say = BOX_SAY();
  const { may } = row.toolbox;
  if (!may) return <Muted>{say.reachUnknown}</Muted>;
  return (
    <>
      <p className="text-sm break-words">
        {[say.project[may.project], reachNet({ network: !!row.reach?.includes("sends"), hosts: may.hosts }),
          may.secrets.length ? say.secrets(may.secrets.join(", ")) : ""].filter(Boolean).join(" ")}
      </p>
      <ReachChips reach={row.reach} />
    </>
  );
}

/** Long code scrolls inside its own box, which takes the keyboard so it can be scrolled without a pointer. */
const Code = ({ label, text }: { label: string; text: string }) => (
  <pre tabIndex={0} aria-label={label} className="max-h-80 max-w-full overflow-auto rounded-md bg-muted p-2 font-mono text-xs focus-ring-inset">{text}</pre>
);

function Tests({ version }: { version: ToolboxVersion }) {
  const say = BOX_SAY();
  if (!version.cases.length) return <Muted>{say.noTests}</Muted>;
  return (
    <ul className="flex flex-col gap-2">
      {version.cases.map((c, n) => (
        <li key={n} className="flex min-w-0 flex-col gap-0.5 text-sm break-words">
          <span>{say.testCase(c.args.join(" "), c.exit)}</span>
          {c.stdin !== undefined && <span className="text-xs text-muted-foreground">{say.input}: {c.stdin}</span>}
          {c.stdout.length > 0 && <span className="text-xs text-muted-foreground">{say.expects}: {c.stdout.join(", ")}</span>}
        </li>
      ))}
    </ul>
  );
}

/** What the independent review said of this version. `works` is false where a pass gives nothing more to say. */
function Verdict({ review, works, now }: { review: ToolboxVersion["review"]; works: boolean; now: number }) {
  const say = BOX_SAY();
  if (!review) return <span className="text-muted-foreground">{say.review.none}</span>;
  return (
    <>
      <span>
        <span className={cn("font-medium", TONE_CLASSES[review.ok ? "success" : "warning"].text)}>{review.ok ? say.review.passed : say.review.back}</span>
        <span className="text-xs text-muted-foreground"> · {botName(whoName(review.who))} · {fmtTime(review.at, now)}</span>
      </span>
      {review.why && <span>{review.why}</span>}
      {!review.ok ? <span className="text-muted-foreground">{say.backNote}</span> : works && <span className="text-muted-foreground">{say.passedNote}</span>}
    </>
  );
}

function Version({ v, live, now }: { v: ToolboxVersion; live: number | null; now: number }) {
  const say = BOX_SAY();
  return (
    <li className="overflow-clip rounded-lg bg-foreground/[0.04]">
      <div className="flex flex-col gap-0.5 px-4 py-2 text-sm break-words">
        <span className="font-medium">{say.version(v.version)}{v.state && ` · ${say.states[v.state]}`}</span>
        {v.at && <span className="text-xs text-muted-foreground">{fmtTime(v.at, now)} · {botName(whoName(v.madeBy))}</span>}
        {v.why && <span>{v.why}</span>}
        {/* A verdict on content that is no longer what was judged would mislead. */}
        {v.problem
          ? <span className={TONE_CLASSES.danger.text}>{say.problems[v.problem]}</span>
          : <Verdict review={v.review} works={v.state !== "archived" && v.version !== live} now={now} />}
      </div>
      <div className="border-t">
        <Fold title={say.code(v.version)}>
          <div className="flex min-w-0 flex-col gap-3 p-3">
            {v.files.map((f) => (
              <div key={f.path} className="flex min-w-0 flex-col gap-1">
                <h4 className="font-mono text-xs break-all">{f.path}</h4>
                <Code label={f.path} text={f.text} />
                {f.cut && <Muted>{say.cut}</Muted>}
              </div>
            ))}
            {v.more ? <Muted>{say.more}</Muted> : !v.files.length && <Muted>{say.noFiles}</Muted>}
          </div>
        </Fold>
      </div>
    </li>
  );
}

/** The history records the owner as "owner" and the app itself as "host"; anyone else is an agent. */
function doer(who: string): string {
  if (who === "owner") return BOX_SAY().you;
  return who === "host" ? BOX_SAY().theApp : botName(whoName(who));
}

/** A reason the app itself stored, in the page's language; any other reason stays as written. */
function reason({ event, who, why }: ToolboxDetail["history"][number]): string {
  const say = BOX_SAY();
  if (event === "tested" && why === "ran its test cases") return say.ranTests;
  if (who === "owner" && (event === "archived" || event === "restored") && why === "decided on the Tools page") return say.clicked;
  const days = who === "host" && event === "archived" ? /^not used for (\d+) days$/.exec(why)?.[1] : undefined;
  return days ? say.unused(Number(days)) : why;
}

function History({ detail, hideProjects, now }: { detail: ToolboxDetail; hideProjects: boolean; now: number }) {
  const say = BOX_SAY();
  if (!detail.history.length) return <Muted>{say.noHistory}</Muted>;
  return (
    <ol className="flex flex-col gap-1 rounded-lg bg-foreground/[0.04]">
      {detail.history.map((e, n) => (
        <li key={n} className="flex flex-col gap-0.5 px-3 py-2 text-sm break-words">
          <span className="font-medium">{(e.ok === false && say.notPassed[e.event]) || say.events[e.event]} · {say.version(e.version)}</span>
          <span className="text-xs text-muted-foreground">
            {[fmtTime(e.at, now), doer(e.who), hideProjects ? "" : e.project].filter(Boolean).join(" · ")}
          </span>
          {e.why && <span>{reason(e)}</span>}
        </li>
      ))}
    </ol>
  );
}

function outcome(r: ToolboxRun): { text: string; tone: keyof typeof TONE_CLASSES } {
  const say = BOX_SAY();
  if (r.interrupted) return { text: say.interrupted, tone: "warning" };
  if (r.refused) return { text: withReason(r.ran ? say.stopped : say.refused, r.refused), tone: "warning" };
  if (r.timedOut) return { text: say.timedOut, tone: "danger" };
  if (r.ok === undefined) return { text: say.noEnd, tone: "neutral" };
  return r.ok ? { text: say.ok, tone: "success" } : { text: say.notOk, tone: "danger" };
}

function Runs({ detail, hideProjects, now }: { detail: ToolboxDetail; hideProjects: boolean; now: number }) {
  const say = BOX_SAY();
  if (detail.runsFailed) return <Muted>{say.runsFailed}</Muted>;
  if (!detail.runs.length) return <Muted>{say.noRuns}</Muted>;
  return (
    <ul className="flex flex-col gap-1 rounded-lg bg-foreground/[0.04]">
      {detail.runs.map((r, n) => {
        const { text, tone } = outcome(r);
        return (
          <li key={n} className="flex items-center gap-2 px-3 py-2">
            <AgentAvatar role={whoName(r.agent)} size={20} decorative />
            <span className="flex min-w-0 flex-1 flex-col text-sm break-words">
              <span>{botName(whoName(r.agent))} · <span className={cn("font-medium", TONE_CLASSES[tone].text)}>{text}</span></span>
              <span className="text-xs text-muted-foreground">
                {[fmtTime(r.at, now), hideProjects ? "" : r.project, say.version(r.version), r.test ? say.testRun : "",
                  r.exitCode === undefined ? "" : say.exit(r.exitCode), r.ms === undefined ? "" : say.took(r.ms)].filter(Boolean).join(" · ")}
              </span>
              {r.survivors && <span className={cn("font-medium", TONE_CLASSES.warning.text)}>{say.survivors(r.survivors)}</span>}
            </span>
          </li>
        );
      })}
    </ul>
  );
}

/** Everything about one tool the agents made. Sharing it, archiving and bringing back are what the owner changes here. */
export function ToolboxView(p: ToolboxViewProps) {
  const say = BOX_SAY(), tools = TOOLS_SAY();
  const { row, use, detail, now, hideProjects } = p;
  const key = toolKey(row);
  const used = use?.get(key);
  const newest = detail?.versions[0];
  const wait = p.detailFailed && !detail
    ? <p role="alert" className="text-sm">{say.failed} <Button type="button" variant="outline" size="sm" onClick={p.onRetry}>{tools.retry}</Button></p>
    : !detail && <p role="status" className="text-sm text-muted-foreground">{say.loading}</p>;
  return (
    <div className="flex min-h-0 flex-1 flex-col gap-5 overflow-y-auto px-4 py-4 sm:px-6">
      <div className="flex flex-col gap-2">
        <p className="flex flex-wrap items-center gap-2 text-xs text-muted-foreground">
          {row.isNew && <NewMark />}
          <span>{tools.origins.toolbox}</span>
        </p>
        <ExactName name={row.name} />
      </div>
      {row.toolbox.problem && <p role="alert" className={cn("rounded-lg p-3 text-sm font-medium", TONE_CLASSES.danger.badge)}>{say.problems[row.toolbox.problem]}</p>}
      <Block title={tools.purpose}><p className="text-sm break-words">{purposeOf(row)}</p></Block>
      <Block title={say.about}>
        <Facts facts={row.toolbox} hideProjects={hideProjects} />
        {row.toolbox.live === null && !row.toolbox.problem && row.toolbox.state !== "archived" && <Muted>{say.draftNote}</Muted>}
      </Block>
      <Block title={say.mayReach}><MayReach row={row} /></Block>
      <Block title={say.meant}>
        {row.roles.length
          ? <ul className="flex flex-wrap gap-1.5">{row.roles.map((r) => (
              <li key={r.name} className="inline-flex items-center gap-1.5 rounded-full bg-foreground/[0.06] py-0.5 pr-2.5 pl-0.5 text-xs"><AgentAvatar role={r.name} size={20} decorative />{botName(r.name)}</li>
            ))}</ul>
          : <Muted>{say.anyone}</Muted>}
      </Block>
      <Block title={tools.whoUsed}>
        <p className="text-sm text-muted-foreground">{use ? useLine(use, key, now) : p.useFailed ? tools.useFailed : "…"}</p>
        {used && <WhoUsed use={used} hideProjects={hideProjects} />}
      </Block>
      {wait || detail && <>
        <Block title={say.tests}>{newest ? <Tests version={newest} /> : <Muted>{say.noTests}</Muted>}</Block>
        <Block title={say.versions}>
          {detail.versions.length ? <ul className="flex flex-col gap-2">{detail.versions.map((v) => <Version key={v.version} v={v} live={row.toolbox.live} now={now} />)}</ul> : <Muted>{say.noFiles}</Muted>}
        </Block>
        <Block title={say.history}><History detail={detail} hideProjects={hideProjects} now={now} /></Block>
        <Block title={say.runs}><Runs detail={detail} hideProjects={hideProjects} now={now} /></Block>
      </>}
      <ToolboxSharing id={row.name} facts={row.toolbox} onActed={p.onActed} />
      {/* A tool with a problem does not run anyway, and the app refuses to write to a record it cannot trust. */}
      {!row.toolbox.problem && <ToolboxArchive id={row.name} facts={row.toolbox} onActed={p.onActed} />}
    </div>
  );
}
