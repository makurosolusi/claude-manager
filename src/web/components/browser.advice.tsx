import { useState } from "react";
import { Sparkles, Trash2, TriangleAlert } from "lucide-react";
import { AdviceRow } from "@/components/advice.row.tsx";
import { TAP } from "@/components/claude.ui.tsx";
import { Panel } from "@/components/panel.tsx";
import { Button } from "@/components/ui/button.tsx";
import type { BrowserAdvice, ProfileView } from "@/lib/browser.judge.ts";
import { fmtBytes } from "@/lib/machine.ts";
import { words } from "../../lang/lang.ts";

const SAY = words(
  { worth: "Worth doing", which: "Which ones", hide: "Hide list", notNow: "Not now", more: (name: string) => `More for ${name}` },
  { worth: "Layak dikerjakan", which: "Yang mana", hide: "Tutup list", notNow: "Nanti saja", more: (name) => `Lainnya untuk ${name}` },
);

export interface BrowserAdviceProps {
  advice: readonly BrowserAdvice[];
  /** For the sizes in the leftovers list. */
  profiles: readonly ProfileView[];
  readOnly: boolean;
  busy: boolean;
  onTrash: (names: string[]) => void;
  onDismiss: (id: string) => void;
}

/** "Worth doing": leftover profiles with a tick each, and the last failed session. Gone when there is nothing. */
export function BrowserAdviceList({ advice, profiles, readOnly, busy, onTrash, onDismiss }: BrowserAdviceProps) {
  const [listed, setListed] = useState(false);
  const [unticked, setUnticked] = useState<ReadonlySet<string>>(new Set());
  const t = SAY();
  if (!advice.length) return null;
  const toggle = (name: string) => setUnticked((was) => {
    const next = new Set(was);
    if (!next.delete(name)) next.add(name);
    return next;
  });
  return (
    <div className="@container min-w-0">
      <Panel icon={Sparkles} title={t.worth}count={advice.length}>
        <ul className="flex flex-col gap-1">
          {advice.map((a) => {
            const more = [{ label: t.notNow, onClick: () => onDismiss(a.id) }];
            if (a.kind === "failed") return (
              <AdviceRow key={a.id} name={a.name} gain="" why={a.why} tone={a.tone} Icon={TriangleAlert} more={more} moreLabel={t.more(a.name)}
                main={<a href={`#/browser?tab=history&open=${encodeURIComponent(a.session)}`} className="focus-ring inline-flex h-6 items-center rounded-md border px-2 text-xs font-medium hover:bg-accent max-sm:min-h-11 pointer-coarse:min-h-11">{a.action}</a>} />
            );
            const ticked = a.names.filter((n) => !unticked.has(n));
            return (
              <AdviceRow key={a.id} name={a.name} gain="" why={a.why} tone={a.tone} Icon={Trash2} more={more} moreLabel={t.more(a.name)}
                main={(
                  <>
                    {!readOnly && <Button type="button" size="xs" variant="outline" disabled={busy || !ticked.length} className={TAP} onClick={() => onTrash(ticked)}>{a.action}</Button>}
                    <Button type="button" size="xs" variant="ghost" aria-expanded={listed} className={TAP} onClick={() => setListed(!listed)}>{listed ? t.hide : t.which}</Button>
                  </>
                )}>
                {listed && (
                  <ul className="ml-4 flex flex-col border-l pl-3 text-xs">
                    {a.names.map((name) => {
                      const bytes = profiles.find((p) => p.name === name)?.bytes ?? null;
                      return (
                        <li key={name}>
                          <label className="flex min-h-8 items-center gap-2 max-sm:min-h-11 pointer-coarse:min-h-11">
                            {!readOnly && <input type="checkbox" checked={!unticked.has(name)} onChange={() => toggle(name)} />}
                            <span className="min-w-0 flex-1 truncate">{name}</span>
                            {bytes !== null && <span className="shrink-0 tabular-nums text-muted-foreground">{fmtBytes(bytes)}</span>}
                          </label>
                        </li>
                      );
                    })}
                  </ul>
                )}
              </AdviceRow>
            );
          })}
        </ul>
      </Panel>
    </div>
  );
}
