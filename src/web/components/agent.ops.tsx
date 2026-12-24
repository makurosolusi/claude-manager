import { useRef, useState, type ReactNode } from "react";
import type { AgentDetail, AgentRow, AgentWriteResult } from "../../server/agents.types.ts";
import type { DivisionView } from "../../server/divisions.types.ts";
import { AgentDivisionDialog, type RosterChange } from "@/components/agent.division.dialog.tsx";
import { ConfirmDialog } from "@/components/confirm.dialog.tsx";
import { runExport } from "@/lib/agentfile.client.ts";
import { fromDetail, toInput } from "@/lib/agent.form.ts";
import { holdNotice, toFailure, type Notice } from "@/lib/agent.write.ts";
import { copyName, needsTypedConfirm, removeKind, type MarketByName } from "@/lib/agents.facets.ts";
import { getJson } from "@/lib/api.client.ts";
import { sendJson } from "@/lib/api.write.ts";
import { changeRoster } from "@/lib/divisions.client.ts";
import { plural } from "@/lib/format.ts";
import { words } from "../../lang/lang.ts";

const SAY = words(
  {
    agents: (n: number) => plural(n, "agent"),
    added: (who: string, to: string) => `Added ${who} to ${to}`, removedFrom: (who: string, from: string) => `Removed ${who} from ${from}`,
    reloaded: (why: string) => `${why} Reloaded the latest version; try again.`,
    turnedOn: (who: string) => `Turned on ${who}.`, turnedOff: (who: string) => `Turned off ${who}.`,
    duplicated: (from: string, as: string) => `Duplicated ${from} as ${as}.`, undone: "Undone.",
    removed: (who: string) => `Removed ${who} from your team and every division.`,
    fireTitle: (name: string) => `Fire ${name}?`, removeTitle: (name: string) => `Remove ${name}?`, removeManyTitle: (n: number) => `Remove ${plural(n, "agent")}?`,
    fire: "Fire", remove: "Remove",
    takesOut: (n: number) => `Takes ${n === 1 ? "it" : "them"} out of your team and every division roster and deletes the installed agent file${n === 1 ? "" : "s"}.`,
    hiredBack: "Hired agents come back only by hiring them again.",
    editedBackup: (names: string) => `You edited ${names} after hiring; a backup of your copy is saved first.`,
    cantRemove: (n: number) => `${plural(n, "agent")} can't be removed here (presets turn off instead; built-ins and plugin agents belong to someone else) and stay.`,
    offTitle: (n: number) => `Turn off ${plural(n, "agent")}?`, off: "Turn off",
    offBody: "Managers stop handing them work; their settings stay and you can turn them on again.",
    cantOff: (n: number) => `${plural(n, "agent")} can't be turned off (already off, or not a claude-manager preset) and stay as they are.`,
  },
  {
    agents: (n) => `${n} agent`,
    added: (who, to) => `${who} ditambahkan ke ${to}`, removedFrom: (who, from) => `${who} dikeluarkan dari ${from}`,
    reloaded: (why) => `${why} Versi terbaru sudah dimuat; coba lagi.`,
    turnedOn: (who) => `${who} dinyalakan.`, turnedOff: (who) => `${who} dimatikan.`,
    duplicated: (from, as) => `${from} diduplikat menjadi ${as}.`, undone: "Dibatalkan.",
    removed: (who) => `${who} dikeluarkan dari tim Anda dan semua divisi.`,
    fireTitle: (name) => `Berhentikan ${name}?`, removeTitle: (name) => `Hapus ${name}?`, removeManyTitle: (n) => `Hapus ${n} agent?`,
    fire: "Berhentikan", remove: "Hapus",
    takesOut: (n) => `Mengeluarkan ${n === 1 ? "agent ini" : "semua agent ini"} dari tim Anda dan daftar semua divisi, serta menghapus file agent yang terpasang.`,
    hiredBack: "Agent rekrutan hanya bisa kembali kalau direkrut lagi.",
    editedBackup: (names) => `Anda mengubah ${names} setelah merekrutnya; cadangan salinan Anda disimpan dulu.`,
    cantRemove: (n) => `${n} agent tidak bisa dihapus di sini (preset hanya bisa dimatikan; agent bawaan dan plugin milik pihak lain) dan tetap ada.`,
    offTitle: (n) => `Matikan ${n} agent?`, off: "Matikan",
    offBody: "Manager berhenti memberi mereka tugas; pengaturannya tetap ada dan bisa Anda nyalakan lagi.",
    cantOff: (n) => `${n} agent tidak bisa dimatikan (sudah mati, atau bukan preset claude-manager) dan tetap seperti sekarang.`,
  },
);

type Row = Pick<AgentRow, "name" | "kind" | "status" | "hired_from">;
const enc = encodeURIComponent;

