import { ChatAttachments } from "@/components/chat.attachments.list.tsx";
import { useExpandedLayer } from "@/components/dock.expand.tsx";
import type { DockData } from "@/components/workspace.dock.tsx";
import { RunningBody, SessionBody } from "@/components/workspace.dock.cards.tsx";
import { BrowserPanel } from "@/components/workspace.dock.browser.tsx";
import { ContactsBody } from "@/components/workspace.dock.contacts.tsx";
import { ThreadsBody } from "@/components/workspace.dock.threads.tsx";
import { RemindersPanel } from "@/components/workspace.dock.reminders.tsx";
import { JobsPanel } from "@/components/workspace.dock.jobs.tsx";
import { NotesPanel } from "@/components/workspace.dock.notes.tsx";
import { LearningPanel } from "@/components/workspace.dock.learning.tsx";
import { TelegramPanel } from "@/components/workspace.dock.telegram.tsx";
import { openNotesPanel } from "@/lib/notes.float.ts";
import { TeamView } from "@/components/workspace.team.tsx";
import { BoardBody } from "@/components/work.board.tsx";
import type { FilesPrefsApi } from "@/lib/files.view.ts";
import type { DockCardId } from "@/lib/workspace.layout.ts";

/**
 * What an expanded dock panel shows: the same content as the card, with room (Team the full team view, Work the board).
 * What opens a drawer or another page first closes the expanded layer, so a modal never sits on a modal.
 */
export function ExpandedBody({ id, data, files }: { id: DockCardId; data: DockData; files: FilesPrefsApi }) {
  const layer = useExpandedLayer();
  const leave = <A extends unknown[]>(fn?: (...a: A) => void) => fn && ((...a: A) => { layer?.close(); fn(...a); });
  const run = { ...data.run, onOpenShell: leave(data.run.onOpenShell), onOpenWorker: leave(data.run.onOpenWorker) };
  switch (id) {
    case "team": return data.team ? <TeamView {...data.team} onOpenWorker={leave(data.team.onOpenWorker)} onJump={leave(data.team.onJump)} className="w-full" /> : null;
    case "running": return <RunningBody run={run} panel />;
    case "browser": return <BrowserPanel />;
    case "session": return <SessionBody session={data.session} />;
    case "work": return <BoardBody board={data.board} loading={false} error={null} shells={data.run.shellInfos} onOpenShell={run.onOpenShell} roomy />;
    case "threads": return <ThreadsBody panel />;
    case "contacts": return <ContactsBody panel />;
    case "reminders": return <RemindersPanel />;
    case "jobs": return <JobsPanel />;
    case "learning": return <LearningPanel />;
    case "telegram": return <TelegramPanel />;
    case "notes": return <NotesPanel onOpen={leave(openNotesPanel)} />;
    case "nextup": return null; // no Expand button on this card
    case "files": return data.files ? <ChatAttachments managerId={data.files.managerId} refresh={data.files.refresh} onLocate={data.files.onLocate} prefs={files} /> : null;
  }
}
