import { useState } from "react";
import type { MarketView } from "../../server/market.types.ts";
import { Button } from "@/components/ui/button.tsx";
import { Input } from "@/components/ui/input.tsx";
import type { Notice } from "@/lib/agent.write.ts";
import { toFailure } from "@/lib/agent.write.ts";
import { clearToken, saveToken } from "@/lib/market.publish.ts";

interface Props { market: MarketView; write: boolean; onNotice: (n: Notice) => void; onReload: () => void }

/** One market's publish token: set or not, its last four characters and handle (hidden in privacy mode); save checks it on the market. */
export function MarketTokenField({ market: m, write, onNotice, onReload }: Props) {
  const [value, setValue] = useState("");
  const [busy, setBusy] = useState(false);
  const run = async (work: () => Promise<unknown>, done: string) => {
    setBusy(true);
    try {
      await work();
      setValue("");
      onNotice({ tone: "success", text: done });
    } catch (err) {
      onNotice({ tone: "danger", text: toFailure(err).text });
    } finally {
      setBusy(false);
      onReload();
    }
  };
  const t = m.token;
  const state = t.set ? `Saved${t.handle ? ` for @${t.handle}` : ""}${t.last4 ? ` (…${t.last4})` : ""}` : "Not set";
  return (
    <div className="flex flex-col gap-2">
      <p className="text-xs text-muted-foreground">Publish token: <span className="font-medium text-foreground">{state}</span>. Create one with the publish scope in the market's Settings › Tokens.</p>
      {write && (
        <form className="flex flex-wrap gap-2" onSubmit={(e) => { e.preventDefault(); if (value.trim()) void run(() => saveToken(m.url, value), `Publish token saved for ${m.name}.`); }}>
          <Input type="password" autoComplete="off" aria-label={`Publish token for ${m.name}`} placeholder={t.set ? "Replace token" : "Paste token"} value={value} onChange={(e) => setValue(e.target.value)} className="min-w-0 flex-1" />
          <Button type="submit" size="sm" disabled={busy || !value.trim()}>Save</Button>
          {t.set && <Button type="button" size="sm" variant="outline" disabled={busy} onClick={() => void run(() => clearToken(m.url), `Publish token removed for ${m.name}.`)}>Remove</Button>}
        </form>
      )}
    </div>
  );
}
