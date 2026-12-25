import { useState } from "react";
import type { MarketView } from "../../server/market.types.ts";
import { Button } from "@/components/ui/button.tsx";
import { Input } from "@/components/ui/input.tsx";
import type { Notice } from "@/lib/agent.write.ts";
import { toFailure } from "@/lib/agent.write.ts";
import { clearToken, saveToken } from "@/lib/market.publish.ts";
import { SAY } from "@/lib/market.hire.words.ts";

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
  const say = SAY();
  const state = t.set ? say.tokenSaved(t.handle ?? undefined, t.last4 ?? undefined) : say.notSet;
  return (
    <div className="flex flex-col gap-2">
      <p className="text-xs text-muted-foreground">{say.publishToken} <span className="font-medium text-foreground">{state}</span>. {say.tokenWhere}</p>
      {write && (
        <form className="flex flex-wrap gap-2" onSubmit={(e) => { e.preventDefault(); if (value.trim()) void run(() => saveToken(m.url, value), say.tokenStored(m.name)); }}>
          <Input type="password" autoComplete="off" aria-label={say.tokenFor(m.name)} placeholder={t.set ? say.replaceToken : say.pasteToken} value={value} onChange={(e) => setValue(e.target.value)} className="min-w-0 flex-1" />
          <Button type="submit" size="sm" disabled={busy || !value.trim()}>{say.save}</Button>
          {t.set && <Button type="button" size="sm" variant="outline" disabled={busy} onClick={() => void run(() => clearToken(m.url), say.tokenRemoved(m.name))}>{say.remove}</Button>}
        </form>
      )}
    </div>
  );
}