/** Actions on one agent or a selection, shared by the card menu, the bulk bar and the agent page. */
export interface AgentOps {
  setEnabled: (rows: readonly Row[], enabled: boolean) => void;
  duplicate: (row: Row) => void;
  askRemove: (rows: readonly Row[]) => void;
  askDisable: (rows: readonly Row[]) => void;
  askDivisions: (names: readonly string[]) => void;
  /** Saves the agent as `<name>.agent`: the Save panel in the app, a download in a browser. */
  exportAgent: (row: Row) => void;
  /** Applies roster changes now (a chip's remove), with Undo. */
  applyRoster: (changes: RosterChange[], divisions: readonly Pick<DivisionView, "id" | "name">[]) => void;
}

interface Opts {
  /** Latest config etag (agents, divisions and market writes share it). */
  etag: string | undefined;
  /** Names in use, so a duplicate gets a free one. */
  taken: ReadonlySet<string>;
  market: MarketByName;
  onNotice: (n: Notice) => void;
  onReload: () => void;
  /** Called after agents were removed (the agent page leaves for the list). */
  onRemoved?: (n: Notice) => void;
}

/** Undo of a roster change: the same divisions, assign and unassign swapped. */
export const undoOf = (changes: readonly RosterChange[]): RosterChange[] => changes.map((c) => ({ id: c.id, assign: c.unassign, unassign: c.assign }));

/** "Added coder to Frontend · removed it from Docs." */
export function rosterText(changes: readonly RosterChange[], divisions: readonly Pick<DivisionView, "id" | "name">[]): string {
  const name = (id: string) => divisions.find((d) => d.id === id)?.name ?? id;
  const t = SAY();
  const part = (say: (who: string, where: string) => string, pick: (c: RosterChange) => string[]) => {
    const hits = changes.filter((c) => pick(c).length);
    if (!hits.length) return null;
    const who = [...new Set(hits.flatMap(pick))];
    return say(who.length === 1 ? who[0]! : t.agents(who.length), hits.map((c) => name(c.id)).join(", "));
  };
  return [part(t.added, (c) => c.assign), part(t.removedFrom, (c) => c.unassign)].filter(Boolean).join(" · ") + ".";
}

