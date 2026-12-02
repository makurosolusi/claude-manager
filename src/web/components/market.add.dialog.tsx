import { useEffect, useState } from "react";
import { Bot, KeyRound, Plus, Store } from "lucide-react";
import type { MarketCandidateView } from "../../server/market.types.ts";
import { ConfirmDialog } from "@/components/confirm.dialog.tsx";
import { Button } from "@/components/ui/button.tsx";
import { Input } from "@/components/ui/input.tsx";
import type { Notice } from "@/lib/agent.write.ts";
import { toFailure } from "@/lib/agent.write.ts";
import { sendJson } from "@/lib/api.write.ts";
import { agentCountText, MARKET_API, marketUrlError } from "@/lib/market.view.ts";

/** Preview of the market the owner is asked to trust: name, address, size and the key fingerprint that will be pinned. */
export function CandidateBody({ candidate: c }: { candidate: MarketCandidateView }) {
  const count = agentCountText(c.agents, c.agentsMore);
  return (
    <div className="flex flex-col gap-3 text-foreground">
      <div className="flex items-start gap-3 rounded-lg border bg-muted/30 p-3">
        <span className="flex size-10 shrink-0 items-center justify-center rounded-md border bg-card"><Store aria-hidden className="size-5" /></span>
        <div className="min-w-0">
          <p className="font-semibold">{c.name}</p>
          <p className="break-all text-xs text-muted-foreground">{c.url}</p>
          {count && <p className="mt-1 inline-flex items-center gap-1 text-xs"><Bot aria-hidden className="size-3.5" />{count}</p>}
        </div>
      </div>
      <div>
        <p className="mb-1 flex items-center gap-1.5 font-medium"><KeyRound aria-hidden className="size-4" />Signing key fingerprint</p>
        <code className="block rounded-md border p-2 font-mono text-xs break-all">{c.fingerprint}</code>
        <p className="mt-1 text-xs text-muted-foreground">Adding pins this key: every agent you hire from this market must be signed by it, and you'll be warned if this key ever changes.</p>
      </div>
      <p className="text-xs text-muted-foreground">Compare it with the fingerprint the market publishes. A signature proves who published an agent, not that its prompt is safe: you still preview each agent before hiring it.</p>
    </div>
  );
}

interface Props {
  open: boolean;
  /** Skip the address step: the market is already inspected (e.g. the local market found on first run). */
  candidate?: MarketCandidateView | null;
  etag: string;
  onClose: () => void;
  onNotice: (n: Notice) => void;
  onReload: () => void;
}

/** Add a market: address (checked here first), then the preview card, then Trust & add. Nothing is stored before the last step. */
export function AddMarketDialog({ open, candidate: given, etag, onClose, onNotice, onReload }: Props) {
  const [url, setUrl] = useState("");
  const [touched, setTouched] = useState(false);
  const [candidate, setCandidate] = useState<MarketCandidateView | null>(given ?? null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => { if (open) setCandidate(given ?? null); }, [open, given]);
  const invalid = marketUrlError(url);
  const close = () => { setUrl(""); setTouched(false); setCandidate(null); setError(null); onClose(); };

  async function inspect() {
    setTouched(true);
    if (invalid) return;
    setBusy(true);
    setError(null);
    try {
      setCandidate((await sendJson<{ candidate: MarketCandidateView }>("POST", `${MARKET_API}/markets`, { url: url.trim(), dryRun: true }, etag)).candidate);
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
      onNotice({ tone: "success", text: `Added ${candidate!.name}. Its agents are ready to browse.` });
      close();
      onReload();
    } catch (err) {
      setError(toFailure(err).text);
    } finally {
      setBusy(false);
    }
  }

  const shown = touched ? invalid ?? error : error;
  if (candidate) {
    return (
      <ConfirmDialog
        open={open} busy={busy} title="Trust this market?" confirmLabel="Trust & add" onCancel={close} onConfirm={() => void add()}
        body={<><CandidateBody candidate={candidate} />{error && <p role="alert" className="mt-2 text-tone-danger-fg">{error}</p>}</>}
      />
    );
  }
  return (
    <ConfirmDialog
      open={open} busy={busy} title="Add a market" confirmLabel="Check market" onCancel={close} onConfirm={() => void inspect()}
      body={(
        <form noValidate className="flex flex-col gap-2" onSubmit={(e) => { e.preventDefault(); void inspect(); }}>
          <label htmlFor="market-url" className="font-medium text-foreground">Market address</label>
          <Input
            id="market-url" type="url" inputMode="url" autoComplete="url" placeholder="https://market.example.com" value={url}
            aria-invalid={!!shown} aria-describedby={shown ? "market-url-error" : "market-url-hint"}
            onChange={(e) => { setUrl(e.target.value); setError(null); }} onBlur={() => url && setTouched(true)}
          />
          {shown
            ? <p id="market-url-error" role="alert" className="text-tone-danger-fg">{shown}</p>
            : <p id="market-url-hint">We fetch its name, agent count and signing key for you to review. Nothing is added yet.</p>}
        </form>
      )}
    />
  );
}

/** "Add market" button with its dialog. */
export function AddMarketButton({ etag, onNotice, onReload, variant = "outline" }: Pick<Props, "etag" | "onNotice" | "onReload"> & { variant?: "outline" | "default" }) {
  const [open, setOpen] = useState(false);
  return (
    <>
      <Button variant={variant} onClick={() => setOpen(true)}><Plus aria-hidden />Add a market</Button>
      <AddMarketDialog open={open} etag={etag} onClose={() => setOpen(false)} onNotice={onNotice} onReload={onReload} />
    </>
  );
}
