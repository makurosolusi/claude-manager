import { useState } from "react";
import { Check, CircleSlash, Inbox, Server, TriangleAlert } from "lucide-react";
import { DeviceName } from "@/components/name.mark.tsx";
import { LineMark } from "@/components/settings.mark.tsx";
import type { NodeSummary } from "../../nodes/nodes.view.types.ts";
import type { NodeLinkResult, TelegramStatus } from "../../telegram/telegram.verbs.types.ts";
import { NoticeBar } from "@/components/notice.bar.tsx";
import { Button } from "@/components/ui/button.tsx";
import { useApi } from "@/lib/api.client.ts";
import { NODES_PATH } from "@/lib/nodes.client.ts";
import { stampOf, stampText } from "@/lib/stamp.ts";
import { linkRemotes, recoveryText, unlinkRemotes } from "@/lib/telegram.client.ts";
import { words } from "../../lang/lang.ts";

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

const SAY = words(
  {
    notLinked: "Not linked", old: "Linked to an old bot or account: Link again", linked: (when: string) => `Linked ${when}`,
    notDone: (node: string, why: string) => `${node}: not done. ${why}`, unlinkedOne: (node: string) => `${node}: unlinked.`,
    unreachable: (node: string) => `${node}: linked, but it could not reach Telegram just now; it retries when it needs to.`, linkedOne: (node: string) => `${node}: linked.`,
    stale: (names: string, one: boolean) => `${names} still ${one ? "holds" : "hold"} a link to an old bot or account and may still message it while this computer is offline. Press Unlink, or Link again once you are paired.`,
    intro: "A linked remote can message you here while this computer is offline. It only sends; your replies still come to this computer. Unpair or a new token unlinks every remote.",
    none: "No remotes yet. Add one in Settings › Remotes.", links: "Remote links", again: "Link again", link: "Link", unlink: "Unlink", all: "Link all remotes",
    contacting: "Contacting the remotes over ssh…", last: "Last result",
  },
  {
    notLinked: "Belum tertaut", old: "Tertaut ke bot atau akun lama: tautkan lagi", linked: (when: string) => `Tertaut ${when}`,
    notDone: (node: string, why: string) => `${node}: tidak berhasil. ${why}`, unlinkedOne: (node: string) => `${node}: dilepas.`,
    unreachable: (node: string) => `${node}: tertaut, tetapi baru saja tidak bisa menghubungi Telegram; akan dicoba lagi saat diperlukan.`, linkedOne: (node: string) => `${node}: tertaut.`,
    stale: (names: string) => `${names} masih menyimpan link ke bot atau akun lama dan mungkin masih mengirim pesan ke sana saat komputer ini offline. Tekan Lepas, atau tautkan lagi setelah pasangan dibuat.`,
    intro: "Remote yang tertaut bisa mengirim pesan kepada Anda di sini saat komputer ini offline. Ia hanya mengirim; balasan Anda tetap datang ke komputer ini. Lepas pasangan atau token baru melepas semua remote.",
    none: "Belum ada remote. Tambahkan di Settings › Remotes.", links: "Link remote", again: "Tautkan lagi", link: "Tautkan", unlink: "Lepas", all: "Tautkan semua remote",
    contacting: "Menghubungi remote lewat ssh…", last: "Hasil terakhir",
  },
);

/** One remote's state as words. */
export function linkText(r: RemoteRow, now: number): string {
  if (!r.linked) return SAY().notLinked;
  if (!r.current) return SAY().old;
  const stamp = stampOf(r.linkedAt, now);
  return SAY().linked(stamp ? stampText(stamp) : "—");
}

/** What one remote answered, as the owner reads it. */
export function resultText(r: Results[number], action: "link" | "unlink"): string {
  const t = SAY();
  if (!r.ok) return t.notDone(r.node, r.reason ?? "").trim();
  if (action === "unlink") return t.unlinkedOne(r.node);
  return r.reachable === false ? t.unreachable(r.node) : t.linkedOne(r.node);
}

/** Remotes still holding a link to an old bot or account (an unlink after unpair or a token change that failed). */
export const staleText = (nodes: readonly string[]): string => SAY().stale(nodes.join(", "), nodes.length === 1);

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
  const t = SAY();
  return (
    <section aria-label="Remotes" className="flex flex-col gap-3 border-t pt-4">
      <h3 className="flex items-center gap-1.5 text-sm font-medium text-foreground"><Server aria-hidden className="size-4 shrink-0 text-muted-foreground" />Remotes</h3>
      <p className="text-xs text-muted-foreground">{t.intro}</p>
      {stale.length > 0 && <p role="alert" className="text-sm text-tone-warning-fg"><LineMark icon={TriangleAlert} />{staleText(stale)}</p>}
      {error && <NoticeBar tone="danger" onClose={() => setError(null)}>{error}</NoticeBar>}
      {rows.length === 0
        ? <p className="text-sm text-muted-foreground"><LineMark icon={Inbox} />{t.none}</p>
        : (
          <ul aria-label={t.links} className="flex flex-col gap-1">
            {rows.map((r) => (
              <li key={r.node} className="flex flex-col gap-1 py-2 sm:flex-row sm:items-center sm:justify-between">
                <div className="flex min-w-0 flex-col">
                  <DeviceName server name={r.node} className="text-sm font-medium text-foreground" />
                  <span className={r.linked && !r.current ? "text-xs text-tone-warning-fg" : "text-xs text-muted-foreground"}><LineMark icon={!r.linked ? CircleSlash : r.current ? Check : TriangleAlert} small />{linkText(r, Date.now())}</span>
                </div>
                <div className="flex gap-2">
                  <Button type="button" size="sm" variant="outline" disabled={disabled || busy} onClick={() => run("link", [r.node])}>{r.linked ? t.again : t.link}</Button>
                  {r.linked && <Button type="button" size="sm" variant="ghost" disabled={disabled || busy} onClick={() => run("unlink", [r.node])}>{t.unlink}</Button>}
                </div>
              </li>
            ))}
          </ul>
        )}
      {nodes.length > 1 && <div><Button type="button" size="sm" disabled={disabled || busy} onClick={() => run("link")}>{t.all}</Button></div>}
      {busy && <p role="status" className="text-xs text-muted-foreground">{t.contacting}</p>}
      {done.length > 0 && <ul role="status" aria-label={t.last} className="flex flex-col gap-0.5 text-xs text-muted-foreground">{done.map((t) => <li key={t}>{t}</li>)}</ul>}
    </section>
  );
}
