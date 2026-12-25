import { useEffect, useState } from "react";
import type { MarketHirePreview } from "../../market/market.hire.ts";
import type { DivisionsResponse, DivisionView } from "../../server/divisions.types.ts";
import { ConfirmDialog } from "@/components/confirm.dialog.tsx";
import { DivisionChoice, divisionsBody, installLabel, pickableDivisions } from "@/components/division.choice.tsx";
import { HireCodeConsent, codeBlocked, withCodeConsent } from "@/components/market.code.consent.tsx";
import { MarketHireBody } from "@/components/market.hire.dialog.tsx";
import type { Notice } from "@/lib/agent.write.ts";
import { toFailure } from "@/lib/agent.write.ts";
import { getJson } from "@/lib/api.client.ts";
import { sendJson } from "@/lib/api.write.ts";
import { MARKET_API } from "@/lib/market.view.ts";
import { SAY } from "@/lib/market.hire.words.ts";

/** What was hired, for the success toast. */
export interface Hired { name: string; market: string; divisions: string[] }
export interface HireTarget { market: string; id: string }

interface Props { target: HireTarget | null; etag: string; onClose: () => void; onHired: (h: Hired) => void; onNotice: (n: Notice) => void; onReload: () => void }

/** Install one market agent: preview (tools, risk, what is not copied, teams), then install it onto the ticked teams in one write. */
export function HireDialog({ target, etag, onClose, onHired, onNotice, onReload }: Props) {
  const [preview, setPreview] = useState<MarketHirePreview | null>(null);
  const [divisions, setDivisions] = useState<DivisionView[] | null | Error>(null);
  const [picked, setPicked] = useState<string[]>([]);
  const [busy, setBusy] = useState(false);
  const [codeOk, setCodeOk] = useState(false);

  const close = () => { setPreview(null); setDivisions(null); setPicked([]); setCodeOk(false); onClose(); };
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
      const r = await sendJson<{ name: string; etag: string }>("POST", `${MARKET_API}/hire`, { market: target.market, id: target.id, name: preview.name, ...divisionsBody(picked), ...withCodeConsent({}, preview.code, codeOk) }, etag);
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
      open={!!target && !!preview} busy={busy} confirmDisabled={codeBlocked(!!preview?.code, codeOk)} title={SAY().installTitle(preview?.name ?? null)} confirmLabel={installLabel(picked)} onCancel={close} onConfirm={() => void confirm()}
      body={preview && (
        <div className="flex flex-col gap-4">
          <MarketHireBody preview={preview} />
          {target && preview.code && <HireCodeConsent code={preview.code} market={target.market} id={target.id} accepted={codeOk} onAccept={setCodeOk} />}
          <DivisionChoice divisions={divisions} picked={picked} onChange={setPicked} />
        </div>
      )}
    />
  );
}
