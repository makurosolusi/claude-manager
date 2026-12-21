import { useId, useRef, type KeyboardEvent } from "react";
import { ArrowDown, ArrowUp } from "lucide-react";
import { Switch } from "@/components/claude.ui.tsx";
import { Button } from "@/components/ui/button.tsx";
import { cn } from "@/lib/cn.ts";
import {
  moved, orderLine, orderOf, ROLE_ING, ROLE_WORDS, savedDiffers, seedOrder,
  type SpeechProviderId, type SpeechRole, type SpeechView,
} from "@/lib/speech.client.ts";

// Settings › Voice › Speech providers: Automatic | My order, the order in use, and (My order) the hand-made lists.

export type OnOrder = (role: SpeechRole, ids: SpeechProviderId[]) => void;
const ROLES: readonly SpeechRole[] = ["listen", "speak"];
const AUTO_WORDS = "Automatic: the best working one goes first; if it fails, the next one takes over.";
const MINE_WORDS = "Your order. The next one still takes over when one fails.";
const ROLE_TITLE: Readonly<Record<SpeechRole, string>> = { listen: "Listening", speak: "Speaking" };

/** Why the last provider of a role cannot be switched off; a visible line, since a `title` never shows on a phone. */
export const keepOne = (role: SpeechRole) => `Keep at least one provider that ${ROLE_WORDS[role].toLowerCase()}`;

/** The segmented Automatic | My order control (arrow keys move between the two), the copy and, in Automatic, the order in use. */
export function OrderMode({ view, disabled, onAuto, onOrder }: { view: SpeechView; disabled: boolean; onAuto: (auto: boolean) => void; onOrder: OnOrder }) {
  const labelId = useId();
  const refs = useRef<(HTMLButtonElement | null)[]>([]);
  const pick = (auto: boolean) => {
    if (auto === view.auto) return;
    if (auto) { onAuto(true); return; }
    const seeds = seedOrder(view); // nothing saved yet: My order starts from the order in use
    if (seeds.length) for (const [role, ids] of seeds) onOrder(role, ids);
    else onAuto(false);
  };
  const onKey = (e: KeyboardEvent) => {
    if (!["ArrowLeft", "ArrowRight", "ArrowUp", "ArrowDown"].includes(e.key)) return;
    e.preventDefault();
    const auto = !view.auto;
    pick(auto);
    refs.current[auto ? 0 : 1]?.focus();
  };
  const line = orderLine(view);
  const option = (auto: boolean, label: string, i: number) => (
    <button key={label} ref={(el) => { refs.current[i] = el; }} type="button" role="radio" aria-checked={view.auto === auto} tabIndex={view.auto === auto ? 0 : -1}
      disabled={disabled} onClick={() => pick(auto)} onKeyDown={onKey}
      className={cn("min-h-11 rounded-sm px-3 text-sm font-medium transition-colors focus-ring sm:min-h-8 disabled:opacity-50",
        view.auto === auto ? "bg-background text-foreground shadow-xs" : "text-muted-foreground hover:text-foreground")}>{label}</button>
  );
  return (
    <div className="flex flex-col gap-2 px-4 py-3" data-spot="speech-auto">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <span id={labelId} className="text-sm font-medium text-foreground">Order</span>
        <div role="radiogroup" aria-labelledby={labelId} className="grid grid-cols-2 gap-0.5 rounded-md border bg-muted p-0.5 max-sm:w-full">
          {option(true, "Automatic", 0)}
          {option(false, "My order", 1)}
        </div>
      </div>
      <p className="text-sm text-muted-foreground">{view.auto ? AUTO_WORDS : MINE_WORDS}</p>
      {view.auto && (
        <dl className="grid grid-cols-1 gap-x-4 gap-y-1 text-sm sm:grid-cols-[auto_1fr]">
          {ROLES.map((r) => <div key={r} className="contents"><dt className="text-xs text-muted-foreground sm:text-sm">{ROLE_TITLE[r]}</dt><dd className="min-w-0 break-words max-sm:mb-1">{line[r]}</dd></div>)}
        </dl>
      )}
      {savedDiffers(view) && <p className="text-xs text-muted-foreground">Your earlier order is kept; choose My order to use it.</p>}
    </div>
  );
}

/** My order: per role the providers in use (with ↑ ↓) and then the ones switched off. */
export function OrderEditor({ view, disabled, onOrder }: { view: SpeechView; disabled: boolean; onOrder: OnOrder }) {
  return (
    <div className="grid grid-cols-1 gap-4 px-4 py-3 sm:grid-cols-2">
      {ROLES.map((role) => {
        const on = orderOf(view, role);
        const off = view.providers.filter((p) => p.can.includes(role) && !on.includes(p.id)).map((p) => p.id);
        const name = (id: SpeechProviderId) => view.providers.find((p) => p.id === id)?.name ?? id;
        const only = on.length === 1;
        return (
          <div key={role} className="flex min-w-0 flex-col gap-1">
            <span className="text-xs font-medium text-muted-foreground uppercase">{ROLE_TITLE[role]}</span>
            <ol className="flex flex-col divide-y rounded-md border">
              {[...on, ...off].map((id) => {
                const place = on.indexOf(id);
                const used = place >= 0;
                const move = (dir: -1 | 1, label: string) => (
                  <Button type="button" variant="ghost" size="sm" className="size-11 shrink-0 p-0 sm:size-8" aria-label={`Move ${name(id)} ${label} for ${ROLE_ING[role]}`}
                    disabled={disabled || !used || (dir < 0 ? place === 0 : place === on.length - 1)} onClick={() => onOrder(role, moved(on, id, dir))}>
                    {dir < 0 ? <ArrowUp aria-hidden className="size-4" /> : <ArrowDown aria-hidden className="size-4" />}
                  </Button>
                );
                return (
                  <li key={id} className="flex min-h-11 items-center gap-1 pl-3 pr-1">
                    <span className={cn("w-5 shrink-0 text-xs tabular-nums", used ? "text-muted-foreground" : "text-transparent")} aria-hidden>{used ? place + 1 : "·"}</span>
                    <span className={cn("min-w-0 flex-1 truncate text-sm", used ? "text-foreground" : "text-muted-foreground")}>{name(id)}</span>
                    {used && move(-1, "up")}
                    {used && move(1, "down")}
                    <Switch on={used} label={`Use ${name(id)} for ${ROLE_ING[role]}`} busy={disabled || (used && only)} title={used && only ? keepOne(role) : undefined}
                      onToggle={() => onOrder(role, used ? on.filter((x) => x !== id) : [...on, id])} />
                  </li>
                );
              })}
            </ol>
            {only && <p className="text-xs text-muted-foreground">{keepOne(role)}</p>}
          </div>
        );
      })}
    </div>
  );
}
