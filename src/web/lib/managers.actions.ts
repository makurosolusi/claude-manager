import type { ManagerRecord } from "../../host/host.types.ts";
import type { HealthItem } from "../../server/managers.types.ts";
import { words } from "../../lang/lang.ts";
import { fmtInt } from "./format.ts";
import type { RowStatus, StatusKey } from "./managers.status.ts";

export type ActionId = "open" | "resume" | "restore" | "fresh" | "stop" | "rename" | "default" | "undefault" | "model" | "mode" | "forget";

export interface RowActions {
  /** The state's main action; the first menu item. */
  primary: ActionId;
  others: ActionId[];
  /** Destructive items, shown in their own menu section. */
  danger: ActionId[];
}

const LIVE: readonly StatusKey[] = ["starting", "working", "needs_you", "stuck"];
const CRASH: readonly StatusKey[] = ["crashed", "crash-loop"];

/**
 * Menu actions for a row by state (docs/ux.md): Open or Resume leads, Forget is always last and apart. A down row follows its health
 * warning's recovery (`warn`), so menu and row button agree: Restore only with a vault copy, else Start fresh.
 */
export function actionsFor(m: Pick<ManagerRecord, "pinned" | "exit">, s: Pick<RowStatus, "key">, warn?: Pick<HealthItem, "primaryAction">): RowActions {
  const pin: ActionId = m.pinned ? "undefault" : "default";
  if (s.key === "folder-missing") return { primary: "forget", others: [], danger: [] };
  if (LIVE.includes(s.key)) return { primary: "open", others: ["stop", "rename", pin, "model"], danger: ["forget"] };
  if (s.key === "idle") return { primary: "open", others: ["stop", "rename", pin, "model", "mode"], danger: ["forget"] };
  const how = warn?.primaryAction.verb === "recover" ? warn.primaryAction.args.how : undefined;
  const primary: ActionId = how === "vault" ? "restore" : how === "brain" || m.exit?.reason === "missing-transcript" ? "fresh" : "resume";
  if (s.key === "ended") return { primary, others: ["open"], danger: ["forget"] };
  const others: ActionId[] = ["open", "rename", pin, "model", "mode"];
  if (CRASH.includes(s.key) && primary !== "fresh") others.push("fresh");
  return { primary, others, danger: ["forget"] };
}

/** Stopping asks first when it would cut a turn or running workers short; an idle manager stops at once. */
export const stopNeedsConfirm = (m: Pick<ManagerRecord, "status">, workers: number): boolean =>
  workers > 0 || m.status === "working" || m.status === "starting";

const SAY = words(
  {
    open: "Open", resume: "Resume", restore: "Restore from backup", fresh: "Start fresh with project memory", stop: "Stop", rename: "Rename",
    default: "Make default", undefault: "Remove default", model: "Model", mode: "Switch mode", forget: "Forget",
    stopBody: (n: number) => (n > 0
      ? `The current turn ends and its ${n} running ${n === 1 ? "helper stops" : "helpers stop"}. You can resume it later.`
      : "The current turn ends. You can resume it later."),
    forgetTitle: "Forget this manager?",
    forgetBody: "Stops it if running and removes it from this list, along with its default-for-project setting and any temporary permissions it gave. Its conversation stays in Sessions, and its decisions and project memory are kept.",
    forgetLabel: "Forget manager", stopTitle: "Stop this manager?", stopLabel: "Stop manager",
  },
  {
    open: "Buka", resume: "Lanjutkan", restore: "Pulihkan dari cadangan", fresh: "Mulai baru dengan ingatan proyek", stop: "Hentikan", rename: "Ganti nama",
    default: "Jadikan bawaan", undefault: "Hapus dari bawaan", model: "Model", mode: "Ganti mode", forget: "Lupakan",
    stopBody: (n) => (n > 0
      ? `Giliran saat ini berakhir dan ${fmtInt(n)} pembantu yang berjalan ikut berhenti. Anda bisa melanjutkannya nanti.`
      : "Giliran saat ini berakhir. Anda bisa melanjutkannya nanti."),
    forgetTitle: "Lupakan manager ini?",
    forgetBody: "Menghentikannya bila sedang berjalan dan menghapusnya dari daftar ini, beserta pengaturan bawaan proyek dan izin sementara yang pernah diberikannya. Percakapannya tetap ada di Sesi, dan keputusan serta ingatan proyeknya disimpan.",
    forgetLabel: "Lupakan manager", stopTitle: "Hentikan manager ini?", stopLabel: "Hentikan manager",
  },
);

const actionLabel = (id: ActionId) => ({ get: () => SAY()[id], enumerable: true });
export const ACTION_LABEL: Readonly<Record<ActionId, string>> = Object.defineProperties({} as Record<ActionId, string>, {
  open: actionLabel("open"), resume: actionLabel("resume"), restore: actionLabel("restore"), fresh: actionLabel("fresh"), stop: actionLabel("stop"), rename: actionLabel("rename"),
  default: actionLabel("default"), undefault: actionLabel("undefault"), model: actionLabel("model"), mode: actionLabel("mode"), forget: actionLabel("forget"),
});

/** The words of the Forget and Stop confirms. */
export const confirmWords = () => SAY();
export const stopBody = (workers: number): string => SAY().stopBody(workers);
