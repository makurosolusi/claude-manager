import { useEffect, useMemo, useState } from "react";
import { Lightbulb, X } from "lucide-react";
import { IconButton } from "@/components/workspace.panel.ui.tsx";
import type { ManagersSocket } from "@/lib/managers.socket.ts";
import { words } from "../../lang/lang.ts";
import { useLang } from "@/lib/lang.use.ts";
import { useKeyEffect } from "@/lib/key.effect.use.ts";
import type { PreviewInfo, Detect } from "@/lib/workspace.preview.ts";
import type { ShellHint, ShellInfo } from "@/lib/workspace.shells.ts";
import { dismissedSuggestions, suggest, type HintEntry, type SuggestAct, type Suggestion } from "@/lib/workspace.suggest.ts";

/** Hints kept per project; older ones drop first. */
const HINTS_MAX = 20;
/** Suggestions shown at once; the rest wait their turn. */
const SHOWN_MAX = 2;
const FOCUS = "focus-ring";

/** The live suggestions for one project (hints come from the shells' `sh.hint` frames), minus the ones the owner dismissed this session. */
export function useSuggestions(socket: ManagersSocket, root: string, enabled: boolean, inputs: { detect: Detect | null; previews: readonly PreviewInfo[]; shells: readonly ShellInfo[] }) {
  const [hints, setHints] = useState<HintEntry[]>([]);
  const [dismissed, setDismissed] = useState(() => dismissedSuggestions(root).all());
  useKeyEffect(() => { setHints([]); setDismissed(dismissedSuggestions(root).all()); }, [root]);
  useEffect(() => {
    if (!enabled) return;
    return socket.on("sh.hint", (f: { id: string; hint: ShellHint }) => setHints((h) => [...h, { shell: f.id, hint: f.hint }].slice(-HINTS_MAX)));
  }, [socket, enabled]);
  const lang = useLang();
  const items = useMemo(() => suggest({ ...inputs, hints }).filter((s) => !dismissed.has(s.key)).slice(0, SHOWN_MAX), [inputs.detect, inputs.previews, inputs.shells, hints, dismissed, lang]);
  return { items, dismiss: (key: string) => { dismissedSuggestions(root).add(key); setDismissed((d) => new Set(d).add(key)); } };
}

const SAY = words({ region: "Suggestions", dismiss: "Dismiss suggestion" }, { region: "Saran", dismiss: "Tutup saran" });

/** A strip of at most two suggestions, each with its buttons and a ✕ that keeps it away for this session. */
export function SuggestStrip({ items, onAct, onDismiss }: { items: Suggestion[]; onAct: (act: SuggestAct, s: Suggestion) => void; onDismiss: (key: string) => void }) {
  if (items.length === 0) return null;
  const t = SAY();
  return (
    <div role="region" aria-label={t.region}className="flex flex-none flex-col border-t bg-muted/40">
      {items.map((s) => (
        <div key={s.key} data-suggestion={s.key} className="flex flex-wrap items-center gap-x-2 gap-y-1 px-3 py-1.5 text-[13px]">
          <Lightbulb aria-hidden className="size-3.5 flex-none text-tone-info-fg" />
          <span className="min-w-0 flex-1 [overflow-wrap:anywhere]">{s.text}</span>
          {s.actions.map((a) => (
            <button key={a.label} type="button" onClick={() => onAct(a.act, s)} className={`rounded-md border px-2 py-0.5 text-xs font-medium hover:bg-accent max-sm:min-h-11 ${FOCUS}`}>{a.label}</button>
          ))}
          <IconButton label={t.dismiss}onClick={() => onDismiss(s.key)} className="size-6"><X aria-hidden className="size-3" /></IconButton>
        </div>
      ))}
    </div>
  );
}
