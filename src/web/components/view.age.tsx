import { useEffect, useState } from "react";
import { lastHeard, LATE_MS, lateSince } from "@/lib/api.store.ts";
import { isOffline } from "@/lib/install.app.ts";
import { Z } from "@/lib/layers.ts";
import { clockAt } from "@/lib/workspace.dock.read.ts";
import { words } from "../../lang/lang.ts";

const SAY = words({ asOf: (at: string) => `as of ${at}` }, { asOf: (at) => `per ${at}` });

/** Says how old the page is, only when that matters: the service is off, or old data on screen waits too long for its read. */
export function ViewAge({ error }: { error: Error | undefined }) {
  const [, look] = useState(0);
  useEffect(() => {
    const timer = setInterval(() => look((n) => n + 1), LATE_MS);
    return () => clearInterval(timer);
  }, []);
  const at = isOffline(error) ? lastHeard() : lateSince();
  if (!at) return null;
  return <p role="status" className={`fixed bottom-[calc(0.5rem+var(--status-bar))] left-1/2 ${Z.overlay} -translate-x-1/2 rounded-md border bg-background px-2 py-1 text-xs text-muted-foreground`}>{SAY().asOf(clockAt(at))}</p>;
}
