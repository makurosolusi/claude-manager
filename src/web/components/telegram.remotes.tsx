import { useState } from "react";
import type { NodeSummary } from "../../nodes/nodes.view.types.ts";
import type { NodeLinkResult, TelegramStatus } from "../../telegram/telegram.verbs.types.ts";
import { NoticeBar } from "@/components/notice.bar.tsx";
import { Button } from "@/components/ui/button.tsx";
import { useApi } from "@/lib/api.client.ts";
import { fmtRelative } from "@/lib/format.ts";
import { NODES_PATH } from "@/lib/nodes.client.ts";
import { linkRemotes, recoveryText, unlinkRemotes } from "@/lib/telegram.client.ts";

// Settings › Telegram › Remotes: which remotes hold the send-only link to this bot (so a remote reaches you while this
// computer is offline), with Link and Unlink. The token goes to each remote over ssh; it is never shown here.

type Results = NodeLinkResult["results"];
export type RemoteRow = { node: string; linked: boolean; current: boolean; linkedAt: string | null };

/** The registered remotes joined with the host's link list; a link to a remote no longer registered is kept so it can be unlinked. */
export function remoteRows(nodes: readonly Pick<NodeSummary, "name">[], links: TelegramStatus["remoteLinks"]): RemoteRow[] {
  const names = [...new Set([...nodes.map((n) => n.name), ...links.map((l) => l.node)])].sort();
  return names.map((node) => {
    const l = links.find((x) => x.node === node);
    return { node, linked: !!l, current: l?.current ?? false, linkedAt: l?.linkedAt ?? null };
  });
}

/** One remote's state as words. */
export function linkText(r: RemoteRow, now: number): string {
  if (!r.linked) return "Not linked";
  if (!r.current) return "Linked to an old bot or account: Link again";
  return `Linked ${fmtRelative(r.linkedAt, now)}`;
}

/** What one remote answered, as the owner reads it. */
export function resultText(r: Results[number], action: "link" | "unlink"): string {
  if (!r.ok) return `${r.node}: not done. ${r.reason ?? ""}`.trim();
  if (action === "unlink") return `${r.node}: unlinked.`;
  return r.reachable === false ? `${r.node}: linked, but it could not reach Telegram just now; it retries when it needs to.` : `${r.node}: linked.`;
}

/** Remotes still holding a link to an old bot or account (an unlink after unpair or a token change that failed). */
export const staleText = (nodes: readonly string[]): string =>
  `${nodes.join(", ")} still ${nodes.length === 1 ? "holds" : "hold"} a link to an old bot or account and may still message it while this computer is offline. Press Unlink, or Link again once you are paired.`;

interface Props { status: TelegramStatus; disabled: boolean; onChange: () => void }

export function TelegramRemotes({ status, disabled, onChange }: Props) {
  const nodes = useApi<{ nodes: NodeSummary[] }>(NODES_PATH).data?.nodes ?? [];
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [done, setDone] = useState<string[]>([]);
  const rows = remoteRows(nodes, status.remoteLinks);
  const stale = status.remoteLinks.filter((l) => !l.current).map((l) => l.node);
  const run = (action: "link" | "unlink", names?: string[]) => {
    setBusy(true);
    setError(null);
    (action === "link" ? linkRemotes(names) : unlinkRemotes(names)).then(
      (r) => { setDone(r.results.map((x) => resultText(x, action))); onChange(); },
      (err: unknown) => setError(recoveryText(err)),
    ).finally(() => setBusy(false));
  };
  return (
    <section aria-label="Remotes" className="flex flex-col gap-3 border-t pt-4">
      <h3 className="text-sm font-medium text-foreground">Remotes</h3>
      <p className="text-xs text-muted-foreground">A linked remote can message you here while this computer is offline. It only sends; your replies still come to this computer. Unpair or a new token unlinks every remote.</p>
      {stale.length > 0 && <p role="alert" className="text-sm text-tone-warning-fg">{staleText(stale)}</p>}
      {error && <NoticeBar tone="danger" onClose={() => setError(null)}>{error}</NoticeBar>}
      {rows.length === 0
        ? <p className="text-sm text-muted-foreground">No remotes yet. Add one in Settings › Remotes.</p>
        : (
          <ul aria-label="Remote links" className="flex flex-col divide-y">
            {rows.map((r) => (
              <li key={r.node} className="flex flex-col gap-1 py-2 sm:flex-row sm:items-center sm:justify-between">
                <div className="flex min-w-0 flex-col">
                  <span className="truncate text-sm font-medium text-foreground">{r.node}</span>
                  <span className={r.linked && !r.current ? "text-xs text-tone-warning-fg" : "text-xs text-muted-foreground"}>{linkText(r, Date.now())}</span>
                </div>
                <div className="flex gap-2">
                  <Button type="button" size="sm" variant="outline" disabled={disabled || busy} onClick={() => run("link", [r.node])}>{r.linked ? "Link again" : "Link"}</Button>
                  {r.linked && <Button type="button" size="sm" variant="ghost" disabled={disabled || busy} onClick={() => run("unlink", [r.node])}>Unlink</Button>}
                </div>
              </li>
            ))}
          </ul>
        )}
      {nodes.length > 1 && <div><Button type="button" size="sm" disabled={disabled || busy} onClick={() => run("link")}>Link all remotes</Button></div>}
      {busy && <p role="status" className="text-xs text-muted-foreground">Contacting the remotes over ssh…</p>}
      {done.length > 0 && <ul role="status" aria-label="Last result" className="flex flex-col gap-0.5 text-xs text-muted-foreground">{done.map((t) => <li key={t}>{t}</li>)}</ul>}
    </section>
  );
}
