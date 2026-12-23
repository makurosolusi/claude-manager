import { words } from "../../lang/lang.ts";
import { Button } from "@/components/ui/button.tsx";
import type { SwitchBlock } from "@/components/manager.session.actions.tsx";
import type { Mode } from "@/lib/managers.term.ts";

interface Props {
  block: SwitchBlock;
  busy: boolean;
  onForce: (mode: Mode) => void;
}

const SAY = words({ anyway: "Switch anyway" }, { anyway: "Tetap ganti" });

/** The host refused the mode switch because the manager is working: its message, and Switch anyway to stop that turn and switch. */
export function SwitchAnyway({ block, busy, onForce }: Props) {
  return (
    <div role="alert" className="flex flex-wrap items-center gap-2 border-b px-4 py-1.5 text-xs text-tone-warning-fg">
      <span className="min-w-0 flex-1 break-words">{block.text}</span>
      <Button size="sm" variant="outline" disabled={busy} onClick={() => onForce(block.mode)} className="max-sm:min-h-11">{SAY().anyway}</Button>
    </div>
  );
}
