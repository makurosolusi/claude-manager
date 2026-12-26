// Show, close and force close an app: one flow for the Memory list and the suggestions.
import { useState } from "react";
import type { AppQuitTarget, AppRow } from "../../server/machine.types.ts";
import { closeApp } from "./machine.apps.ts";
import { MEMORY_SAY } from "./machine.memory.words.ts";
import { SMART_SAY } from "./machine.smart.words.ts";
import { machineError } from "./machine.ts";
import { MACHINE_SAY } from "./machine.words.ts";

export interface AppNotice { tone: "success" | "danger" | "warning"; text: string }

/** `dialog` is spread into a ConfirmDialog; `ignored` holds the apps (by asn) that ignored a close, so Force quit is offered. */
export function useAppClose(onChanged?: () => void) {
  const [ask, setAsk] = useState<{ app: AppRow; force: boolean } | null>(null);
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState<AppNotice | null>(null);
  const [ignored, setIgnored] = useState<ReadonlySet<string>>(new Set());
  const t = MACHINE_SAY();
  const m = MEMORY_SAY();
  const name = ask?.app.name ?? "";

  async function run(a: AppRow, mode: AppQuitTarget["mode"]) {
    setBusy(true);
    try {
      const r = await closeApp(a, mode);
      setIgnored((s) => {
        const next = new Set(s);
        if (r.outcome === "still-running") next.add(a.asn);
        else next.delete(a.asn);
        return next;
      });
      setNotice({ tone: r.outcome === "refused" || r.outcome === "still-running" ? "warning" : "success", text: r.message });
    } catch (e) {
      setNotice({ tone: "danger", text: `${a.name}: ${machineError(e)}` });
    } finally {
      setBusy(false);
      setAsk(null);
      onChanged?.();
    }
  }

  return {
    busy, ignored, notice,
    dismissNotice: () => setNotice(null),
    show: (a: AppRow) => void run(a, "show"),
    askClose: (a: AppRow) => setAsk({ app: a, force: false }),
    askForce: (a: AppRow) => setAsk({ app: a, force: true }),
    dialog: {
      open: ask !== null,
      destructive: true,
      busy,
      title: ask?.force ? `${t.forceName(name)}?` : m.closeAsk(name),
      body: ask?.force ? t.forceWarning : m.closeWarning,
      confirmLabel: ask?.force ? t.forceQuit : SMART_SAY().close,
      onConfirm: () => { if (ask) void run(ask.app, ask.force ? "force" : "quit"); },
      onCancel: () => setAsk(null),
    },
  };
}
