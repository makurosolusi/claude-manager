import { useState } from "react";
import { Info } from "lucide-react";
import type { AgentDetail, AgentWriteResult } from "../../server/agents.types.ts";
import { Button } from "@/components/ui/button.tsx";
import { hiredLabel, hiredSource } from "@/lib/agents.owner.ts";
import { words } from "../../lang/lang.ts";
import { diffLines, TOO_LARGE_TEXT } from "@/lib/line.diff.ts";
import { appliedText, toFailure, type Notice } from "@/lib/agent.write.ts";
import { sendJson } from "@/lib/api.write.ts";
import { TONE_CLASSES } from "@/lib/color.tokens.ts";
import { cn } from "@/lib/cn.ts";

const SAY = words(
  {
    gone: (from: string) => `Source removed: ${from} no longer exists. Your copy keeps working.`,
    changed: "Upstream changed", changedText: (from: string) => `The source of this agent (${from}) changed since you hired it. Your copy is unchanged.`,
    take: "Take upstream", takeAnyway: "Take upstream anyway", keepMine: "Keep mine", adds: (tools: string) => `Taking upstream adds tools: ${tools}. Confirm to continue.`,
    reloaded: (why: string) => `${why} Reloaded the latest version; try again.`,
    newer: "Newer default prompt", newerText: "A newer default prompt is available. Your edited prompt is still in use.",
    hide: "Hide changes", compare: "Compare", useNew: "Use new default", diffLabel: "Your prompt compared with the new default",
    tookUpstream: "Took upstream for", keptCopy: "Kept your copy of", resetPrompt: "Reset prompt of", keptPrompt: "Kept your prompt of",
  },
  {
    gone: (from) => `Sumbernya sudah dihapus: ${from} tidak ada lagi. Salinan Anda tetap bekerja.`,
    changed: "Sumber berubah", changedText: (from) => `Sumber agent ini (${from}) berubah sejak Anda merekrutnya. Salinan Anda tidak berubah.`,
    take: "Ambil dari sumber", takeAnyway: "Tetap ambil dari sumber", keepMine: "Pertahankan milik saya", adds: (tools) => `Mengambil dari sumber menambah tool: ${tools}. Konfirmasi untuk lanjut.`,
    reloaded: (why) => `${why} Versi terbaru sudah dimuat; coba lagi.`,
    newer: "Prompt bawaan lebih baru", newerText: "Ada prompt bawaan yang lebih baru. Prompt yang Anda ubah masih dipakai.",
    hide: "Sembunyikan perubahan", compare: "Bandingkan", useNew: "Pakai bawaan baru", diffLabel: "Prompt Anda dibandingkan dengan bawaan baru",
    tookUpstream: "Sumber sudah diambil untuk", keptCopy: "Salinan Anda dipertahankan untuk", resetPrompt: "Prompt dikembalikan ke bawaan untuk", keptPrompt: "Prompt Anda dipertahankan untuk",
  },
);

const MARK = { "+": "bg-tone-success-bg text-tone-success-fg", "-": "bg-tone-danger-bg text-tone-danger-fg", " ": "text-muted-foreground" } as const;

interface Props {
  agent: Pick<AgentDetail, "name" | "etag" | "prompt" | "defaults" | "default_changed">;
  /** `write` false (read-only) hides the two write buttons; Compare stays. */
  write: boolean;
  onNotice: (n: Notice) => void;
  onReload: () => void;
}

