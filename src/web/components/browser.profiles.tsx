import { useState, type ReactNode } from "react";
import { SitePermissions } from "@/components/browser.permission.tsx";
import { CardActions, TAP, type CardMenuItem } from "@/components/card.actions.tsx";
import { Empty } from "@/components/claude.ui.tsx";
import { ConfirmDialog } from "@/components/confirm.dialog.tsx";
import { UserRound } from "lucide-react";
import { Panel } from "@/components/panel.tsx";
import { Button } from "@/components/ui/button.tsx";
import { Fold } from "@/components/ui/fold.tsx";
import { Input } from "@/components/ui/input.tsx";
import { leftovers, orderProfiles, profileLine, type ProfileView } from "@/lib/browser.judge.ts";
import { deleteBlock, type BrowserSession } from "@/lib/browser.view.ts";
import { cn } from "@/lib/cn.ts";
import type { ManagerFields } from "@/lib/browser.who.ts";
import { fmtBytes } from "@/lib/machine.ts";
import { privacyHidden } from "@/lib/privacy.ts";
import { words } from "../../lang/lang.ts";

const SAY = words(
  {
    title: "Profiles", empty: "No profiles yet. Type an address above and open it: that makes your first one.",
    open: "Open", logIn: "Log in", sites: "Site permissions", note: "Edit note", history: "Show its history", trash: "Move to Trash",
    more: (name: string) => `More for ${name}`, noteOf: (name: string) => `Note of ${name}`, save: "Save", cancel: "Cancel", done: "Done",
    search: "Search profiles", noMatch: "No profile matches.", clear: "Clear search",
    leftovers: (n: number) => (n === 1 ? "1 looks like a leftover" : `${n} look like leftovers`),
  },
  {
    title: "Profil", empty: "Belum ada profil. Ketik alamat di atas lalu buka: itu membuat profil pertama Anda.",
    open: "Buka", logIn: "Login", sites: "Izin situs", note: "Ubah catatan", history: "Lihat riwayatnya", trash: "Pindahkan ke Sampah",
    more: (name) => `Lainnya untuk ${name}`, noteOf: (name) => `Catatan ${name}`, save: "Simpan", cancel: "Batal", done: "Selesai",
    search: "Cari profil", noMatch: "Tidak ada profil yang cocok.", clear: "Kosongkan pencarian",
    leftovers: (n) => `${n} tampaknya sisa`,
  },
);

/** Search shows from this many profiles up. */
export const SEARCH_FROM = 9;
export const NOTE_MAX = 200;

/** Profiles whose name or note holds the text. */
export function searchProfiles(profiles: readonly ProfileView[], text: string): ProfileView[] {
  const q = text.trim().toLowerCase();
  return profiles.filter((p) => !q || p.name.toLowerCase().includes(q) || p.note.toLowerCase().includes(q));
}

export interface BrowserProfilesProps {
  profiles: ProfileView[];
  sessions: readonly BrowserSession[];
  managers: readonly ManagerFields[];
  now: number;
  busy: boolean;
  readOnly: boolean;
  /** Privacy mode (undefined until known): the note shown is masked, so it is not edited. */
  privacy?: boolean;
  onOpen: (name: string) => void;
  onLogin: (name: string) => void;
  onTrash: (name: string) => void;
  onNote: (name: string, note: string) => void;
}

interface RowProps extends Omit<BrowserProfilesProps, "profiles"> { profile: ProfileView; onSites: (name: string) => void }

