import { FeedbackInbox } from "@/components/feedback.inbox.tsx";
import { PageHeader } from "@/components/page.header.tsx";
import { failureText, useFeedback } from "@/lib/feedback.client.ts";
import { NAV_ICON } from "@/lib/icon.map.ts";

const DESCRIPTION = "Bug reports and ideas for your projects. Ask the project's manager first, then take or resolve.";

/** `#/feedback`: the Feedback tab of the Inbox. It shows the reports of this computer's projects, grouped by project folder. */
export function FeedbackPage() {
  const { data, error } = useFeedback(0);
  return (
    <div className="flex min-w-0 flex-col gap-4">
      <PageHeader icon={NAV_ICON.messages} title="Feedback" description={DESCRIPTION} />
      {!data && (error
        ? <p role="alert" className="text-sm text-tone-danger-fg">Couldn't load feedback. {failureText(error)}</p>
        : <p role="status" className="text-sm text-muted-foreground">Loading…</p>)}
      {data && <FeedbackInbox readerSet={data.reader.set} />}
    </div>
  );
}
