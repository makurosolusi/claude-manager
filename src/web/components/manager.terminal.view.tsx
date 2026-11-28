import { useRef } from "react";
import { Eye, Keyboard, RotateCcw } from "lucide-react";
import "@xterm/xterm/css/xterm.css";
import { useTerminal } from "@/components/manager.session.terminal.ts";
import { Button } from "@/components/ui/button.tsx";
import { whoAnswered } from "@/lib/approval.summary.ts";
import { hasKeyboard, heldByOtherTab, holderBy, type TermState } from "@/lib/managers.term.ts";
import { useManagersSocket } from "@/lib/use.managers.ts";

const CONFLICT = 409;

/** "You have the keyboard", "Held by this computer (another tab)", "Keyboard: Pixel 9", or "Nobody has the keyboard". */
export function holderText(s: TermState, names: Record<string, string>): string {
  if (hasKeyboard(s)) return "You have the keyboard";
  if (heldByOtherTab(s)) return "Held by this computer (another tab)";
  return s.holder ? `Keyboard: ${whoAnswered(holderBy(s.holder), names)}` : "Nobody has the keyboard";
}

interface BarProps {
  state: TermState;
  readOnly: boolean;
  deviceNames: Record<string, string>;
  onTake: (on: boolean) => void;
  onResume: () => void;
}

/** Keyboard holder and Take/Release (or "View only"), the exit reason with Resume, and inline errors. */
export function TerminalBar({ state: s, readOnly, deviceNames, onTake, onResume }: BarProps) {
  const viewOnly = readOnly || s.viewOnly;
  const mine = hasKeyboard(s);
  // Resume restarts the child: after an exit, or when there is no live terminal to watch (a suspended manager).
  const canResume = !readOnly && (s.exit !== null || s.error?.status === CONFLICT) && !s.live;
  return (
    <div className="flex flex-col border-b">
      <div className="flex flex-wrap items-center gap-2 px-3 py-1.5 text-xs text-muted-foreground sm:px-4">
        <Keyboard aria-hidden className="size-3.5 shrink-0" />
        <span role="status" className="min-w-0 flex-1 truncate">{holderText(s, deviceNames)}</span>
        {viewOnly ? (
          <span className="inline-flex min-h-11 items-center gap-1 sm:min-h-0"><Eye aria-hidden className="size-3.5" /> View only</span>
        ) : (
          <Button size="sm" variant={mine ? "ghost" : "outline"} onClick={() => onTake(!mine)} className="max-sm:min-h-11">
            {mine ? "Release keyboard" : "Take keyboard"}
          </Button>
        )}
      </div>
      {s.exit !== null && (
        <p role="status" className="flex flex-wrap items-center gap-2 border-t px-3 py-1.5 text-sm sm:px-4">
          <span className="min-w-0 flex-1 break-words">Terminal ended: {s.exit}</span>
        </p>
      )}
      {s.error && (
        <p role="alert" className="border-t px-3 py-1.5 text-xs break-words text-tone-danger-fg sm:px-4">{s.error.text}</p>
      )}
      {canResume && (
        <div className="border-t px-3 py-1.5 sm:px-4">
          <Button size="sm" onClick={onResume} className="max-sm:min-h-11 max-sm:w-full"><RotateCcw aria-hidden /> Resume</Button>
        </div>
      )}
    </div>
  );
}

interface Props {
  managerId: string;
  readOnly: boolean;
  deviceNames: Record<string, string>;
}

/** Terminal mode: the manager's TUI in xterm.js. Text is drawn by xterm (never as HTML); only the keyboard holder can type. */
export function ManagerTerminalView({ managerId, readOnly, deviceNames }: Props) {
  const socket = useManagersSocket();
  const host = useRef<HTMLDivElement>(null);
  const { state, take, resume } = useTerminal(socket, managerId, host);
  return (
    <section aria-label="Terminal" className="flex min-h-0 flex-1 flex-col">
      <TerminalBar state={state} readOnly={readOnly} deviceNames={deviceNames} onTake={take} onResume={() => void resume()} />
      <div className="min-h-0 flex-1 bg-background p-2">
        <div ref={host} data-testid="terminal" className="relative h-full w-full overflow-hidden" />
      </div>
    </section>
  );
}
