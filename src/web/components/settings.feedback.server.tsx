import { useId, useState, type FormEvent } from "react";
import { Check, TriangleAlert } from "lucide-react";
import { LineMark } from "@/components/settings.mark.tsx";
import { NoticeBar } from "@/components/notice.bar.tsx";
import { readOnlyNote, SettingBlock } from "@/components/settings.generic.tsx";
import { words } from "../../lang/lang.ts";
import { Button } from "@/components/ui/button.tsx";
import { Input } from "@/components/ui/input.tsx";
import { cn } from "@/lib/cn.ts";
import { failureText, urlToAllRemotes, type UrlResult } from "@/lib/feedback.client.ts";
import { putSetting, sameValue, type ConfigView, type SettingChange } from "@/lib/settings.client.ts";
import { ENTRIES, type SettingEntry } from "@/lib/settings.registry.ts";
import { failureOf } from "@/lib/smart.client.ts";

// Settings › Feedback › Server: the address every dashboard shows. On the computer that runs claude-manager: "Change server"
// (prefilled with the current address or the default), Reset to default and Use on all remotes, which gives every registered
// remote this computer's address over ssh. Anywhere else it is read-only, with where to change it.

export const FEEDBACK_URL_KEY = "feedbackUrl";
const SAY = words(
  {
    remoteNote: "Change it on the computer running claude-manager, or use Use on all remotes from there.",
    noRemotes: "No remotes are registered on this computer.",
    results: "Use on all remotes results",
    uses: (url: string) => `now uses ${url}`,
    unchanged: (why: string | null) => `not changed: ${why ?? "no answer"}`,
    loadFailed: (why: string) => `Couldn't load the server address. ${why}`,
    loading: "Loading…",
    saved: "Saved. Press Test the server to check it, and Use on all remotes to give the remotes the same address.",
    missing: "Enter the server address, starting with https://.",
    change: "Change server", address: "Server address", hidden: "Hidden", saving: "Saving…", save: "Save",
    backTo: (url: string) => `Back to ${url}`,
    wasReset: "Back to the default server.",
    reset: "Reset to default", builtIn: "This is the built-in default.", useAll: "Use on all remotes",
    gives: (dirty: boolean) => `Gives every registered remote this saved address over ssh.${dirty ? " Save the change first." : ""}`,
  },
  {
    remoteNote: "Ubah di komputer yang menjalankan claude-manager, atau pakai Pakai di semua remote dari sana.",
    noRemotes: "Belum ada remote terdaftar di komputer ini.",
    results: "Hasil Pakai di semua remote",
    uses: (url) => `sekarang memakai ${url}`,
    unchanged: (why) => `tidak diubah: ${why ?? "tidak ada jawaban"}`,
    loadFailed: (why) => `Alamat server tidak bisa dimuat. ${why}`,
    loading: "Memuat…",
    saved: "Tersimpan. Tekan Tes server untuk memeriksanya, dan Pakai di semua remote untuk memberi remote alamat yang sama.",
    missing: "Isi alamat server, diawali https://.",
    change: "Ganti server", address: "Alamat server", hidden: "Disembunyikan", saving: "Menyimpan…", save: "Simpan",
    backTo: (url) => `Kembali ke ${url}`,
    wasReset: "Kembali ke server bawaan.",
    reset: "Setel ulang ke bawaan", builtIn: "Ini alamat bawaan.", useAll: "Pakai di semua remote",
    gives: (dirty) => `Memberi setiap remote terdaftar alamat tersimpan ini lewat ssh.${dirty ? " Simpan perubahan dulu." : ""}`,
  },
);
export const SERVER_REMOTE_NOTE = SAY("en").remoteNote;
/** The address field when it can't be edited: muted, with a plain cursor, so it doesn't look like an input to type in. */
const LOCKED_FIELD = "cursor-default border-dashed bg-muted text-muted-foreground shadow-none focus-visible:ring-0 dark:bg-muted";
const BTN = "max-sm:min-h-11";
type Note = { tone: "success" | "danger" | "warning" | "info"; text: string } | null;
const entry: SettingEntry = ENTRIES.find((e) => e.configKey === FEEDBACK_URL_KEY)!;

/** One line per remote: the address it uses now, or why it was not changed. */
export function UrlResults({ results }: { results: UrlResult[] }) {
  const t = SAY();
  if (!results.length) return <p role="status" className="text-sm text-muted-foreground">{t.noRemotes}</p>;
  return (
    <ul className="flex flex-col gap-1 text-sm" aria-label={t.results}>
      {results.map((r) => (
        <li key={r.node} className="flex flex-wrap gap-x-2">
          <span className="font-medium">{r.node}</span>
          {r.ok ? <span className="break-all text-tone-success-fg"><LineMark icon={Check} small />{t.uses(r.url ?? "")}</span> : <span className="text-tone-danger-fg"><LineMark icon={TriangleAlert} small />{t.unchanged(r.reason ?? null)}</span>}
        </li>
      ))}
    </ul>
  );
}

interface Props {
  config: { view: ConfigView | undefined; error: Error | undefined; reload: () => void };
  /** A writable dashboard (not started with --read-only). */
  write: boolean;
}

