import { useState } from "react";
import { ShieldAlert, TriangleAlert, UserPlus } from "lucide-react";
import { toolIcon } from "@/lib/icon.map.ts";
import type { HirePreview } from "../../agents/agents.hire.ts";
import type { AgentRow } from "../../server/agents.types.ts";
import type { DivisionsResponse } from "../../server/divisions.types.ts";
import { ConfirmDialog } from "@/components/confirm.dialog.tsx";
import { DivisionChoice, divisionsBody, installLabel, pickableDivisions } from "@/components/division.choice.tsx";
import { ToneBadge } from "@/components/tone.badge.tsx";
import { Button } from "@/components/ui/button.tsx";
import { holdNotice, toFailure, type Notice } from "@/lib/agent.write.ts";
import { RereadNote } from "@/components/reread.note.tsx";
import { rereading, useApi } from "@/lib/api.client.ts";
import { sendJson } from "@/lib/api.write.ts";
import { words } from "../../lang/lang.ts";

const SAY = words(
  {
    copyLead: "Installs a copy of this agent as", copyTail: (n: number) => `(${n} words of instructions). The original stays where it is.`,
    getsTools: "Tools it gets", allTools: "All tools (the upstream names none)", tools: "Tools", notCopied: "Not copied",
    allCopied: "Nothing: every setting in the file is carried over.", tool: "tool", unknownTool: "(unknown to Claude Code)",
    onTeam: "It is on your team now.", noTeam: "It is under Available until you add it to a team.", dropped: (keys: string) => `Not copied: ${keys}.`,
    installed: (from: string, as: string) => `Installed ${from} as ${as}.`, checking: "Checking…", install: "Install", title: (name: string) => `Install ${name}?`,
  },
  {
    copyLead: "Memasang salinan agent ini dengan nama", copyTail: (n) => `(instruksi ${n} kata). Aslinya tetap di tempatnya.`,
    getsTools: "Tool yang didapat", allTools: "Semua tool (sumbernya tidak menyebut satu pun)", tools: "Tools", notCopied: "Tidak disalin",
    allCopied: "Tidak ada: semua pengaturan di file ikut disalin.", tool: "tool", unknownTool: "(tidak dikenal Claude Code)",
    onTeam: "Sekarang ada di tim Anda.", noTeam: "Ada di Tersedia sampai Anda menambahkannya ke tim.", dropped: (keys) => `Tidak disalin: ${keys}.`,
    installed: (from, as) => `${from} terpasang sebagai ${as}.`, checking: "Memeriksa…", install: "Pasang", title: (name) => `Pasang ${name}?`,
  },
);

/** Ref the hire API takes for an external row: `plugin:agent` for a plugin, the file path for a project or user file; undefined = not hireable (built-ins have no file). */
export const hireRefOf = (row: Pick<AgentRow, "kind" | "source" | "name" | "origin">): string | undefined =>
  row.kind !== "external" ? undefined : row.source === "plugin" ? row.name : row.source === "file" ? row.origin?.path : undefined;

/** What a hire will and will not copy; red badges mark tools that can run commands, write files or reach the network. */
export function HirePreviewBody({ preview: p }: { preview: Pick<HirePreview, "name" | "tools" | "dropped" | "droppedTools"> & { promptWords?: number } }) {
  const s = SAY();
  return (
    <div className="flex flex-col gap-3 text-foreground">
      {p.promptWords !== undefined && <p>{s.copyLead} <strong className="font-semibold">{p.name}</strong> {s.copyTail(p.promptWords)}</p>}
      <div>
        <p className="mb-1 font-medium">{s.getsTools}</p>
        {p.tools === null
          ? <ToneBadge tone="danger" icon={ShieldAlert}>{s.allTools}</ToneBadge>
          : <ul aria-label={s.tools} className="flex flex-wrap gap-1.5">{p.tools.map((t) => <li key={t.name}><ToneBadge tone={t.risk === "high" ? "danger" : "neutral"} icon={t.risk === "high" ? TriangleAlert : toolIcon(t.name)}>{t.name}</ToneBadge></li>)}</ul>}
      </div>
      <div>
        <p className="mb-1 font-medium">{s.notCopied}</p>
        {p.dropped.length + p.droppedTools.length === 0
          ? <p className="text-muted-foreground">{s.allCopied}</p>
          : <ul aria-label={s.notCopied} className="list-disc pl-5 text-muted-foreground">
              {p.dropped.map((k) => <li key={k}><code className="font-mono text-xs">{k}</code></li>)}
              {p.droppedTools.map((t) => <li key={t}>{s.tool} <code className="font-mono text-xs">{t}</code> {s.unknownTool}</li>)}
            </ul>}
      </div>
    </div>
  );
}

interface Props { row: AgentRow; ref_: string; etag: string; onNotice: (n: Notice) => void; onReload: () => void }

/** "Install" on an external agent: previews the copy, asks which teams it joins (none ticked), then copies it into the pool. */
export function HireButton({ row, ref_, etag, onNotice, onReload }: Props) {
  const [preview, setPreview] = useState<HirePreview | null>(null);
  const [picked, setPicked] = useState<string[]>([]);
  const [busy, setBusy] = useState(false);
  const teams = useApi<DivisionsResponse>(preview ? "/api/divisions" : null);
  const close = () => { setPreview(null); setPicked([]); };
  const fail = (err: unknown) => { const f = toFailure(err); onNotice({ tone: "danger", text: f.text }); if (f.reload) onReload(); };

  async function open() {
    setBusy(true);
    try {
      setPreview((await sendJson<{ preview: HirePreview }>("POST", "/api/agents/hire", { ref: ref_, dryRun: true }, etag)).preview);
    } catch (err) {
      fail(err);
    } finally {
      setBusy(false);
    }
  }

  async function confirm() {
    setBusy(true);
    try {
      const r = await sendJson<{ agent: { name: string }; dropped: string[] }>("POST", "/api/agents/hire", { ref: ref_, name: preview?.name, ...divisionsBody(picked) }, etag);
      const t = SAY();
      const where = picked.length ? t.onTeam : t.noTeam;
      close();
      const note = r.dropped.length ? ` ${t.dropped(r.dropped.join(", "))}` : "";
      holdNotice({ tone: "success", text: `${t.installed(row.name, r.agent.name)} ${where}${note}`, live: true }, "/agents");
      location.hash = "#/agents";
      onReload();
    } catch (err) {
      close();
      fail(err);
    } finally {
      setBusy(false);
    }
  }

  return (
    <>
      <Button size="sm" variant="outline" busy={busy && !preview && "look"} disabled={busy} onClick={() => void open()}><UserPlus aria-hidden />{busy && !preview ? SAY().checking : SAY().install}<span className="sr-only"> {row.name}</span></Button>
      <ConfirmDialog open={!!preview} busy={busy} confirmDisabled={rereading(teams)} title={SAY().title(row.name)} confirmLabel={installLabel(picked)} onCancel={close} onConfirm={() => void confirm()}
        body={preview ? (
          <div className="flex flex-col gap-4">
            <HirePreviewBody preview={preview} />
            <DivisionChoice divisions={teams.error ?? (teams.data ? pickableDivisions(teams.data.items) : null)} picked={picked} onChange={setPicked} />
            <RereadNote show={rereading(teams)} />
          </div>
        ) : null} />
    </>
  );
}