/** "The source of this hired agent changed": Take upstream (asks first when it adds tools) or Keep mine; or a quiet note when the source is gone. */
export function UpstreamBanner({ agent, write, onNotice, onReload }: Omit<Props, "agent"> & { agent: Pick<AgentDetail, "name" | "etag" | "hired_from" | "upstream_changed" | "upstream_gone"> }) {
  const [busy, setBusy] = useState(false);
  const [adds, setAdds] = useState<string[] | null>(null);
  const url = `/api/agents/${encodeURIComponent(agent.name)}/upstream`;
  if (!agent.hired_from || (!agent.upstream_changed && !agent.upstream_gone)) return null;
  const t = SAY();
  const from = agent.hired_from.ref.startsWith("agent-file:") ? hiredLabel(agent)! : hiredSource(agent.hired_from);
  if (agent.upstream_gone) return <p role="status" className="rounded-lg border bg-muted/40 p-3 text-sm text-muted-foreground">{t.gone(from)}</p>;
  async function run(action: "take" | "keep") {
    setBusy(true);
    try {
      if (action === "take" && adds === null) {
        const { preview } = await sendJson<{ preview: { tools_added: string[] } }>("POST", url, { action, dryRun: true }, agent.etag);
        if (preview.tools_added.length) return setAdds(preview.tools_added);
      }
      const r = await sendJson<AgentWriteResult>("POST", url, { action }, agent.etag);
      setAdds(null);
      onNotice({ tone: "success", text: appliedText(action === "take" ? SAY().tookUpstream : SAY().keptCopy, agent.name, r.applied), live: true });
    } catch (err) {
      const f = toFailure(err);
      onNotice({ tone: "danger", text: f.reload ? SAY().reloaded(f.text) : f.text });
    } finally {
      setBusy(false);
      onReload();
    }
  }
  return (
    <section aria-label={t.changed} className={cn("flex flex-col gap-3 rounded-lg border p-4 text-sm", TONE_CLASSES.warning.badge)}>
      <div className="flex flex-wrap items-center gap-x-3 gap-y-2">
        <Info aria-hidden className="size-4 shrink-0" />
        <p className="min-w-0 flex-1 break-words font-medium">{t.changedText(from)}</p>
        {write && (
          <div className="flex flex-wrap gap-2 max-sm:w-full [&>button]:max-sm:min-h-11 [&>button]:max-sm:flex-1">
            <Button type="button" size="sm" variant="outline" disabled={busy} onClick={() => void run("take")}>{adds ? t.takeAnyway : t.take}</Button>
            <Button type="button" size="sm" variant="outline" disabled={busy} onClick={() => void run("keep")}>{t.keepMine}</Button>
          </div>
        )}
      </div>
      {adds && <p role="alert" className="text-xs">{t.adds(adds.join(", "))}</p>}
    </section>
  );
}

/** "A newer default prompt is available": Compare (your prompt → the new default), Use new default (reset prompt), Keep mine (PATCH `based_on`). */
export function DefaultBanner({ agent, write, onNotice, onReload }: Props) {
  const [diff, setDiff] = useState(false);
  const [busy, setBusy] = useState(false);
  if (!agent.default_changed) return null;
  const t = SAY();
  const lines = diff && agent.defaults ? diffLines(agent.prompt ?? "", agent.defaults.prompt) : null;
  async function send(body: object, verb: string) {
    setBusy(true);
    try {
      const r = await sendJson<AgentWriteResult>("PATCH", `/api/agents/${encodeURIComponent(agent.name)}`, body, agent.etag);
      onNotice({ tone: "success", text: appliedText(verb, agent.name, r.applied), live: true });
    } catch (err) {
      const f = toFailure(err);
      onNotice({ tone: "danger", text: f.reload ? SAY().reloaded(f.text) : f.text });
    } finally {
      setBusy(false);
      onReload();
    }
  }
  return (
    <section aria-label={t.newer} className={cn("flex flex-col gap-3 rounded-lg border p-4 text-sm", TONE_CLASSES.info.badge)}>
      <div className="flex flex-wrap items-center gap-x-3 gap-y-2">
        <Info aria-hidden className="size-4 shrink-0" />
        <p className="min-w-0 flex-1 break-words font-medium">{t.newerText}</p>
        <div className="flex flex-wrap gap-2 max-sm:w-full [&>button]:max-sm:min-h-11 [&>button]:max-sm:flex-1">
          {agent.defaults && <Button type="button" size="sm" variant="outline" aria-expanded={diff} onClick={() => setDiff((d) => !d)}>{diff ? t.hide : t.compare}</Button>}
          {write && <Button type="button" size="sm" variant="outline" disabled={busy} onClick={() => send({ reset: ["prompt"] }, t.resetPrompt)}>{t.useNew}</Button>}
          {write && <Button type="button" size="sm" variant="outline" disabled={busy} onClick={() => send({ based_on: true }, t.keptPrompt)}>{t.keepMine}</Button>}
        </div>
      </div>
      {diff && (lines
        ? <pre aria-label={t.diffLabel} className="max-h-96 overflow-auto rounded-md border bg-background p-2 font-mono text-xs text-foreground">{lines.map((l, i) => <span key={i} className={cn("block whitespace-pre-wrap break-words", MARK[l.op])}>{l.op} {l.text}</span>)}</pre>
        : <p className="text-xs">{TOO_LARGE_TEXT}</p>)}
    </section>
  );
}