/** The ops plus the dialogs they open; render `dialogs` once on the page. */
export function useAgentOps({ etag, taken, market, onNotice, onReload, onRemoved }: Opts): { ops: AgentOps; dialogs: ReactNode } {
  const latest = useRef<string | undefined>(etag);
  // A write answers with the new etag; a prop that moved since (a refetch) wins over it.
  const seen = useRef(etag);
  if (etag !== seen.current) { seen.current = etag; latest.current = etag; }
  const [divisionsFor, setDivisionsFor] = useState<readonly string[]>([]);
  const [removing, setRemoving] = useState<readonly Row[]>([]);
  const [disabling, setDisabling] = useState<readonly Row[]>([]);
  const [busy, setBusy] = useState(false);

  const fail = (err: unknown) => {
    const f = toFailure(err);
    onNotice({ tone: "danger", text: f.reload ? SAY().reloaded(f.text) : f.text });
    onReload();
  };
  /** Runs writes one after another, each with the etag the previous one returned. */
  async function chain<T extends { etag: string }>(steps: ((etag: string) => Promise<T>)[], start = latest.current): Promise<void> {
    let tag = start ?? "";
    for (const step of steps) tag = (await step(tag)).etag;
    latest.current = tag;
  }

  async function setEnabled(rows: readonly Row[], enabled: boolean) {
    const presets = rows.filter((r) => r.kind === "preset" && (r.status === "enabled") !== enabled);
    if (!presets.length) return;
    try {
      await chain(presets.map((r) => (tag: string) => sendJson<AgentWriteResult>("PATCH", `/api/agents/${enc(r.name)}`, { enabled }, tag)));
      const who = presets.length === 1 ? presets[0]!.name : SAY().agents(presets.length);
      onNotice({ tone: "success", text: enabled ? SAY().turnedOn(who) : SAY().turnedOff(who), live: true, undo: () => void setEnabled(presets.map((r) => ({ ...r, status: enabled ? "enabled" : "disabled" })), !enabled) });
    } catch (err) {
      fail(err);
      return;
    }
    onReload();
  }

  async function duplicate(row: Row) {
    try {
      const detail = await getJson<AgentDetail>(`/api/agents/${enc(row.name)}`);
      const name = copyName(row.name, taken);
      // Presets carry a persona tied to their name; the copy starts as your own agent with the same text, model, tools and face.
      await chain([(tag) => sendJson<AgentWriteResult>("POST", "/api/agents", toInput({ ...fromDetail(detail), name }), tag)]);
      onNotice({ tone: "success", text: SAY().duplicated(row.name, name), live: true, undo: () => void remove([{ name, kind: "custom", status: "enabled" }], true) });
    } catch (err) {
      fail(err);
      return;
    }
    onReload();
  }

  async function remove(rows: readonly Row[], quiet = false) {
    const doable = rows.filter((r) => removeKind(r));
    setBusy(true);
    try {
      await chain(doable.map((r) => (tag: string) => removeKind(r) === "fire"
        ? sendJson<{ etag: string }>("POST", "/api/market/fire", { name: r.name, force: !!market.get(r.name)?.edited }, tag)
        : sendJson<{ etag: string }>("DELETE", `/api/agents/${enc(r.name)}`, undefined, tag)));
      const n: Notice = { tone: "success", text: quiet ? SAY().undone : SAY().removed(doable.length === 1 ? doable[0]!.name : SAY().agents(doable.length)), live: true };
      if (onRemoved && !quiet) onRemoved(n);
      else onNotice(n);
    } catch (err) {
      fail(err);
    } finally {
      setBusy(false);
      setRemoving([]);
    }
    onReload();
  }

  async function saveDivisions(changes: RosterChange[], divisions: readonly Pick<DivisionView, "id" | "name">[], tag?: string) {
    try {
      await chain(changes.map((c) => (t: string) => changeRoster(c.id, { assign: c.assign, unassign: c.unassign }, t)), tag);
      setDivisionsFor([]);
      onNotice({ tone: "success", text: rosterText(changes, divisions), live: true, undo: () => void undoDivisions(undoOf(changes)) });
    } catch (err) {
      setDivisionsFor([]);
      fail(err);
      return;
    }
    onReload();
  }
  async function undoDivisions(changes: RosterChange[]) {
    try {
      await chain(changes.map((c) => (t: string) => changeRoster(c.id, { assign: c.assign, unassign: c.unassign }, t)));
      onNotice({ tone: "info", text: SAY().undone });
    } catch (err) {
      fail(err);
      return;
    }
    onReload();
  }

  const removable = removing.filter((r) => removeKind(r));
  const hired = removable.some(needsTypedConfirm);
  const typed = !hired ? undefined : removable.length === 1 ? removable[0]!.name : `remove ${removable.length}`;
  const fires = removable.filter((r) => removeKind(r) === "fire");
  const edited = fires.filter((r) => market.get(r.name)?.edited);
  const skipped = removing.length - removable.length;
  const offable = disabling.filter((r) => r.kind === "preset" && r.status === "enabled");

  const t = SAY();

  const dialogs = (
    <>
      <AgentDivisionDialog names={divisionsFor} onCancel={() => setDivisionsFor([])} onSave={saveDivisions} />
      <ConfirmDialog open={removing.length > 0} destructive busy={busy} typed={typed}
        title={removable.length === 1 ? (fires.length ? t.fireTitle : t.removeTitle)(removable[0]!.name) : t.removeManyTitle(removable.length)}
        confirmLabel={fires.length && removable.length === 1 ? t.fire : t.remove} onCancel={() => setRemoving([])} onConfirm={() => void remove(removing)}
        body={<div className="flex flex-col gap-2">
          <p>{t.takesOut(removable.length)}</p>
          {removable.length > 1 && <p className="break-words text-foreground">{removable.map((r) => r.name).join(", ")}</p>}
          {hired && <p>{t.hiredBack}</p>}
          {edited.length > 0 && <p>{t.editedBackup(edited.map((r) => r.name).join(", "))}</p>}
          {skipped > 0 && <p>{t.cantRemove(skipped)}</p>}
        </div>} />
      <ConfirmDialog open={disabling.length > 0} busy={busy} title={t.offTitle(offable.length)} confirmLabel={t.off}
        onCancel={() => setDisabling([])} onConfirm={() => { setDisabling([]); void setEnabled(offable, false); }}
        body={<div className="flex flex-col gap-2">
          <p>{t.offBody}</p>
          {offable.length > 0 && <p className="break-words text-foreground">{offable.map((r) => r.name).join(", ")}</p>}
          {disabling.length > offable.length && <p>{t.cantOff(disabling.length - offable.length)}</p>}
        </div>} />
    </>
  );
  const ops: AgentOps = {
    setEnabled: (rows, on) => void setEnabled(rows, on),
    duplicate: (row) => void duplicate(row),
    askRemove: (rows) => setRemoving(rows),
    askDisable: (rows) => setDisabling(rows),
    askDivisions: (names) => setDivisionsFor(names),
    exportAgent: (row) => void runExport(row.name, onNotice),
    applyRoster: (changes, divisions) => void saveDivisions(changes, divisions),
  };
  return { ops, dialogs };
}

/** Leaves the agent page for the list, carrying the notice. */
export const backToList = (n: Notice): void => { holdNotice(n, "/agents"); location.hash = "#/agents"; };