/** The feedback server address: editable on this computer, read-only with a note elsewhere. */
export function FeedbackServer({ config, write }: Props) {
  const [note, setNote] = useState<Note>(null);
  const [results, setResults] = useState<UrlResult[] | null>(null);
  const row = config.view?.settings.find((r) => r.key === FEEDBACK_URL_KEY);
  if (!config.view || !row) {
    return config.error
      ? <p role="alert" className="px-4 py-3 text-sm text-tone-danger-fg"><LineMark icon={TriangleAlert} />{SAY().loadFailed(config.error.message)}</p>
      : <p role="status" className="px-4 py-3 text-sm text-muted-foreground">{SAY().loading}</p>;
  }
  const current = String(row.value ?? row.default ?? "");
  const canChange = write && config.view.local && row.hidden !== true;
  // Why the field is locked: another computer's dashboard, or this computer's dashboard started read-only.
  const lockedNote = canChange ? null : config.view.local ? readOnlyNote() : SAY().remoteNote;
  return <ServerForm current={current} fallback={String(row.default ?? "")} hidden={row.hidden === true}
    etag={config.view.etag} canChange={canChange} lockedNote={lockedNote} onSaved={config.reload} note={note} setNote={setNote} results={results} setResults={setResults} />;
}

interface FormProps {
  current: string; fallback: string; hidden: boolean; etag: string; canChange: boolean; lockedNote: string | null; onSaved: () => void;
  note: Note; setNote: (n: Note) => void; results: UrlResult[] | null; setResults: (r: UrlResult[] | null) => void;
}

function ServerForm({ current, fallback, hidden, etag, canChange, lockedNote, onSaved, note, setNote, results, setResults }: FormProps) {
  const field = useId();
  // null = not changed by him, so the field follows the saved value.
  const [typed, setTyped] = useState<string | null>(null);
  /** The etag a save was sent with: once it moves, what was saved is what the field shows. */
  const [sentAt, setSentAt] = useState<string | null>(null);
  if (sentAt !== null && sentAt !== etag) {
    setSentAt(null);
    setTyped(null);
  }
  const draft = typed ?? current;
  const [busy, setBusy] = useState(false);
  const t = SAY();

  async function save(change: SettingChange, done: string) {
    setBusy(true);
    setNote(null);
    try {
      await putSetting(FEEDBACK_URL_KEY, change, etag);
      setSentAt(etag);
      setNote({ tone: "success", text: done });
      onSaved();
    } catch (err) {
      const f = failureOf(err);
      setNote({ tone: "danger", text: f.text });
      if (f.reload) onSaved();
    } finally {
      setBusy(false);
    }
  }
  function submit(e: FormEvent) {
    e.preventDefault();
    const value = draft.trim();
    if (!value) { setNote({ tone: "danger", text: SAY().missing }); return; }
    void save({ value }, SAY().saved);
  }
  async function useOnRemotes() {
    setBusy(true);
    setNote(null);
    setResults(null);
    try {
      setResults((await urlToAllRemotes()).results);
    } catch (err) {
      setNote({ tone: "danger", text: failureText(err) });
    } finally {
      setBusy(false);
    }
  }

  const dirty = draft.trim() !== current;
  const isDefault = sameValue(current, fallback);
  return (
    <SettingBlock entry={entry} stack note={lockedNote && <span className="text-xs text-fg-subtle">{lockedNote}</span>}>
      <form className="flex flex-col gap-2" onSubmit={submit}>
        <label htmlFor={field} className="text-xs font-medium text-muted-foreground">{canChange ? t.change : t.address}</label>
        <div className="flex flex-col gap-2 sm:flex-row">
          <Input id={field} type="url" inputMode="url" autoComplete="off" spellCheck={false} value={hidden ? "" : draft} placeholder={hidden ? t.hidden : fallback}
            readOnly={!canChange} aria-readonly={!canChange || undefined} disabled={busy} onChange={(e) => setTyped(e.target.value === current ? null : e.target.value)}
            className={cn("font-mono text-xs", !canChange && LOCKED_FIELD)} />
          {canChange && (
            <div className="flex shrink-0 flex-wrap gap-2">
              <Button type="submit" size="sm" className={BTN} busy={busy && "write"} disabled={busy || !dirty}>{busy ? t.saving : t.save}</Button>
              <Button type="button" size="sm" variant="outline" className={BTN} disabled={busy || isDefault} title={t.backTo(fallback)}
                onClick={() => void save({ reset: true }, SAY().wasReset)}>{t.reset}</Button>
            </div>
          )}
        </div>
        {isDefault && !hidden && <p className="text-xs text-fg-subtle">{t.builtIn}</p>}
        {note && <NoticeBar tone={note.tone} onClose={() => setNote(null)} autoDismissMs={0}>{note.text}</NoticeBar>}
        {canChange && (
          <div className="flex flex-col gap-2">
            <div><Button type="button" size="sm" variant="outline" className={BTN} disabled={busy || dirty} onClick={() => void useOnRemotes()}>{t.useAll}</Button></div>
            <p className="text-xs text-muted-foreground">{t.gives(dirty)}</p>
            {results && <UrlResults results={results} />}
          </div>
        )}
      </form>
    </SettingBlock>
  );
}
