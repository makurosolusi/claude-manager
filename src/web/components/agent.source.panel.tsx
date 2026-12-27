import type { ReactNode } from "react";
import { Ban, Download, ExternalLink, Flame, FolderOpen, GitPullRequestArrow, OctagonX, Power, Trash2 } from "lucide-react";
import type { AgentDetail } from "../../server/agents.types.ts";
import { FactList } from "@/components/agent.card.tsx";
import { CopyButton } from "@/components/agent.copy.tsx";
import type { AgentOps } from "@/components/agent.ops.tsx";
import { Panel } from "@/components/panel.tsx";
import { RelativeTime } from "@/components/relative.time.tsx";
import { ToneBadge } from "@/components/tone.badge.tsx";
import { Button, buttonVariants } from "@/components/ui/button.tsx";
import { removeKind, sourceBadge, sourceKey, type MarketByName } from "@/lib/agents.facets.ts";
import { ownerLink } from "@/lib/agents.owner.ts";
import { cn } from "@/lib/cn.ts";
import { hashHref } from "@/lib/hash.route.ts";
import { words } from "../../lang/lang.ts";

const SAY = words(
  {
    revoked: (why: string) => `Revoked by the market: ${why}`, available: (version: string) => `v${version} is available`, upToDate: "Up to date",
    gone: "Source removed. Your copy keeps working.", changed: "Changed since you hired it", same: "Same as when you hired it",
    source: "Source", marketAgent: "Market agent", pluginAgent: "Plugin agent", file: "File", version: "Version", copySha: "Copy sha256",
    hired: "Hired", upstream: "Upstream", yourEdits: "Your edits", editedNote: "Changed after hiring; an update asks Keep mine or Take update.",
    shipsWith: "Ships with", shipsWithNote: "the claude-manager install. Your edits are kept over updates; reset any field to its default in the editor.",
    madeBy: "Made by", madeByNote: "you, in claude-manager",
    updateTo: (version: string) => `Update to v${version}`, viewInMarket: "View in market",
    danger: "Danger zone", readOnly: "The dashboard is read-only.",
    fireNote: "Fire this market agent: it leaves your team and every division roster, and its file is deleted. You'll type its name to confirm.",
    removeNote: (typed: boolean) => `Remove this agent: it leaves your team and every division roster, and its file is deleted.${typed ? " You'll type its name to confirm." : ""}`,
    presetNote: "Presets are part of claude-manager; they can't be removed. Turn it off to stop managers handing it work.",
    foreignNote: "This agent belongs to someone else (Claude Code, a plugin or a project), so it can't be removed here.",
    fire: "Fire agent…", remove: "Remove agent…", disable: "Disable", enable: "Enable",
  },
  {
    revoked: (why) => `Dicabut oleh market: ${why}`, available: (version) => `v${version} sudah tersedia`, upToDate: "Sudah yang terbaru",
    gone: "Sumbernya sudah dihapus. Salinan Anda tetap berfungsi.", changed: "Berubah sejak Anda merekrutnya", same: "Sama seperti saat Anda merekrutnya",
    source: "Sumber", marketAgent: "Agent dari market", pluginAgent: "Agent dari plugin", file: "File", version: "Versi", copySha: "Salin sha256",
    hired: "Direkrut", upstream: "Sumber asli", yourEdits: "Ubahan Anda", editedNote: "Diubah setelah direkrut; saat ada pembaruan Anda akan ditanya: Pertahankan milik saya atau Ambil pembaruan.",
    shipsWith: "Bawaan", shipsWithNote: "pemasangan claude-manager. Ubahan Anda tetap disimpan saat pembaruan; tiap isian bisa dikembalikan ke bawaan di editor.",
    madeBy: "Dibuat oleh", madeByNote: "Anda, di claude-manager",
    updateTo: (version) => `Perbarui ke v${version}`, viewInMarket: "Lihat di market",
    danger: "Zona berbahaya", readOnly: "Dashboard hanya bisa dibaca.",
    fireNote: "Berhentikan agent dari market ini: ia keluar dari tim Anda dan semua divisi, dan filenya dihapus. Anda perlu mengetik namanya untuk memastikan.",
    removeNote: (typed) => `Hapus agent ini: ia keluar dari tim Anda dan semua divisi, dan filenya dihapus.${typed ? " Anda perlu mengetik namanya untuk memastikan." : ""}`,
    presetNote: "Preset adalah bagian dari claude-manager dan tidak bisa dihapus. Matikan agar manager berhenti memberinya tugas.",
    foreignNote: "Agent ini milik pihak lain (Claude Code, plugin, atau proyek), jadi tidak bisa dihapus di sini.",
    fire: "Berhentikan agent…", remove: "Hapus agent…", disable: "Matikan", enable: "Nyalakan",
  },
);

