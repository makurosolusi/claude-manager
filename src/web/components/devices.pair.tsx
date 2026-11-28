import { useState } from "react";
import { Button } from "@/components/ui/button.tsx";
import { sendJson } from "@/lib/api.write.ts";

const PAIR_CODE_PATH = "/api/devices/pair-code";
const LOOPBACK = new Set(["localhost", "127.0.0.1", "[::1]", "::1"]);

/** True when this page was opened on the laptop itself (the only place the server issues pair codes). */
export const isLoopbackHost = (hostname: string): boolean => LOOPBACK.has(hostname);

interface PairCode { code: string; expiresAt: string; url: string }

/** Pair a phone: loopback only. Shows the one-time code in large mono plus the URL the phone opens. */
export function PairPhone({ loopback }: { loopback: boolean }) {
  const [pair, setPair] = useState<PairCode | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  if (!loopback) return <p className="text-sm text-muted-foreground">Pair from the laptop. New devices can only be paired from the machine running the dashboard.</p>;

  const make = async () => {
    setBusy(true);
    setError(null);
    try {
      setPair(await sendJson<PairCode>("POST", PAIR_CODE_PATH, {}, "*"));
    } catch (err) {
      setError(`Couldn't create a pair code. ${(err as Error).message}`);
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="flex flex-col gap-3">
      <Button type="button" variant="outline" disabled={busy} onClick={() => void make()} className="min-h-11 w-full sm:min-h-0 sm:w-auto sm:self-start">
        {busy ? "Working…" : pair ? "New pair code" : "Pair a phone"}
      </Button>
      {error && <p role="alert" className="text-sm text-tone-danger-fg">{error}</p>}
      {pair && (
        <div className="flex flex-col gap-2 rounded-md border bg-background p-3">
          <p className="text-xs text-muted-foreground">Open this address on the phone, or type the code there. Single use, expires in a few minutes.</p>
          <p aria-label="Pair code" className="font-mono text-3xl font-semibold tracking-[0.2em]">{pair.code}</p>
          <p className="break-all font-mono text-xs text-muted-foreground">{pair.url}</p>
        </div>
      )}
    </div>
  );
}
