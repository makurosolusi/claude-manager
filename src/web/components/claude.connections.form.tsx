import { useEffect, useRef, useState } from "react";
import type { ConnApi, ConnEntryInput, ConnEntryView, ConnKind, DetectResult, TierModels } from "../../claude/connections.types.ts";
import { ConfirmDialog } from "@/components/confirm.dialog.tsx";
import { Input } from "@/components/ui/input.tsx";
import { urlProblem } from "@/lib/claude.connection.ts";
import { CONN_SAY } from "@/lib/claude.connection.words.ts";
import { sendJson } from "@/lib/api.write.ts";

/** What the dialog hands back: `token` only when one was typed (undefined keeps the saved token). */
export type FormResult = ConnEntryInput & { name: string; kind: ConnKind };

const DATE = /^\d{4}-\d{2}-\d{2}$/;
const KINDS = ["token", "login"] as const satisfies readonly ConnKind[];
const APIS = ["anthropic", "openai"] as const satisfies readonly ConnApi[];
const TIERS = [["opus", "tierOpus"], ["sonnet", "tierSonnet"], ["haiku", "tierHaiku"]] as const;
const DETECT_PATH = "/api/claude/connections/detect";
const DETECT_DELAY_MS = 600;

/**
 * What detection changes in the form: the API (when it could tell), the base URL it answered on, and the tiers the owner
 * has not set. When it finds the other type, the picks made for the old one are dropped: only its suggestions remain.
 */
export function applyDetect(r: DetectResult, now: { api: ConnApi; models: TierModels }): { api: ConnApi; baseUrl: string | null; models: TierModels } {
  const api = r.api ?? now.api;
  return { api, baseUrl: r.api ? r.baseUrl : null, models: api === now.api ? { ...r.suggested, ...now.models } : { ...r.suggested } };
}

/** The model picks and options after the owner sets the API type: none kept, only what detection found for that type (Anthropic suggests none), so another type's names are never sent by accident. */
export function retype(api: ConnApi, detected: DetectResult | null): { models: TierModels; options: string[] } {
  return detected?.api === api ? { models: { ...detected.suggested }, options: detected.models } : { models: {}, options: [] };
}

/** The `api` and `models` of the save: only the tiers filled in (none: null clears the map, so an Anthropic type connects directly). */
export function wireOf(api: ConnApi, models: TierModels): { api: ConnApi; models: TierModels | null } {
  const picked = Object.fromEntries(Object.entries(models).filter(([, m]) => m)) as TierModels;
  return { api, models: Object.keys(picked).length ? picked : null };
}

