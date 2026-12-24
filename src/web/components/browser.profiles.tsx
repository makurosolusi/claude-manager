import { Trash2 } from "lucide-react";
import type { ProfileInfo } from "../../browser/browser.profiles.ts";
import { Panel } from "@/components/panel.tsx";
import { Button } from "@/components/ui/button.tsx";
import { Empty } from "@/components/claude.ui.tsx";
import { deleteBlock, lastLoginText, type BrowserSession } from "@/lib/browser.view.ts";
import type { ManagerFields } from "@/lib/browser.who.ts";
import { words } from "../../lang/lang.ts";

const SAY = words(
  {
    title: "Profiles", empty: "No profiles yet. Start a new browser with a new profile name and log in there once. Agents then reuse that login.",
    logIn: "Log in", deleteOf: (name: string) => `Delete ${name}`, delete: "Delete",
  },
  {
    title: "Profil", empty: "Belum ada profil. Mulai browser baru dengan nama profil baru, lalu masuk di sana sekali. Setelah itu agent memakai login tersebut.",
    logIn: "Masuk", deleteOf: (name) => `Hapus ${name}`, delete: "Hapus",
  },
);

export interface BrowserProfilesProps {
  profiles: ProfileInfo[];
  sessions: readonly BrowserSession[];
  managers: readonly ManagerFields[];
  now: number;
  busy: boolean;
  onLogin: (name: string) => void;
  onDelete: (name: string) => void;
}

/** Named profiles: when each was last logged into by hand, log in (a New browser on that profile, then Done), delete (refused, with the reason, while a session uses it). */
export function BrowserProfiles({ profiles, sessions, managers, now, busy, onLogin, onDelete }: BrowserProfilesProps) {
  const t = SAY();
  return (
    <Panel title={t.title} count={profiles.length}>
      {profiles.length === 0
        ? <Empty>{t.empty}</Empty>
        : (
          <ul className="flex flex-col divide-y">
            {profiles.map((p) => {
              const block = deleteBlock(p, sessions, managers);
              return (
                <li key={p.name} className="flex flex-wrap items-center gap-x-3 gap-y-1 py-2">
                  <div className="flex min-w-0 flex-1 flex-col">
                    <span className="truncate text-sm font-medium">{p.name}</span>
                    <span className="text-xs text-muted-foreground">{lastLoginText(p, now)}</span>
                    {block && <span className="text-xs text-tone-warning-fg">{block}</span>}
                  </div>
                  <Button size="sm" variant="outline" disabled={busy} onClick={() => onLogin(p.name)}>{t.logIn}</Button>
                  <Button size="sm" variant="outline" disabled={busy || block !== null} title={block ?? t.deleteOf(p.name)} aria-label={t.deleteOf(p.name)} onClick={() => onDelete(p.name)}><Trash2 aria-hidden />{t.delete}</Button>
                </li>
              );
            })}
          </ul>
        )}
    </Panel>
  );
}
