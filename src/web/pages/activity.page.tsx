import { useEffect, useRef } from "react";
import { NeedsHistory } from "@/components/needs.history.tsx";
import { PageHeader } from "@/components/page.header.tsx";
import { PolicyDecisions } from "@/components/policy.decisions.tsx";
import { WhatHappened } from "@/components/protection.notices.tsx";
import { cn } from "@/lib/cn.ts";
import { hashHref } from "@/lib/hash.route.ts";
import { NAV_ICON } from "@/lib/icon.map.ts";
import type { PageProps } from "@/lib/page.props.ts";
import { rangeParam, type Range } from "@/lib/range.ts";
import { useDeviceNames, useInbox } from "@/lib/use.managers.ts";

export const ACTIVITY_PATH = "/activity";
const TABS = [["notices", "Notices"], ["decisions", "Decisions"], ["answers", "Answers"]] as const;
export type ActivityTab = (typeof TABS)[number][0];
/** The tab in the URL; unknown or missing = Notices. */
export const activityTab = (params: URLSearchParams): ActivityTab => TABS.find(([id]) => id === params.get("tab"))?.[0] ?? "notices";

/** Links, not buttons: the tab lives in the hash, so a reload or a shared link opens it. */
export function ActivityTabs({ tab, range }: { tab: ActivityTab; range: Range }) {
  return (
    <nav aria-label="Activity" className="flex gap-1 border-b">
      {TABS.map(([id, label]) => (
        <a key={id} href={hashHref(ACTIVITY_PATH, { tab: id === "notices" ? undefined : id, range: rangeParam(range) })} aria-current={tab === id ? "page" : undefined}
          className={cn("inline-flex min-h-11 items-center rounded-t-md px-4 text-sm outline-hidden focus-visible:outline-2 focus-visible:outline-solid focus-visible:outline-ring",
            tab === id ? "border-b-2 border-foreground font-semibold" : "text-muted-foreground hover:text-foreground")}>
          {label}
        </a>
      ))}
    </nav>
  );
}

/** Your answers to approvals and requests; the disclosure starts open, which also loads it. */
function Answers() {
  const inbox = useInbox();
  const names = useDeviceNames();
  const box = useRef<HTMLDivElement>(null);
  useEffect(() => { box.current?.querySelector("details")?.setAttribute("open", ""); }, []);
  return <div ref={box} className="max-sm:[&_summary]:min-h-11"><NeedsHistory requests={inbox.requests} names={names} /></div>;
}

/** `#/activity`: what happened, what managers decided and what you answered. The only page that reads the notices count. */
export function ActivityPage(props: PageProps) {
  const tab = activityTab(props.params);
  return (
    <div className="flex flex-col gap-4">
      <PageHeader icon={NAV_ICON.activity} title="Activity" description="What your agents did, what managers decided and what you answered." />
      <ActivityTabs tab={tab} range={props.range} />
      {tab === "notices" && <WhatHappened {...props} path={ACTIVITY_PATH} seen />}
      {tab === "decisions" && <PolicyDecisions tick={props.dataVersion} />}
      {tab === "answers" && <Answers />}
    </div>
  );
}