/** Add (entry null) or edit / replace the token of one connection. The token field is write-only: never prefilled, never shown. */
export function ConnectionFormDialog({ open, entry, busy, onCancel, onSave }: { open: boolean; entry: ConnEntryView | null; busy: boolean; onCancel: () => void; onSave: (r: FormResult) => void }) {
  const [name, setName] = useState("");
  const [kind, setKind] = useState<ConnKind>("token");
  const [baseUrl, setBaseUrl] = useState("");
  const [token, setToken] = useState("");
  const [expiresOn, setExpiresOn] = useState("");
  const [api, setApi] = useState<ConnApi>(entry?.api ?? "anthropic");
  const [models, setModels] = useState<TierModels>(entry?.models ?? {});
  const [found, setFound] = useState<string[]>([]);
  const [note, setNote] = useState("");
  const chosen = useRef({ api, models }); // saved or hand-picked values: detection fills only the tiers missing here
  const probed = useRef("");
  const detected = useRef<DetectResult | null>(null);
  useEffect(() => {
    if (!open) return;
    setName(entry?.name ?? ""); setKind(entry?.kind ?? "token"); setBaseUrl(entry?.baseUrl ?? ""); setToken(""); setExpiresOn(entry?.expiresOn ?? "");
    setApi(entry?.api ?? "anthropic"); setModels(entry?.models ?? {}); setFound([]); setNote(""); probed.current = ""; detected.current = null;
    chosen.current = { api: entry?.api ?? "anthropic", models: entry?.models ?? {} };
  }, [open, entry]);
  const isToken = kind === "token";
  const problem = isToken ? urlProblem(baseUrl) : null;
  const needsToken = isToken && !entry;
  const canProbe = open && isToken && baseUrl.trim() !== "" && problem === null && (token !== "" || entry !== null);
  useEffect(() => {
    const key = `${baseUrl.trim()}|${token}`;
    if (!canProbe || probed.current === key) return;
    let stale = false;
    const timer = setTimeout(() => {
      probed.current = key;
      setNote(CONN_SAY().checkingApi);
      sendJson<DetectResult>("POST", DETECT_PATH, { baseUrl: baseUrl.trim(), ...(token ? { token } : entry ? { id: entry.id } : {}) }, "none")
        .then((r) => {
          if (stale) return;
          const next = applyDetect(r, chosen.current);
          detected.current = r;
          if (next.api !== chosen.current.api) chosen.current = { api: next.api, models: {} }; // the old type's picks are gone
          setApi(next.api); setModels(next.models); setFound(r.models); setNote(r.message);
          if (next.baseUrl) { setBaseUrl(next.baseUrl); probed.current = `${next.baseUrl}|${token}`; }
        })
        .catch((err: Error) => { if (!stale) setNote(CONN_SAY().checkFailed(err.message)); });
    }, DETECT_DELAY_MS);
    return () => { stale = true; clearTimeout(timer); };
  }, [canProbe, baseUrl, token, entry]);
  const pick = (tier: keyof TierModels, value: string) => {
    const next = { ...models, [tier]: value };
    chosen.current = { ...chosen.current, models: next };
    setModels(next);
  };
  const bad = !name.trim() || (isToken && !baseUrl.trim()) || problem !== null || (needsToken && !token) || (expiresOn !== "" && !DATE.test(expiresOn));
  const field = "h-11 font-mono sm:h-9";
  const selectCls = "h-11 w-full min-w-0 rounded-md border border-input bg-background px-2 font-mono text-sm sm:h-9";
  const say = CONN_SAY();
  const kindText: Record<ConnKind, string> = { token: say.kindToken, login: say.kindLogin };
  const apiText: Record<ConnApi, string> = { anthropic: "Anthropic", openai: say.apiOpenai };
  return (
    <ConfirmDialog
      open={open} title={entry ? say.editTitle(entry.name) : say.addTitle} confirmLabel={entry ? say.save : say.addButton}busy={busy} confirmDisabled={bad} onCancel={onCancel}
      onConfirm={() => onSave({ ...(entry ? { id: entry.id } : {}), name: name.trim(), kind, ...(isToken ? { baseUrl: baseUrl.trim(), ...wireOf(api, models) } : {}), ...(isToken && token ? { token } : {}), ...(expiresOn ? { expiresOn } : {}) })}
      body={open && (
        <div className="flex flex-col gap-3 text-foreground">
          {!entry && (
            <label className="flex flex-col gap-1 text-sm"><span className="font-medium">{say.type}</span>
              <select value={kind} onChange={(e) => setKind(e.target.value as ConnKind)} className="h-11 rounded-md border border-input bg-background px-2 text-sm sm:h-9">
                {KINDS.map((k) => <option key={k} value={k}>{kindText[k]}</option>)}
              </select>
            </label>
          )}
          <label className="flex flex-col gap-1 text-sm"><span className="font-medium">{say.name}</span>
            <Input value={name} maxLength={60} autoComplete="off" onChange={(e) => setName(e.target.value)} className="h-11 sm:h-9" />
          </label>
          {isToken && (
            <>
              <label className="flex flex-col gap-1 text-sm"><span className="font-medium">Base URL</span>
                <Input type="url" inputMode="url" autoComplete="off" spellCheck={false} placeholder="https://proxy.example.com" value={baseUrl} aria-invalid={problem ? true : undefined} onChange={(e) => setBaseUrl(e.target.value)} className={field} />
                {problem && <span role="alert" className="text-xs text-tone-danger-fg">{problem}</span>}
              </label>
              <label className="flex flex-col gap-1 text-sm"><span className="font-medium">{entry ? say.newToken : "Token"}</span>
                <Input type="password" autoComplete="new-password" spellCheck={false} value={token} onChange={(e) => setToken(e.target.value)} className={field} />
              </label>
              <label className="flex flex-col gap-1 text-sm"><span className="font-medium">{say.apiType}</span>
                <select value={api} onChange={(e) => { const v = e.target.value as ConnApi; const t = retype(v, detected.current); chosen.current = { api: v, models: {} }; setApi(v); setModels(t.models); setFound(t.options); }} className="h-11 rounded-md border border-input bg-background px-2 text-sm sm:h-9">
                  {APIS.map((k) => <option key={k} value={k}>{apiText[k]}</option>)}
                </select>
              </label>
              {note && <p role="status" className="text-xs text-muted-foreground">{note}</p>}
              {TIERS.map(([tier, label]) => {
                const value = models[tier] ?? "";
                const ids = value && !found.includes(value) ? [value, ...found] : found;
                return (
                  <label key={tier} className="flex flex-col gap-1 text-sm"><span className="font-medium">{say[label]}</span>
                    {ids.length ? (
                      <select value={value} onChange={(e) => pick(tier, e.target.value)} className={selectCls}>
                        {(!value || api === "anthropic") && <option value="">{api === "anthropic" ? say.sameName : say.pickModel}</option>}
                        {ids.map((id) => <option key={id} value={id}>{id}</option>)}
                      </select>
                    ) : (
                      <Input value={value} autoComplete="off" spellCheck={false} placeholder={api === "anthropic" ? say.sameName : say.modelName} onChange={(e) => pick(tier, e.target.value)} className={field} />
                    )}
                  </label>
                );
              })}
              <p role="note" className={api === "openai" ? "text-xs text-tone-warning-fg" : "text-xs text-muted-foreground"}>{api === "openai" ? say.openaiNote : say.anthropicNote}</p>
            </>
          )}
          <label className="flex flex-col gap-1 text-sm"><span className="font-medium">{say.expiresOn}</span>
            <Input type="date" value={expiresOn} onChange={(e) => setExpiresOn(e.target.value)} className="h-11 sm:h-9" />
          </label>
        </div>
      )}
    />
  );
}
