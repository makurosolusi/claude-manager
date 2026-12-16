import { useCallback, useEffect, useState } from "react";
import { errorText, useApi } from "../lib/api.ts";
import { copyText, fmtDate } from "../lib/format.ts";
import type { TokenInfo } from "../lib/types.ts";
import { Button } from "../ui/button.tsx";
import { Input } from "../ui/input.tsx";
import { splitList } from "./IntakeView.tsx";
import { useNotify } from "./Toasts.tsx";

/** Reader tokens: list, create (the secret is shown once), revoke. */
export function TokensView() {
  const api = useApi();
  const notify = useNotify();
  const [tokens, setTokens] = useState<TokenInfo[]>([]);
  const [name, setName] = useState("");
  const [projects, setProjects] = useState("*");
  const [fresh, setFresh] = useState<{ name: string; token: string } | null>(null);
  const load = useCallback(() => api.call<{ tokens: TokenInfo[] }>("GET", "/v1/admin/tokens").then((r) => setTokens(r.tokens)).catch((e: unknown) => notify({ text: errorText(e), tone: "error" })), [api, notify]);
  useEffect(() => { void load(); }, [load]);
  const create = async () => {
    try {
      const made = await api.call<{ name: string; token: string }>("POST", "/v1/admin/tokens", { name: name.trim(), projects: splitList(projects) });
      setFresh({ name: made.name, token: made.token });
      setName("");
      await load();
    } catch (e) {
      notify({ text: errorText(e), tone: "error" });
    }
  };
  const revoke = async (t: TokenInfo) => {
    if (!window.confirm(`Revoke ${t.name}? It stops working and its claims are released.`)) return;
    try {
      await api.call("DELETE", `/v1/admin/tokens/${t.id}`);
      await load();
    } catch (e) {
      notify({ text: errorText(e), tone: "error" });
    }
  };
  return (
    <section className="flex flex-col gap-4">
      <p className="text-sm text-muted-foreground">A reader token lets a machine list and claim the items of its projects ("*" is all of them).</p>
      <div className="flex flex-wrap gap-2">
        <Input className="max-w-48" aria-label="Token name" placeholder="Name" value={name} onChange={(e) => setName(e.target.value)} />
        <Input className="max-w-64" aria-label="Token projects" placeholder="Projects, comma separated, or *" value={projects} onChange={(e) => setProjects(e.target.value)} />
        <Button disabled={!name.trim()} onClick={() => void create()}>Create token</Button>
      </div>
      {fresh && (
        <div role="status" className="flex flex-col gap-1 rounded-md border border-tone-success-border bg-tone-success-bg p-3 text-sm text-tone-success-fg">
          <span>Token for {fresh.name}. It is shown once; copy it now.</span>
          <code className="break-all">{fresh.token}</code>
          <div className="flex gap-2">
            <Button size="xs" variant="outline" onClick={() => void copyText(fresh.token).then((ok) => notify(ok ? { text: "Copied" } : { text: "The browser refused to copy", tone: "error" }))}>Copy</Button>
            <Button size="xs" variant="ghost" onClick={() => setFresh(null)}>Hide</Button>
          </div>
        </div>
      )}
      <ul className="text-sm">
        {tokens.map((t) => (
          <li key={t.id} className="flex flex-wrap items-center gap-2 py-1">
            <span className="font-medium">{t.name}</span>
            <span className="text-muted-foreground">{t.projects.join(", ") || "no projects"} · created {fmtDate(t.createdAt)} · last used {t.lastUsedAt ? fmtDate(t.lastUsedAt) : "never"}{t.revokedAt ? ` · revoked ${fmtDate(t.revokedAt)}` : ""}</span>
            {!t.revokedAt && <Button size="xs" variant="outline" onClick={() => void revoke(t)}>Revoke</Button>}
          </li>
        ))}
        {tokens.length === 0 && <li className="text-muted-foreground">No tokens.</li>}
      </ul>
    </section>
  );
}
