import type { NeedItem } from "../../needs/needs.types.ts";
import { VERB } from "@/lib/approval.codes.ts";
import { actionWords } from "@/lib/approval.sentence.ts";
import { needRow, type NeedButton, type RowInputs } from "@/lib/overview.suggest.ts";

// A tool approval as a card on the Workspace board shows it: the same sentence, warning and buttons as the "Needs you" row
// (overview.suggest.ts), so both answer it the same way. Nothing for an item whose approval is not read yet, nor for a
// question, a plan or a policy change: those are decided where their whole text can be read.

export interface BoardAsk { title: string; /** Allowing it deletes something. */ deletes: boolean;/** The command, file or address it is about, whole. */ command: string; /** Everything asked, when there is more than `command`. */ details: string; shown?: boolean; warning?: string; buttons: NeedButton[] }

const SUBJECT = ["command", "file_path", "notebook_path", "path", "url"];

export function boardAsk(need: NeedItem, inbox: Pick<RowInputs, "approvals" | "requests">): BoardAsk | null {
  if (need.kind !== "approval") return null;
  const row = needRow(need, { ...inbox, chats: [], taskHref: () => "" });
  if (!row.title || row.details === undefined || !row.buttons.length) return null;
  const approval = inbox.approvals.find((a) => need.keys.includes(`approval:${a.id}`));
  const input = approval?.input ?? {};
  const subject = SUBJECT.map((k) => input[k]).find((v): v is string => typeof v === "string" && v.trim() !== "");
  return { title: row.title, deletes: !!approval && actionWords(approval).verb === VERB.delete, command: subject ?? row.details, details: subject && subject !== row.details ? row.details : "", shown: row.shown, warning: row.warning, buttons: row.buttons };
}
