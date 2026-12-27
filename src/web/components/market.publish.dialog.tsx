import { useState } from "react";
import type { MarketView } from "../../server/market.types.ts";
import { AgentReview, PackReview } from "@/components/market.publish.review.tsx";
import { SidePanel } from "@/components/side.panel.tsx";
import { Check, CircleCheck, Clock, Hourglass, TriangleAlert } from "lucide-react";
import { ToneBadge } from "@/components/tone.badge.tsx";
import { Button } from "@/components/ui/button.tsx";
import { Input } from "@/components/ui/input.tsx";
import { Select } from "@/components/ui/select.tsx";
import { ApiWriteError } from "@/lib/api.write.ts";
import { confirmPublish, dryRun, listingHref, outcomeOf, waitText, type Preview, type PublishForm, type PublishResult, type PublishTarget } from "@/lib/market.publish.ts";
import { SAY } from "@/lib/market.publish.words.ts";

interface Props { open: boolean; target: PublishTarget; markets: MarketView[]; onClose: () => void; onDone: () => void }
type Step = { at: "form" } | { at: "review"; preview: Preview; previous: string | null } | { at: "result"; result: PublishResult; preview: Preview };

const EMPTY: PublishForm = { slug: "", title: "", summary: "", category: "", tags: "", license: "", changelog: "", major: false };
const FIELD = "flex flex-col gap-1 text-sm";
/** The failure in words; a rate limit becomes the wait the market asked for. */
export function errText(err: unknown): string {
  if (!(err instanceof ApiWriteError)) return err instanceof Error ? err.message : String(err);
  const wait = err.code === "rate-limited" ? /try again in (\d+)s/.exec(err.serverMessage)?.[1] : undefined;
  if (err.code === "rate-limited") return SAY().slowDown(wait ? waitText(Number(wait)) : null);
  return err.serverMessage;
}
const isPack = (p: Preview): p is Extract<Preview, { divisionId: string }> => "divisionId" in p;