/** Upstream state of a hired copy in words. */
function upstreamText(a: AgentDetail, market: MarketByName): ReactNode {
  const t = SAY();
  const m = market.get(a.name);
  if (m?.revoked) return <ToneBadge tone="danger" icon={Ban}>{t.revoked(m.revoked.reason)}</ToneBadge>;
  if (m) return m.update ? <ToneBadge tone="info" icon={Download}>{t.available(m.latest!)}</ToneBadge> : t.upToDate;
  if (a.upstream_gone) return t.gone;
  return a.upstream_changed ? <ToneBadge tone="warning" icon={GitPullRequestArrow}>{t.changed}</ToneBadge> : t.same;
}

interface SourceProps { agent: AgentDetail; market: MarketByName }

/** Where the agent comes from: preset, yours, market (version, sha256, upstream status) or a plugin/file, with the actions that fit. */
export function SourcePanel({ agent: a, market }: SourceProps) {
  const t = SAY();
  const h = a.hired_from;
  const m = market.get(a.name);
  const owner = ownerLink(a);
  const facts: [string, ReactNode][] = [[t.source, sourceBadge(a)]];
  if (h) {
    facts.push(
      [h.source === "market" ? t.marketAgent : h.source === "plugin" ? t.pluginAgent : t.file, <code className="font-mono text-xs break-all">{h.ref}</code>],
      ...(h.version ? [[t.version, `v${h.version}`] as [string, ReactNode]] : []),
      ...(h.sha256 ? [["sha256", <span className="flex items-center gap-1"><code className="font-mono text-xs break-all">{h.sha256}</code><CopyButton text={h.sha256} label={t.copySha} /></span>] as [string, ReactNode]] : []),
      [t.hired, <RelativeTime iso={h.hired_at} />],
      [t.upstream, upstreamText(a, market)],
      ...(m?.edited ? [[t.yourEdits, t.editedNote] as [string, ReactNode]] : []),
    );
  } else if (sourceKey(a) === "preset") facts.push([t.shipsWith, t.shipsWithNote]);
  else if (a.kind === "custom") facts.push([t.madeBy, t.madeByNote]);
  const action = m ? <a href={hashHref("/market", { agent: m.id })} className={cn(buttonVariants({ variant: m.update ? "default" : "outline", size: "sm" }))}><ExternalLink aria-hidden />{m.update ? t.updateTo(m.latest!) : t.viewInMarket}</a>
    : owner ? <a href={owner.href} className={buttonVariants({ variant: "outline", size: "sm" })}><ExternalLink aria-hidden />{owner.label}</a> : undefined;
  return (
    <Panel icon={FolderOpen} title={t.source}action={action}>
      <FactList facts={facts} />
    </Panel>
  );
}

/** Remove or fire (typed confirm for hired agents), or turn a preset off; built-ins and plugin agents can't be removed here. */
export function DangerPanel({ agent: a, write, ops }: { agent: AgentDetail; write: boolean; ops: AgentOps }) {
  const t = SAY();
  const kind = removeKind(a);
  const body = !write ? t.readOnly : kind === "fire" ? t.fireNote
    : kind === "delete" ? t.removeNote(!!a.hired_from)
    : a.kind === "preset" ? t.presetNote
    : t.foreignNote;
  return (
    <Panel icon={OctagonX} title={t.danger}className="border-tone-danger-border">
      <div className="flex flex-col gap-3 sm:flex-row sm:items-center">
        <p className="min-w-0 flex-1 text-sm text-muted-foreground">{body}</p>
        {write && kind && <Button variant="outline" className="border-tone-danger-border text-tone-danger-fg" onClick={() => ops.askRemove([a])}>{kind === "fire" ? <Flame aria-hidden /> : <Trash2 aria-hidden />}{kind === "fire" ? t.fire : t.remove}</Button>}
        {write && a.kind === "preset" && <Button variant="outline" onClick={() => ops.setEnabled([a], a.status !== "enabled")}><Power aria-hidden />{a.status === "enabled" ? t.disable : t.enable}</Button>}
      </div>
    </Panel>
  );
}
