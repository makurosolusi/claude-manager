import type { DivisionView } from "../../server/divisions.types.ts";
import { defaultFirst } from "@/lib/divisions.view.ts";
import { purposeText } from "@/lib/divisions.purpose.ts";
import { words } from "../../lang/lang.ts";

const SAY = words(
  {
    install: "Install", installAndAdd: "Install and add to team", loading: "Loading teams…", failed: (why: string) => `Teams are unavailable (${why}); add it to one later.`,
    add: "Add to team", optional: "(optional)", none: "No teams yet; it is installed and listed under Available.",
  },
  {
    install: "Pasang", installAndAdd: "Pasang dan tambahkan ke tim", loading: "Memuat…", failed: (why) => `List tim tidak bisa dibaca (${why}); tambahkan ke tim nanti.`,
    add: "Tambahkan ke tim", optional: "(boleh dilewati)", none: "Belum ada tim; agent ini tetap dipasang dan masuk list Tersedia.",
  },
);

/** Teams an agent can join when it is installed: every division, Default first. */
export const pickableDivisions = (items: readonly DivisionView[]) => defaultFirst(items);

/** Label of the install button: "Install", or "Install and add to team" once a team is ticked. */
export const installLabel = (picked: readonly string[]): string => (picked.length ? SAY().installAndAdd : SAY().install);

/** Divisions as an install request sends them: omitted when none is ticked. */
export const divisionsBody = (picked: readonly string[]): { divisions?: string[] } => (picked.length ? { divisions: [...picked] } : {});

/** "Add to team" checkboxes (Default first, nothing ticked); nothing ticked = installed only, listed under Available. */
export function DivisionChoice({ divisions, picked, onChange }: { divisions: DivisionView[] | null | Error; picked: string[]; onChange: (ids: string[]) => void }) {
  const t = SAY();
  if (divisions === null) return <p className="text-muted-foreground">{t.loading}</p>;
  if (divisions instanceof Error) return <p className="text-muted-foreground">{t.failed(divisions.message)}</p>;
  return (
    <fieldset className="flex min-w-0 flex-col gap-1 text-foreground">
      <legend className="mb-1 font-medium">{t.add} <span className="font-normal text-muted-foreground">{t.optional}</span></legend>
      {divisions.length === 0
        ? <p className="text-muted-foreground">{t.none}</p>
        : divisions.map((d) => (
            <label key={d.id} className="flex min-h-11 items-center gap-2 rounded-md px-1 hover:bg-muted/40 sm:min-h-9">
              <input type="checkbox" className="size-4" checked={picked.includes(d.id)} onChange={(e) => onChange(e.target.checked ? [...picked, d.id] : picked.filter((x) => x !== d.id))} />
              <span className="min-w-0"><span className="font-medium">{d.name}</span>{d.purpose && <span className="block truncate text-xs text-muted-foreground">{purposeText(d)}</span>}</span>
            </label>
          ))}
    </fieldset>
  );
}
