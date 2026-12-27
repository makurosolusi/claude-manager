import { useState, type ReactNode } from "react";
import { ArrowUpCircle, Flame, UserPlus } from "lucide-react";
import type { UpdateAction, UpdatePreview } from "../../market/market.update.ts";
import { ConfirmDialog } from "@/components/confirm.dialog.tsx";
import { codeBlocked } from "@/components/market.code.consent.tsx";
import { FireBody, MarketUpdateBody } from "@/components/market.hire.dialog.tsx";
import { HireDialog, type Hired, type HireTarget } from "@/components/market.hire.flow.tsx";
import { Button } from "@/components/ui/button.tsx";
import type { Notice } from "@/lib/agent.write.ts";
import { toFailure } from "@/lib/agent.write.ts";
import { sendJson } from "@/lib/api.write.ts";
import { MARKET_API } from "@/lib/market.view.ts";
import { SAY } from "@/lib/market.hire.words.ts";

interface ChangeProps {
  /** Local name and whether the market has a newer version. */
  installed: { name: string; update: boolean };
  edited: boolean;
  etag: string;
  onNotice: (n: Notice) => void;
  onReload: () => void;
}

/** Update and Fire of one hired agent: `openUpdate` fetches the preview, `openFire` asks; `dialog` must be rendered by the caller. */
export function useMarketChange({ installed, edited, etag, onNotice, onReload }: ChangeProps) {
  const [dialog, setDialog] = useState<{ kind: "update"; preview: UpdatePreview; downgrade: boolean } | { kind: "fire" } | null>(null);
  const [busy, setBusy] = useState(false);
  const [action, setAction] = useState<UpdateAction | null>(null);
  const [accept, setAccept] = useState(false);
  const [codeOk, setCodeOk] = useState(false);
  const [olderOk, setOlderOk] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const close = () => { setDialog(null); setAction(null); setAccept(false); setCodeOk(false); setOlderOk(false); setError(null); };
  const fail = (err: unknown) => { const f = toFailure(err); onNotice({ tone: "danger", text: f.text }); if (f.reload) onReload(); close(); };

  async function openUpdate() {
    setBusy(true);
    try {
      // The dry run allows an older target so the dialog can show it; applying it still needs the explicit tick.
      const r = await sendJson<{ preview: UpdatePreview; downgrade: boolean }>("POST", `${MARKET_API}/update`, { name: installed.name, dryRun: true, allowDowngrade: true }, etag);
      setDialog({ kind: "update", preview: r.preview, downgrade: r.downgrade });
    } catch (err) {
      fail(err);
    } finally {
      setBusy(false);
    }
  }

  async function confirm() {
    if (!dialog) return;
    if (dialog.kind === "update") {
      if (dialog.preview.edited && !action) return setError(SAY().chooseEdit);
      if (dialog.preview.toolsAdded.length > 0 && !accept) return setError(SAY().tickTools);
      if (dialog.preview.codeConsent && !codeOk) return setError(SAY().tickCode);
      if (dialog.downgrade && !olderOk) return setError(SAY().tickOlder);
    }
    setBusy(true);
    try {
      if (dialog.kind === "update") {
        const r = await sendJson<{ skill_backup?: string }>("POST", `${MARKET_API}/update`, { name: installed.name, version: dialog.preview.to, ...(action ? { action } : {}), acceptNewTools: accept, ...(dialog.preview.codeConsent ? { acceptCodeChange: codeOk } : {}), ...(dialog.downgrade ? { allowDowngrade: olderOk } : {}) }, etag);
        onNotice({ tone: "success", text: SAY().updated(installed.name, dialog.preview.to, r?.skill_backup), live: true });
      } else {
        await sendJson("POST", `${MARKET_API}/fire`, { name: installed.name, force: edited }, etag);
        onNotice({ tone: "success", text: SAY().fired(installed.name), live: true });
      }
      close();
      onReload();
    } catch (err) {
      fail(err);
    } finally {
      setBusy(false);
    }
  }

  const element: ReactNode = (
    <ConfirmDialog
      open={!!dialog} busy={busy} destructive={dialog?.kind === "fire"}
      title={dialog?.kind === "update" ? SAY().updateTitle(installed.name) : SAY().fireTitle(installed.name)}
      confirmDisabled={dialog?.kind === "update" && (codeBlocked(!!dialog.preview.codeConsent, codeOk) || (dialog.downgrade && !olderOk))}
      confirmLabel={dialog?.kind === "update" ? SAY().applyUpdate : edited ? SAY().fireBackup : SAY().fire}
      onCancel={close} onConfirm={() => void confirm()}
      body={dialog?.kind === "update" ? (
        <>
          {dialog.downgrade && (
            <label className="mb-3 flex min-h-11 items-center gap-2 rounded-md bg-tone-danger-bg p-2 text-tone-danger-fg">
              <input type="checkbox" checked={olderOk} onChange={(e) => setOlderOk(e.target.checked)} />{SAY().older(dialog.preview.to, dialog.preview.from)}
            </label>
          )}
          <MarketUpdateBody preview={dialog.preview} action={action} onAction={setAction} accept={accept} onAccept={setAccept} codeOk={codeOk} onCodeOk={setCodeOk} error={error} />
        </>)
        : dialog ? <FireBody edited={edited} /> : null}
    />
  );
  // With the dialog open the change is being applied; before it, the preview is being fetched.
  const act = busy && (dialog ? "tool" as const : "look" as const);
  return { busy, act, openUpdate: () => void openUpdate(), openFire: () => setDialog({ kind: "fire" }), dialog: element };
}

function ChangeButtons(p: ChangeProps) {
  const c = useMarketChange(p);
  return (
    <>
      {p.installed.update && <Button busy={c.act} disabled={c.busy} onClick={c.openUpdate}><ArrowUpCircle aria-hidden />{c.busy ? SAY().checking : SAY().update}</Button>}
      <Button variant="outline" disabled={c.busy} onClick={c.openFire}><Flame aria-hidden />{SAY().fire}</Button>
      {c.dialog}
    </>
  );
}

interface Props {
  /** `author/slug` on the market. */
  id: string;
  market: string;
  /** Local name once hired. */
  installed: { name: string; update: boolean } | null;
  edited: boolean;
  /** When set, Hire is disabled and this reason is shown (the market revoked what Hire would copy). */
  blockedReason?: string | null;
  etag: string;
  onNotice: (n: Notice) => void;
  onReload: () => void;
  onHired?: (h: Hired) => void;
}

/** Hire, or Update / Fire once hired: preview first, then the owner confirms. Hidden in read-only mode by the caller. */
export function MarketActions({ id, market, installed, edited, blockedReason, etag, onNotice, onReload, onHired }: Props) {
  const [target, setTarget] = useState<HireTarget | null>(null);
  if (installed) return <ChangeButtons installed={installed} edited={edited} etag={etag} onNotice={onNotice} onReload={onReload} />;
  return (
    <>
      <Button size="lg" disabled={!!target || !!blockedReason} aria-describedby={blockedReason ? "hire-blocked" : undefined} onClick={() => setTarget({ market, id })}>
        <UserPlus aria-hidden />{target ? SAY().checking : SAY().hire}
      </Button>
      {blockedReason && <p id="hire-blocked" className="basis-full text-sm text-tone-danger-fg">{blockedReason}</p>}
      <HireDialog target={target} etag={etag} onClose={() => setTarget(null)} onHired={(h) => onHired?.(h)} onNotice={onNotice} onReload={onReload} />
    </>
  );
}
