import { useEffect, useState } from "react";
import { words } from "../../lang/lang.ts";
import { ActivityAll } from "@/components/activity.all.tsx";
import { useLastLooked } from "@/components/activity.seen.ts";
import { VerdictLine } from "@/components/verdict.line.tsx";
import type { Verdict } from "@/lib/activity.verdict.ts";
import { AnswersLog } from "@/components/answers.log.tsx";
import { FilterChips } from "@/components/filter.chips.tsx";
import { PageHeader } from "@/components/page.header.tsx";
import { ReminderHistoryList } from "@/components/reminder.history.tsx";
import { PolicyDecisions } from "@/components/policy.decisions.tsx";
import { WhatHappened } from "@/components/protection.notices.tsx";
import { hashHref } from "@/lib/hash.route.ts";
import { NAV_ICON } from "@/lib/icon.map.ts";
import type { PageProps } from "@/lib/page.props.ts";
import { rangeParam, type Range } from "@/lib/range.ts";
import { useDeviceNames, useInbox } from "@/lib/use.managers.ts";

export const LOGS_PATH = "/logs";
const SOURCES = ["all", "work", "notices", "decisions", "answers", "reminders"] as const;
export type LogSource = (typeof SOURCES)[number];
const SAY = words(
  {
    title: "Activity", nav: "Log source",
    label: { all: "All", work: "Work", notices: "What happened", decisions: "Manager decisions", answers: "Your answers", reminders: "Reminders" } satisfies Record<LogSource, string>,
    line: {
      all: "Everything, newest first: work, what happened, decisions, your answers and reminders.",
      work: "Who worked on what, and each step they took.",
      notices: "What your agents did, in plain sentences, newest first.",
      decisions: "What managers decided on their own, and why.",
      answers: "Approvals and requests you answered.",
      reminders: "Every change to reminders.",
    } satisfies Record<LogSource, string>,
  },
  {
    title: "Activity", nav: "Sumber catatan",
    label: { all: "Semua", work: "Kerja", notices: "Yang terjadi", decisions: "Keputusan manager", answers: "Jawaban Anda", reminders: "Pengingat" },
    line: {
      all: "Semuanya, terbaru di atas: kerja, yang terjadi, keputusan, jawaban Anda, dan pengingat.",
      work: "Siapa mengerjakan apa, dan setiap langkahnya.",
      notices: "Yang dilakukan agent Anda, dalam kalimat biasa, terbaru di atas.",
      decisions: "Yang diputuskan manager sendiri, dan alasannya.",
      answers: "Persetujuan dan permintaan yang sudah Anda jawab.",
      reminders: "Setiap perubahan pada pengingat.",
    },
  },
);
/** The source in the URL (an old `?tab=<source>` link counts when `?source=` is absent); unknown or missing = All. */
export const logSource = (params: URLSearchParams): LogSource => {
  const want = params.get("source") ?? params.get("tab");
  return SOURCES.find((id) => id === want) ?? "all";
};

/** Where an old `#/activity?tab=` link goes: the old tab names are the source names (an unknown one is What happened), and the range is kept. */
export function logsHrefFromActivity(params: URLSearchParams): string {
  const tab = SOURCES.find((id) => id !== "all" && id === params.get("tab")) ?? "notices";
  return hashHref(LOGS_PATH, { source: tab, range: params.get("range") ?? undefined });
}

/** Sends an old `#/activity` link to Logs, replacing the history entry so Back does not bounce; app.routes matches it with startsWith, so the route table need not list a redirect-only page. */
export function ActivityRedirect({ params }: { params: URLSearchParams }) {
  const to = logsHrefFromActivity(params);
  useEffect(() => { location.replace(to); }, [to]);
  return null;
}

/** Where a source chip leads: the source lives in the hash, so a reload or a shared link opens it. The range is for notices only. */
export const logHref = (source: LogSource, range: Range): string =>
  hashHref(LOGS_PATH, { source: source === "all" ? undefined : source, range: source === "notices" ? rangeParam(range) : undefined });

/** The page's one row of filters. */
export function LogSources({ source, range }: { source: LogSource; range: Range }) {
  return (
    <FilterChips label={SAY().nav} options={SOURCES.map((value) => ({ value, label: SAY().label[value] }))} value={source} allValue="all"
      onChange={(next) => { location.hash = logHref(next, range); }} />
  );
}

function Answers({ tick }: { tick: number }) {
  const inbox = useInbox();
  const names = useDeviceNames();
  return <div className="rounded-lg border bg-card p-4"><AnswersLog requests={inbox.requests} names={names} tick={tick} /></div>;
}

/** `#/logs`: the one place for records, with a switch for what happened, manager decisions and your answers. The only page that reads the notices count. */
export function LogsPage(props: PageProps) {
  const source = logSource(props.params);
  const since = useLastLooked();
  const [verdict, setVerdict] = useState<Verdict>();
  return (
    <div className="flex flex-col gap-4">
      <PageHeader icon={NAV_ICON.logs} title={SAY().title}
        description={source === "all" && verdict ? <VerdictLine level={verdict.level} title={verdict.title} line="" /> : SAY().line[source]} />
      <LogSources source={source} range={props.range} />
      {source === "all" && <ActivityAll tick={props.dataVersion} since={since} onVerdict={setVerdict} />}
      {source === "work" && <ActivityAll key="work" only="work" tick={props.dataVersion} />}
      {source === "notices" && <WhatHappened {...props} path={LOGS_PATH} extra={{ source: "notices" }} seen />}
      {source === "decisions" && <PolicyDecisions tick={props.dataVersion} />}
      {source === "answers" && <Answers tick={props.dataVersion} />}
      {source === "reminders" && <div className="rounded-lg border bg-card p-4"><ReminderHistoryList tick={props.dataVersion} /></div>}
    </div>
  );
}
