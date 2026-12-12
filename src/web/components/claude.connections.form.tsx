import { useEffect, useState } from "react";
import type { ConnEntryInput, ConnEntryView, ConnKind } from "../../claude/connections.types.ts";
import { ConfirmDialog } from "@/components/confirm.dialog.tsx";
import { Input } from "@/components/ui/input.tsx";
import { urlProblem } from "@/lib/claude.connection.ts";

/** What the dialog hands back: `token` only when one was typed (undefined keeps the saved token). */
export type FormResult = ConnEntryInput & { name: string; kind: ConnKind };

const DATE = /^\d{4}-\d{2}-\d{2}$/;
const KIND_TEXT: Record<ConnKind, string> = { token: "Proxy token or API key", login: "Claude login (subscription)" };

/** Add (entry null) or edit / replace the token of one connection. The token field is write-only: never prefilled, never shown. */
export function ConnectionFormDialog({ open, entry, busy, onCancel, onSave }: { open: boolean; entry: ConnEntryView | null; busy: boolean; onCancel: () => void; onSave: (r: FormResult) => void }) {
  const [name, setName] = useState("");
  const [kind, setKind] = useState<ConnKind>("token");
  const [baseUrl, setBaseUrl] = useState("");
  const [token, setToken] = useState("");
  const [expiresOn, setExpiresOn] = useState("");
  useEffect(() => {
    if (!open) return;
    setName(entry?.name ?? ""); setKind(entry?.kind ?? "token"); setBaseUrl(entry?.baseUrl ?? ""); setToken(""); setExpiresOn(entry?.expiresOn ?? "");
  }, [open, entry]);
  const isToken = kind === "token";
  const problem = isToken ? urlProblem(baseUrl) : null;
  const needsToken = isToken && !entry;
  const bad = !name.trim() || (isToken && !baseUrl.trim()) || problem !== null || (needsToken && !token) || (expiresOn !== "" && !DATE.test(expiresOn));
  const field = "h-11 font-mono sm:h-9";
  return (
    <ConfirmDialog
      open={open} title={entry ? `Edit ${entry.name}` : "Add a connection"} confirmLabel={entry ? "Save" : "Add"} busy={busy} confirmDisabled={bad} onCancel={onCancel}
      onConfirm={() => onSave({ ...(entry ? { id: entry.id } : {}), name: name.trim(), kind, ...(isToken ? { baseUrl: baseUrl.trim() } : {}), ...(isToken && token ? { token } : {}), ...(expiresOn ? { expiresOn } : {}) })}
      body={open && (
        <div className="flex flex-col gap-3 text-foreground">
          {!entry && (
            <label className="flex flex-col gap-1 text-sm"><span className="font-medium">Type</span>
              <select value={kind} onChange={(e) => setKind(e.target.value as ConnKind)} className="h-11 rounded-md border border-input bg-background px-2 text-sm sm:h-9">
                {(Object.keys(KIND_TEXT) as ConnKind[]).map((k) => <option key={k} value={k}>{KIND_TEXT[k]}</option>)}
              </select>
            </label>
          )}
          <label className="flex flex-col gap-1 text-sm"><span className="font-medium">Name</span>
            <Input value={name} maxLength={60} autoComplete="off" onChange={(e) => setName(e.target.value)} className="h-11 sm:h-9" />
          </label>
          {isToken && (
            <>
              <label className="flex flex-col gap-1 text-sm"><span className="font-medium">Base URL</span>
                <Input type="url" inputMode="url" autoComplete="off" spellCheck={false} placeholder="https://proxy.example.com" value={baseUrl} aria-invalid={problem ? true : undefined} onChange={(e) => setBaseUrl(e.target.value)} className={field} />
                {problem && <span role="alert" className="text-xs text-tone-danger-fg">{problem}</span>}
              </label>
              <label className="flex flex-col gap-1 text-sm"><span className="font-medium">{entry ? "New token (leave empty to keep the saved one)" : "Token"}</span>
                <Input type="password" autoComplete="new-password" spellCheck={false} value={token} onChange={(e) => setToken(e.target.value)} className={field} />
              </label>
            </>
          )}
          <label className="flex flex-col gap-1 text-sm"><span className="font-medium">Expires on (optional)</span>
            <Input type="date" value={expiresOn} onChange={(e) => setExpiresOn(e.target.value)} className="h-11 sm:h-9" />
          </label>
        </div>
      )}
    />
  );
}