/** Publish to market: listing fields, then the dry run (lint, scrub, exact file, diff), then confirm, then the result. */
export function PublishDialog({ open, target, markets, onClose, onDone }: Props) {
  const [form, setForm] = useState<PublishForm>({ ...EMPTY, market: markets[0]?.url });
  const [step, setStep] = useState<Step>({ at: "form" });
  const [busy, setBusy] = useState(false);
  const [link, setLink] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const set = (k: keyof PublishForm) => (e: { target: { value: string } }) => setForm((f) => ({ ...f, [k]: e.target.value }));
  const t = SAY();
  const what = target.kind === "agent" ? target.local : t.division(target.local);

  async function check(linkTo = link) {
    setBusy(true);
    setError(null);
    setLink(linkTo);
    try {
      const r = await dryRun(target, form, linkTo);
      setStep({ at: "review", preview: r.preview, previous: r.previous ?? null });
    } catch (err) {
      setError(errText(err));
    } finally {
      setBusy(false);
    }
  }
  async function publish(preview: Preview) {
    setBusy(true);
    setError(null);
    try {
      setStep({ at: "result", result: await confirmPublish(target, form, preview.previewSha, link), preview });
      onDone();
    } catch (err) {
      // The agent changed after the dry run: show the new one instead of uploading what the owner did not see.
      if (err instanceof ApiWriteError && err.code === "preview-changed") return void (await check());
      setError(errText(err));
    } finally {
      setBusy(false);
    }
  }
  const close = () => {
    setStep({ at: "form" });
    setError(null);
    setLink(false);
    onClose();
  };

  const footer = (children: React.ReactNode) => <footer className="flex shrink-0 flex-wrap justify-end gap-2 border-t px-4 py-3 sm:px-6">{children}</footer>;
  return (
    <SidePanel open={open} title={target.kind === "agent" ? t.publishAgent : t.publishDivision} description={t.upload(what)} onClose={close}>
      <div className="flex min-h-0 flex-1 flex-col gap-4 overflow-y-auto px-4 py-4 sm:px-6">
        {step.at === "form" && (
          <form id="publish-form" className="flex flex-col gap-3" onSubmit={(e) => { e.preventDefault(); void check(); }}>
            {markets.length > 1 && (
              <label className={FIELD}>{t.market}
                <Select label={t.market} value={form.market} onChange={set("market")}>{markets.map((m) => <option key={m.url} value={m.url}>{m.name}</option>)}</Select>
              </label>
            )}
            <label className={FIELD}>{t.marketName}<Input value={form.slug} onChange={set("slug")} placeholder={target.local} /></label>
            {target.kind === "agent" && <label className={FIELD}>{t.title}<Input value={form.title} onChange={set("title")} placeholder={t.fromName} /></label>}
            {target.kind === "agent" && <label className={FIELD}>{t.summary}<Input value={form.summary} onChange={set("summary")} placeholder={t.fromDescription} /></label>}
            <label className={FIELD}>{t.category}<Input value={form.category} onChange={set("category")} placeholder="general" /></label>
            <label className={FIELD}>{t.tags}<Input value={form.tags} onChange={set("tags")} /></label>
            <label className={FIELD}>{t.license}<Input value={form.license} onChange={set("license")} placeholder="MIT" /></label>
            <label className={FIELD}>{t.changelog}<Input value={form.changelog} onChange={set("changelog")} placeholder={t.firstRelease} /></label>
            <label className="flex min-h-11 items-center gap-2 text-sm"><input type="checkbox" checked={form.major} onChange={(e) => setForm((f) => ({ ...f, major: e.target.checked }))} />{t.major}</label>
          </form>
        )}
        {step.at === "review" && (isPack(step.preview) ? <PackReview p={step.preview} /> : <AgentReview p={step.preview} previous={step.previous} />)}
        {step.at === "result" && <Result result={step.result} href={(id) => listingHref(form.market ?? markets[0]?.url ?? "", target.kind, id)} />}
        {error && <p role="alert" className="text-sm text-tone-danger-fg">{error}</p>}
      </div>
      {step.at === "form" && footer(<><Button variant="outline" onClick={close}>{t.cancel}</Button><Button type="submit" form="publish-form" busy={busy && "look"} disabled={busy}>{busy ? t.checking : t.check}</Button></>)}
      {step.at === "review" && footer(<>
        <Button variant="outline" onClick={() => setStep({ at: "form" })} disabled={busy}>{t.backStep}</Button>
        <Button onClick={() => void publish(step.preview)} busy={busy && step.preview.action !== "unchanged" && "send"} disabled={busy || !step.preview.ok || step.preview.action === "unchanged"}>
          {step.preview.action === "unchanged" ? t.nothing : busy ? t.publishing : t.publish}
        </Button>
      </>)}
      {step.at === "result" && footer(<>
        {outcomeOf(step.result).link && <Button variant="outline" onClick={() => void check(true)} disabled={busy}>{t.link}</Button>}
        <Button onClick={close}>{t.done}</Button>
      </>)}
    </SidePanel>
  );
}

const OUTCOME_ICON = { published: CircleCheck, unchanged: Check, pending: Hourglass, rate_limited: Clock, slug_taken: TriangleAlert } as const;

/** The outcome, with a link to the listing on the market's site once there is one. */
function Result({ result, href }: { result: PublishResult; href: (id: string) => string }) {
  const o = outcomeOf(result);
  const market = "id" in result && result.outcome !== "slug_taken" ? result.id : null;
  return (
    <div role="status" className="flex flex-col gap-2 text-sm">
      <ToneBadge tone={o.tone} icon={result.outcome === "published" && o.tone === "warning" ? Hourglass : OUTCOME_ICON[result.outcome]} className="w-fit">{SAY().outcomes[result.outcome]}</ToneBadge>
      <p>{o.text}</p>
      {o.wait ? <p className="text-tone-warning-fg">{SAY().tryAgain(waitText(o.wait))}</p> : null}
      {market && <a href={href(market)} target="_blank" rel="noreferrer" className="w-fit underline max-sm:inline-flex max-sm:min-h-11 max-sm:items-center">{SAY().openOnMarket(market)}</a>}
    </div>
  );
}
