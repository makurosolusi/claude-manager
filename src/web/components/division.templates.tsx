import { useState } from "react";
import { Plus } from "lucide-react";
import type { DivisionCreateBody, TemplateView } from "../../server/divisions.types.ts";
import { AgentAvatar } from "@/components/agent.avatar.tsx";
import { Button } from "@/components/ui/button.tsx";
import { Input } from "@/components/ui/input.tsx";
import { idFromName } from "@/lib/divisions.view.ts";

interface Props {
  templates: readonly TemplateView[];
  /** Ids of the divisions that exist, so a new one gets a free id. */
  taken: ReadonlySet<string>;
  busy: boolean;
  onCreate: (body: DivisionCreateBody) => void;
}

const free = (base: string, taken: ReadonlySet<string>): string => {
  for (let n = 1; ; n++) {
    const id = n === 1 ? base : `${base.slice(0, 28)}-${n}`;
    if (!taken.has(id) && id !== "default") return id;
  }
};

/** Starter templates plus a blank division. Agents a template wants that are not in the pool are listed as "hire to fill", never created. */
export function DivisionTemplates({ templates, taken, busy, onCreate }: Props) {
  const [name, setName] = useState("");
  const blankId = idFromName(name);
  return (
    <section aria-labelledby="div-templates" className="flex flex-col gap-3">
      <h2 id="div-templates" className="text-base font-semibold">Start from a template</h2>
      <ul className="grid gap-3 sm:grid-cols-2 xl:grid-cols-3">
        {templates.map((t) => (
          <li key={t.id} className="flex min-w-0 flex-col gap-2 rounded-lg border bg-card p-3">
            <h3 className="text-sm font-semibold">{t.name}</h3>
            <p className="text-[13px] text-muted-foreground">{t.purpose}</p>
            <ul aria-label={`${t.name} agents`} className="flex flex-wrap gap-1">
              {t.roster.map((n) => <li key={n} title={n} className="rounded-full bg-muted p-0.5"><AgentAvatar role={n} size={22} /><span className="sr-only">{n}</span></li>)}
            </ul>
            {t.slots.length > 0 && <p className="text-xs text-muted-foreground">Hire to fill: {t.slots.join(", ")}. These are not in your pool yet.</p>}
            <Button size="sm" variant="outline" className="mt-auto self-start" disabled={busy} onClick={() => onCreate({ id: free(t.id, taken), template: t.id })}>
              <Plus aria-hidden />Create<span className="sr-only"> {t.name} division</span>
            </Button>
          </li>
        ))}
      </ul>
      <form className="flex flex-wrap items-end gap-2" onSubmit={(e) => { e.preventDefault(); if (blankId) onCreate({ id: free(blankId, taken), name: name.trim() }); }}>
        <label className="flex min-w-48 flex-1 flex-col gap-1 text-[13px]"><span className="text-muted-foreground">Or a blank division</span>
          <Input value={name} maxLength={60} placeholder="Name, e.g. Data team" onChange={(e) => setName(e.target.value)} />
        </label>
        <Button type="submit" disabled={busy || !blankId}><Plus aria-hidden />Create blank</Button>
      </form>
    </section>
  );
}
