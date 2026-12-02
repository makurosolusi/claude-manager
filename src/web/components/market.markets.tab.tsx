import { useState } from "react";
import { Plus, RefreshCw, Trash2 } from "lucide-react";
import type { MarketCandidateView, MarketView } from "../../server/market.types.ts";
import { ConfirmDialog } from "@/components/confirm.dialog.tsx";
import { Button } from "@/components/ui/button.tsx";
import { Input } from "@/components/ui/input.tsx";
import type { Notice } from "@/lib/agent.write.ts";
import { toFailure } from "@/lib/agent.write.ts";
import { sendJson } from "@/lib/api.write.ts";
import { fmtTime } from "@/lib/format.ts";
import { MARKET_API } from "@/lib/market.view.ts";

/** What the owner is asked to trust: the market's name and the fingerprint of the key that will be pinned. */
export function CandidateBody({ candidate: c }: { candidate: MarketCandidateView }) {
  return (
    <div className="flex flex-col gap-3 text-foreground">
      <p><strong className="font-semibold">{c.name}</strong> <span className="break-all text-muted-foreground">{c.url}</span></p>
      <div>
        <p className="mb-1 font-medium">Key fingerprint</p>
        <code className="block rounded-md border p-2 font-mono text-xs break-all">{c.fingerprint}</code>
      </div>
      <p className="text-muted-foreground">
        Adding pins this key. Every agent you hire from this market must be signed by it, so a different server cannot pass itself off as this one later.
        Compare the fingerprint with the one the market publishes before you trust it. A signature proves who published an agent, not that its prompt is safe: you still review each agent before hiring it.
      </p>
    </div>
  );
}

interface Props { markets: MarketView[]; etag: string; write: boolean; onNotice: (n: Notice) => void; onReload: () => void }

/** The "Add market" flow: URL, then the fingerprint to confirm, then pinned. */
export function AddMarket({ onNotice, onReload, etag }: Pick<Props, "onNotice" | "onReload" | "etag">) {
  const [step, setStep] = useState<"closed" | "url" | "confirm">("closed");
  const [url, setUrl] = useState("");
  const [candidate, setCandidate] = useState<MarketCandidateView | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const close = () => { setStep("closed"); setUrl(""); setCandidate(null); setError(null); };

  async function inspect() {
    setBusy(true);
    setError(null);
    try {
      setCandidate((await sendJson<{ candidate: MarketCandidateView }>("POST", `${MARKET_API}/markets`, { url: url.trim(), dryRun: true }, etag)).candidate);
      setStep("confirm");
    } catch (err) {
      setError(toFailure(err).text);
    } finally {
      setBusy(false);
    }
  }

  async function add() {
    setBusy(true);
    try {
      await sendJson("POST", `${MARKET_API}/markets`, { url: candidate!.url, fingerprint: candidate!.fingerprint }, etag);
      onNotice({ tone: "success", text: `Added ${candidate!.name}.` });
      close();
      onReload();
    } catch (err) {
      onNotice({ tone: "danger", text: toFailure(err).text });
      close();
    } finally {
      setBusy(false);
    }
  }

  return (
    <>
      <Button variant="outline" onClick={() => setStep("url")}><Plus aria-hidden />Add market</Button>
      <ConfirmDialog
        open={step === "url"} busy={busy} title="Add a market" confirmLabel="Check market" onCancel={close} onConfirm={() => void inspect()}
        body={(
          <form className="flex flex-col gap-2" onSubmit={(e) => { e.preventDefault(); if (url.trim()) void inspect(); }}>
            <label htmlFor="market-url" className="text-foreground">Market address</label>
            <Input id="market-url" type="url" inputMode="url" placeholder="https://market.example.com" value={url} onChange={(e) => setUrl(e.target.value)} />
            <p>We fetch its name and signing key, then ask you to confirm the key. Nothing is added yet.</p>
            {error && <p role="alert" className="text-tone-danger-fg">{error}</p>}
          </form>
        )}
      />
      <ConfirmDialog
        open={step === "confirm"} busy={busy} title="Trust this market?" confirmLabel="Trust and add" onCancel={close} onConfirm={() => void add()}
        body={candidate ? <CandidateBody candidate={candidate} /> : null}
      />
    </>
  );
}

/** Added markets with their key fingerprint, refresh and remove. */
export function MarketsTab({ markets, etag, write, onNotice, onReload }: Props) {
  const [removing, setRemoving] = useState<MarketView | null>(null);
  const [busy, setBusy] = useState(false);

  async function run(work: () => Promise<unknown>, done: string) {
    setBusy(true);
    try {
      await work();
      onNotice({ tone: "success", text: done });
    } catch (err) {
      onNotice({ tone: "danger", text: toFailure(err).text });
    } finally {
      setBusy(false);
      setRemoving(null);
      onReload();
    }
  }

  return (
    <div className="flex flex-col gap-3">
      {write && <div className="flex flex-wrap gap-2"><AddMarket etag={etag} onNotice={onNotice} onReload={onReload} /></div>}
      {markets.length === 0 && <p className="text-sm text-muted-foreground">No market yet. {write ? "Add a market URL to browse agents." : "Add one with `claude-manager market add <url>`."}</p>}
      <ul className="grid gap-3 md:grid-cols-2">
        {markets.map((m) => (
          <li key={m.url} className="flex flex-col gap-2 rounded-lg border bg-card p-4 text-sm">
            <p className="text-base font-semibold">{m.name}</p>
            <p className="break-all text-muted-foreground">{m.url}</p>
            <p>Key <code className="font-mono text-xs">{m.keyId}</code></p>
            <code className="rounded-md border p-2 font-mono text-xs break-all">{m.fingerprint}</code>
            <p className="text-muted-foreground">{m.agents} agents · {m.fetchedAt ? `refreshed ${fmtTime(m.fetchedAt)}` : "not refreshed yet"}</p>
            {write && (
              <div className="flex flex-wrap gap-2">
                <Button size="sm" variant="outline" disabled={busy} onClick={() => void run(() => sendJson("POST", `${MARKET_API}/refresh`, { market: m.name }, etag), `Refreshed ${m.name}.`)}><RefreshCw aria-hidden />Refresh</Button>
                <Button size="sm" variant="outline" disabled={busy} onClick={() => setRemoving(m)}><Trash2 aria-hidden />Remove</Button>
              </div>
            )}
          </li>
        ))}
      </ul>
      {write && <ConfirmDialog
        open={!!removing} busy={busy} destructive title={`Remove ${removing?.name ?? "market"}?`} confirmLabel="Remove" onCancel={() => setRemoving(null)}
        onConfirm={() => void run(() => sendJson("DELETE", `${MARKET_API}/markets/${encodeURIComponent(removing!.name)}`, undefined, etag), `Removed ${removing!.name}.`)}
        body={<p>Agents you hired from it stay in your team, but you will not get updates or revocations from it.</p>}
      />}
    </div>
  );
}
