import { useEffect, useState } from "react";
import type { MarketHirePreview } from "../../market/market.hire.ts";
import type { DivisionsResponse, DivisionView } from "../../server/divisions.types.ts";
import { ConfirmDialog } from "@/components/confirm.dialog.tsx";
import { MarketHireBody } from "@/components/market.hire.dialog.tsx";
import type { Notice } from "@/lib/agent.write.ts";
import { toFailure } from "@/lib/agent.write.ts";
import { getJson } from "@/lib/api.client.ts";
import { sendJson } from "@/lib/api.write.ts";
import { defaultFirst } from "@/lib/divisions.view.ts";
import { MARKET_API } from "@/lib/market.view.ts";

/** What was hired, for the success toast. */
export interface Hired { name: string; market: string; divisions: string[] }
export interface HireTarget { market: string; id: string }

/** Teams an agent can join when it is installed: every division, Default first. */
export const pickableDivisions = (items: readonly DivisionView[]) => defaultFirst(items);

/** Label of the install button: "Install", or "Install and add to team" once a team is ticked. */
export const installLabel = (picked: readonly string[]): string => (picked.length ? "Install and add to team" : "Install");

/** Divisions as an install request sends them: omitted when none is ticked. */
export const divisionsBody = (picked: readonly string[]): { divisions?: string[] } => (picked.length ? { divisions: [...picked] } : {});

/** "Add to team" checkboxes (Default first, nothing ticked); nothing ticked = installed only, listed under Available. */
export function DivisionChoice({ divisions, picked, onChange }: { divisions: DivisionView[] | null | Error; picked: string[]; onChange: (ids: string[]) => void }) {
  if (divisions === null) return <p className="text-muted-foreground">Loading teams…</p>;
  if (divisions instanceof Error) return <p className="text-muted-foreground">Teams are unavailable ({divisions.message}); add it to one later.</p>;
  return (
    <fieldset className="flex min-w-0 flex-col gap-1 text-foreground">
      <legend className="mb-1 font-medium">Add to team <span className="font-normal text-muted-foreground">(optional)</span></legend>
      {divisions.length === 0
        ? <p className="text-muted-foreground">No teams yet; it is installed and listed under Available.</p>
        : divisions.map((d) => (
            <label key={d.id} className="flex min-h-11 items-center gap-2 rounded-md px-1 hover:bg-muted/40 sm:min-h-9">
              <input type="checkbox" className="size-4" checked={picked.includes(d.id)} onChange={(e) => onChange(e.target.checked ? [...picked, d.id] : picked.filter((x) => x !== d.id))} />
              <span className="min-w-0"><span className="font-medium">{d.name}</span>{d.purpose && <span className="block truncate text-xs text-muted-foreground">{d.purpose}</span>}</span>
            </label>
          ))}
    </fieldset>
  );
}

interface Props { target: HireTarget | null; etag: string; onClose: () => void; onHired: (h: Hired) => void; onNotice: (n: Notice) => void; onReload: () => void }

/** Install one market agent: preview (tools, risk, what is not copied, teams), then install it onto the ticked teams in one write. */
export function HireDialog({ target, etag, onClose, onHired, onNotice, onReload }: Props) {
  const [preview, setPreview] = useState<MarketHirePreview | null>(null);
  const [divisions, setDivisions] = useState<DivisionView[] | null | Error>(null);
  const [picked, setPicked] = useState<string[]>([]);
  const [busy, setBusy] = useState(false);

  const close = () => { setPreview(null); setDivisions(null); setPicked([]); onClose(); };
  const fail = (err: unknown) => { const f = toFailure(err); onNotice({ tone: "danger", text: f.text }); if (f.reload) onReload(); close(); };

  useEffect(() => {
    if (!target) return;
    let live = true;
    sendJson<{ preview: MarketHirePreview }>("POST", `${MARKET_API}/hire`, { market: target.market, id: target.id, dryRun: true }, etag)
      .then((r) => { if (live) setPreview(r.preview); }, (err: unknown) => { if (live) fail(err); });
    getJson<DivisionsResponse>("/api/divisions")
      .then((r) => { if (live) setDivisions(pickableDivisions(r.items)); }, (err: unknown) => { if (live) setDivisions(err instanceof Error ? err : new Error(String(err))); });
    return () => { live = false; };
    // Opens once per target; `etag` moving under an open dialog must not refetch the preview.
  }, [target?.market, target?.id]);

  async function confirm() {
    if (!target || !preview) return;
    setBusy(true);
    try {
      const r = await sendJson<{ name: string; etag: string }>("POST", `${MARKET_API}/hire`, { market: target.market, id: target.id, name: preview.name, ...divisionsBody(picked) }, etag);
      const names = Array.isArray(divisions) ? picked.map((id) => divisions.find((d) => d.id === id)?.name ?? id) : picked;
      onHired({ name: r.name, market: target.market, divisions: names });
      close();
      onReload();
    } catch (err) {
      fail(err);
    } finally {
      setBusy(false);
    }
  }

  return (
    <ConfirmDialog
      open={!!target && !!preview} busy={busy} title={`Install ${preview?.name ?? "agent"}?`} confirmLabel={installLabel(picked)} onCancel={close} onConfirm={() => void confirm()}
      body={preview && (
        <div className="flex flex-col gap-4">
          <MarketHireBody preview={preview} />
          <DivisionChoice divisions={divisions} picked={picked} onChange={setPicked} />
        </div>
      )}
    />
  );
}