function Row({ profile: p, sessions, managers, now, busy, readOnly, privacy, onOpen, onLogin, onTrash, onNote, onSites }: RowProps) {
  const [draft, setDraft] = useState<string | null>(null);
  const t = SAY();
  const block = deleteBlock(p, sessions, managers);
  const more: CardMenuItem[] = [];
  if (!readOnly) {
    more.push({ label: t.logIn, disabled: busy, onClick: () => onLogin(p.name) });
    more.push({ label: t.sites, onClick: () => onSites(p.name) });
    more.push({ label: t.note, heading: privacy ? privacyHidden() : undefined, disabled: privacy !== false, onClick: () => setDraft(p.note) });
  }
  more.push({ label: t.history, href: `#/browser?tab=history&profile=${encodeURIComponent(p.name)}` });
  if (!readOnly && !p.own) more.push({ label: t.trash, heading: block ?? undefined, disabled: busy || block !== null, onClick: () => onTrash(p.name) });
  return (
    <li className="flex min-w-0 flex-col gap-1 py-2">
      <div className="flex min-w-0 items-center gap-2">
        <div className="flex min-w-0 flex-1 flex-col">
          <span title={p.name} className="truncate text-sm font-medium">{p.name}</span>
          {p.note && <span className="text-xs break-words">{p.note}</span>}
          <span className="text-xs break-words text-muted-foreground">{profileLine(p, managers, sessions, now)}</span>
        </div>
        <div className="shrink-0">
          <CardActions more={more} moreLabel={t.more(p.name)} main={!readOnly && <Button type="button" size="xs" variant="outline" disabled={busy} className={TAP} onClick={() => onOpen(p.name)}>{t.open}</Button>} />
        </div>
      </div>
      {draft !== null && privacy === false && (
        <form className="flex min-w-0 flex-wrap items-center gap-2" onSubmit={(e) => { e.preventDefault(); onNote(p.name, draft.trim()); setDraft(null); }}>
          <Input autoFocus value={draft} maxLength={NOTE_MAX} aria-label={t.noteOf(p.name)} onChange={(e) => setDraft(e.target.value)} onKeyDown={(e) => { if (e.key === "Escape") setDraft(null); }} className="min-w-0 flex-1" />
          <Button type="submit" size="sm" disabled={busy} className="max-sm:min-h-11">{t.save}</Button>
          <Button type="button" size="sm" variant="ghost" className="max-sm:min-h-11" onClick={() => setDraft(null)}>{t.cancel}</Button>
        </form>
      )}
    </li>
  );
}

/** Named profiles as rows: in use first, then last used, leftovers folded at the end, search from 9 up. */
export function BrowserProfiles(props: BrowserProfilesProps) {
  const { profiles, sessions, now } = props;
  const [query, setQuery] = useState("");
  const [sites, setSites] = useState<string | null>(null);
  const t = SAY();
  const searching = profiles.length >= SEARCH_FROM && query.trim() !== "";
  const order = orderProfiles(profiles, sessions, now);
  const found = searching ? searchProfiles([...order.main, ...order.leftovers], query) : order.main;
  const size = leftovers(order.leftovers, now);
  const list = (items: readonly ProfileView[]): ReactNode => (
    // Two columns in a wide box, unless there is only one profile; the last row then has no rule under either of its two.
    <ul className={cn("grid grid-cols-1 gap-y-1", items.length > 1 && "@5xl:grid-cols-2 @5xl:gap-x-8")}>
      {items.map((p) => <Row key={p.name} {...props} profile={p} onSites={setSites} />)}
    </ul>
  );
  return (
    <div className="@container min-w-0">
      <Panel icon={UserRound} title={t.title}count={profiles.length || undefined}>
        {profiles.length >= SEARCH_FROM && <Input type="search" value={query} onChange={(e) => setQuery(e.target.value)} aria-label={t.search} placeholder={t.search} className="max-sm:min-h-11" />}
        {profiles.length === 0 ? <Empty>{t.empty}</Empty>
          : searching && !found.length ? (
            <p className="flex flex-wrap items-center gap-2 text-sm text-muted-foreground">{t.noMatch}<Button type="button" size="xs" variant="outline" className="max-sm:min-h-11" onClick={() => setQuery("")}>{t.clear}</Button></p>
          ) : list(found)}
        {!searching && order.leftovers.length > 0 && (
          <Fold className="[&>summary]:px-0" title={[t.leftovers(order.leftovers.length), size.bytesKnown ? fmtBytes(size.bytes) : null].filter(Boolean).join(" · ")}>{list(order.leftovers)}</Fold>
        )}
      </Panel>
      <ConfirmDialog open={sites !== null} title={`${t.sites}: ${sites ?? ""}`} body={sites !== null ? <SitePermissions profile={sites} /> : null} confirmLabel={t.done} onConfirm={() => setSites(null)} onCancel={() => setSites(null)} />
    </div>
  );
}
