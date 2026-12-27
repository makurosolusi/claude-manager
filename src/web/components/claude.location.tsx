import { useEffect, useId, useState } from "react";
import type { ClaudeBinView } from "../../server/claude.bin.api.ts";
import { Button } from "@/components/ui/button.tsx";
import { Input } from "@/components/ui/input.tsx";
import { useApi } from "@/lib/api.client.ts";
import { sendJson } from "@/lib/api.write.ts";
import { claudeError } from "@/lib/claude.api.ts";
import { words } from "../../lang/lang.ts";

// "Claude Code location": where the dashboard found Claude Code, and the owner's custom path when it is not found.
// The full card sits on the Claude page; the compact form sits inside the "not installed" and "not running" cards.

const PATH = "/api/claude/binary";

type Source = NonNullable<ClaudeBinView["source"]>;
const SAY = words(
  {
    notFound: "Claude Code not found. Install it, or set its location.", badCustom: (path: string) => `The custom path ${path} has no program. Fix it, or reset to find Claude Code automatically.`,
    detected: "Detected", detectedAt: (path: string) => `Detected at ${path}`, version: "version", from: "from",
    source: { config: "your custom path", env: "CLAUDE_MANAGER_CLAUDE_BIN", newest: "the newest version here", path: "PATH", known: "its install folder" } as Record<Source, string>,
    label: "Claude Code location", checking: "Checking…", use: "Use this path", printsBefore: "In Terminal,", printsAfter: "prints it.",
    custom: "Use a custom path…", reset: "Reset to automatic", find: "Find again", unread: "Could not read Claude Code's location:",
    readOnly: "This dashboard is read-only. Set it with: claude-manager config set claudePath <path>", elsewhere: "Set it on the computer that runs claude-manager.",
  },
  {
    notFound: "Claude Code tidak ditemukan. Pasang, atau isi lokasinya.", badCustom: (path) => `Lokasi ${path} tidak berisi program. Perbaiki, atau atur ulang agar Claude Code dicari otomatis.`,
    detected: "Ditemukan", detectedAt: (path) => `Ditemukan di ${path}`, version: "versi", from: "dari",
    source: { config: "lokasi pilihan Anda", env: "CLAUDE_MANAGER_CLAUDE_BIN", newest: "versi terbaru di sini", path: "PATH", known: "folder pemasangannya" },
    label: "Lokasi Claude Code", checking: "Memeriksa…", use: "Pakai lokasi ini", printsBefore: "Di Terminal,", printsAfter: "menampilkannya.",
    custom: "Pakai lokasi lain…", reset: "Atur ulang ke otomatis", find: "Cari lagi", unread: "Lokasi Claude Code tidak bisa dibaca:",
    readOnly: "Dashboard ini hanya-baca. Atur dengan: claude-manager config set claudePath <path>", elsewhere: "Atur di komputer yang menjalankan claude-manager.",
  },
);
export const NOT_FOUND_TEXT = SAY("en").notFound;

/** One line about where Claude Code is, for the card and the tests. */
export function locationText(v: ClaudeBinView): string {
  const t = SAY();
  if (!v.found) return v.custom ? t.badCustom(v.path ?? "") : t.notFound;
  const where = v.path ? t.detectedAt(v.path) : t.detected;
  return `${where}${v.version ? ` · ${t.version} ${v.version}` : ""} (${t.from} ${v.source ? t.source[v.source] : "PATH"})${v.problem ? `. ${v.problem}` : ""}`;
}

/** The path field with Save; the server runs `<path> --version` before it saves. */
function PathForm({ busy, error, onSave, autoFocus }: { busy: boolean; error: string | null; onSave: (path: string) => void; autoFocus?: boolean }) {
  const [path, setPath] = useState("");
  const id = useId();
  const t = SAY();
  return (
    <form className="flex w-full flex-col gap-1.5 text-left" onSubmit={(e) => { e.preventDefault(); if (path.trim()) onSave(path.trim()); }}>
      <label htmlFor={id} className="text-xs font-medium">{t.label}</label>
      <div className="flex flex-wrap gap-2">
        <Input id={id} value={path} onChange={(e) => setPath(e.target.value)} placeholder="/Users/you/.local/bin/claude" spellCheck={false} autoFocus={autoFocus} className="min-w-0 flex-[1_1_16rem] font-mono text-sm" aria-invalid={error ? true : undefined} />
        <Button type="submit" busy={busy && "look"} disabled={busy || !path.trim()}>{busy ? t.checking : t.use}</Button>
      </div>
      <p className="text-xs text-muted-foreground">{t.printsBefore} <code className="font-mono">command -v claude</code> {t.printsAfter}</p>
      {error && <p role="alert" className="text-xs break-words text-tone-danger-fg">{error}</p>}
    </form>
  );
}

/**
 * Where Claude Code is, with "Use a custom path…" and Reset. `compact`: only when it is not found (the field shows at once)
 * plus Find again; renders nothing once found. `onFound` runs when a save or Find again finds it.
 */
export function ClaudeLocation({ readOnly, compact = false, onFound }: { readOnly: boolean; compact?: boolean; onFound?: () => void }) {
  const [tick, setTick] = useState(0);
  const state = useApi<ClaudeBinView>(PATH, {}, tick);
  const [editing, setEditing] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const v = state.data;
  const found = v?.found ?? false;
  useEffect(() => { if (found && tick > 0) onFound?.(); }, [found, tick]);
  const save = async (path: string | null) => {
    setBusy(true);
    setError(null);
    try {
      await sendJson<ClaudeBinView>("PUT", PATH, { path }, "*");
      setEditing(false);
      setTick((t) => t + 1);
    } catch (err) {
      setError(claudeError(err).text);
    } finally {
      setBusy(false);
    }
  };
  const t = SAY();
  if (!v) return state.error ? <p className="text-xs text-tone-danger-fg">{t.unread} {state.error.message}</p> : null;
  if (compact && v.found) return null;
  const canSet = !readOnly && v.local;
  return (
    <div className="flex w-full flex-col gap-2 text-sm">
      <p className={v.found ? "break-words" : "font-medium break-words"}>{locationText(v)}</p>
      <div className="flex flex-wrap gap-2">
        {!compact && canSet && !editing && v.found && <Button size="sm" variant="outline" onClick={() => setEditing(true)}>{t.custom}</Button>}
        {canSet && v.custom && <Button size="sm" variant="outline" disabled={busy} onClick={() => void save(null)}>{t.reset}</Button>}
        {(compact || !v.found) && <Button size="sm" variant="outline" disabled={state.loading} onClick={() => setTick((n) => n + 1)}>{t.find}</Button>}
      </div>
      {canSet && (editing || compact || !v.found) && <PathForm busy={busy} error={error} onSave={(p) => void save(p)} autoFocus={editing} />}
      {!canSet && !v.found && <p className="text-xs text-muted-foreground">{readOnly ? t.readOnly : t.elsewhere}</p>}
    </div>
  );
}
