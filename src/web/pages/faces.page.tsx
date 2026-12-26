import { useEffect, useState } from "react";
import type { AgentsResponse } from "../../server/agents.types.ts";
import { BotGallery } from "@/bots/index.ts";
import { FACES_SAY } from "@/lib/faces.words.ts";
import { PageHeader } from "@/components/page.header.tsx";
import { buttonVariants } from "@/components/ui/button.tsx";
import { Select } from "@/components/ui/select.tsx";
import { useApi } from "@/lib/api.client.ts";
import { AGENTS_PATH } from "@/lib/agents.table.ts";
import { NAV_ICON } from "@/lib/icon.map.ts";

const NEW = "";

/** Where "Use for an agent…" goes: the editor of `agent` (or the create form) opened with the face already picked. */
export const editorHref = (agent: string, ref: string): string =>
  agent === NEW
    ? `#${AGENTS_PATH}?new=1&icon=${encodeURIComponent(ref)}`
    : `#${AGENTS_PATH}/${encodeURIComponent(agent)}?edit=1&icon=${encodeURIComponent(ref)}`;

/** Agent chooser for the picked face: your team's agents (presets and customs) or a new one. */
function UseFor({ face, dataVersion }: { face: string; dataVersion: number }) {
  const { data, error } = useApi<AgentsResponse>("/api/agents", {}, dataVersion);
  const [agent, setAgent] = useState(NEW);
  const team = data?.items.filter((a) => a.kind !== "external") ?? [];
  const say = FACES_SAY();
  return (
    <section aria-label={say.useRegion} className="flex flex-wrap items-end gap-2 rounded-lg border p-3">
      <label className="flex flex-col gap-1 text-sm">
        {say.agentFor} <code className="font-mono">{face}</code>
        <Select label={`${say.agentFor} ${face}`} value={agent} onChange={(e) => setAgent(e.target.value)}>
          <option value={NEW}>{say.newAgent}</option>
          {team.map((a) => <option key={a.name} value={a.name}>{a.name}</option>)}
        </Select>
      </label>
      <a href={editorHref(agent, face)} className={buttonVariants()}>{say.openEditor}</a>
      {error && <p role="alert" className="w-full text-sm text-destructive">{say.loadFailed(error.message)}</p>}
    </section>
  );
}

/** `#/bots` was the gallery's first address; it now lives at `#/faces`. */
export function FacesRedirect() {
  useEffect(() => { location.replace("#/faces"); }, []);
  return null;
}

/** `#/faces`: the 32 bot faces an agent can wear, in any palette colour, size and theme; pick one to copy its ref or use it. */
export function FacesPage({ dataVersion }: { dataVersion: number }) {
  const [face, setFace] = useState<string | null>(null);
  return (
    <div className="flex flex-col gap-4">
      <PageHeader title="Bot faces" icon={NAV_ICON.faces} description={FACES_SAY().description} />
      {face && <UseFor face={face} dataVersion={dataVersion} />}
      <BotGallery onUse={setFace} say={FACES_SAY()} />
    </div>
  );
}
