import { flushSync } from "react-dom";
import { useExpandedLayer } from "@/components/dock.expand.tsx";
import type { CardSearch } from "@/components/search.results.tsx";
import { RequestsView } from "@/components/workspace.dock.requests.tsx";
import { Results } from "@/components/workspace.dock.images.tsx";
import type { DockData } from "@/components/workspace.dock.tsx";
import { TerminalPanel } from "@/components/workspace.dock.data.tsx";
import { BrowserPanel } from "@/components/workspace.dock.browser.tsx";
import { ConnectionPanel } from "@/components/workspace.dock.connection.tsx";
import { ComingPanel } from "@/components/workspace.dock.coming.tsx";
import { MachinePanel } from "@/components/workspace.dock.machine.tsx";
import { NotesPanel } from "@/components/workspace.dock.notes.tsx";
import { NowBody } from "@/components/workspace.dock.now.tsx";
import { LearningPanel } from "@/components/workspace.dock.learning.tsx";
import { PeoplePanel } from "@/components/workspace.dock.people.tsx";
import { TelegramPanel } from "@/components/workspace.dock.telegram.tsx";
import { openNotesPanel } from "@/lib/notes.float.ts";
import { TeamView } from "@/components/workspace.team.tsx";
import { BoardBody } from "@/components/work.board.tsx";
import type { FilesPrefsApi } from "@/lib/files.view.ts";
import type { DockCardId } from "@/lib/workspace.layout.ts";

/**
 * What an expanded dock panel shows: the same content as the card, with room (Working now with the whole team, Work the board).
 * What opens a drawer or another page first closes the expanded layer, so a modal never sits on a modal.
 */
export function ExpandedBody({ id, data, files, search }: { id: DockCardId; data: DockData; files: FilesPrefsApi; /** Its button is in the layer's header. */ search?: CardSearch }) {
  const layer = useExpandedLayer();
  const leave = <A extends unknown[]>(fn?: (...a: A) => void) => fn && ((...a: A) => { layer?.close(); fn(...a); });
  const run = { ...data.run, onOpenShell: leave(data.run.onOpenShell), onOpenWorker: leave(data.run.onOpenWorker) };
  const team = data.team && { ...data.team, onOpenWorker: leave(data.team.onOpenWorker), onJump: leave(data.team.onJump) };
  const onAsk = data.onAsk && (() => { flushSync(() => layer?.close()); data.onAsk!(); });
  switch (id) {
    case "now": return <><NowBody run={run} team={team} panel />{team && <TeamView {...team} className="w-full rounded-lg bg-card" />}</>;
    case "requests": return <RequestsView project={data.root} hidePaths={data.hidePaths} readOnly={data.run.readOnly === true} onAsk={onAsk} search={search} />;
    case "browser": return <BrowserPanel />;
    case "work": return <BoardBody board={data.board} loading={false} error={null} shells={data.run.shellInfos} onOpenShell={run.onOpenShell} onAsk={data.run.readOnly ? undefined : onAsk} roomy search={search} />;
    case "people": return <PeoplePanel />;
    case "terminal": return <TerminalPanel root={data.files?.root} onLeave={leave(data.onLeave ?? (() => {}))} />;
    case "coming": return <ComingPanel />;
    case "connection": return <ConnectionPanel chat={data.run.managerId} />;
    case "machine": return <MachinePanel chat={data.run.managerId} />;
    case "learning": return <LearningPanel />;
    case "telegram": return <TelegramPanel />;
    case "notes": return <NotesPanel onOpen={leave(openNotesPanel)} />;
    case "needs": case "since": return null; // no Expand button on these cards
    case "files": return data.files ? <Results files={data.files} prefs={files} /> : null;
  }
}
