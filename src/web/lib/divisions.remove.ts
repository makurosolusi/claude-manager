// Removing members from a division: the confirm and the write. Apart from divisions.team.ts, which the opening page imports.
import type { DivisionView } from "../../server/divisions.types.ts";
import { changeRoster, type DivisionWrite } from "./divisions.client.ts";
import { agentsText } from "./divisions.text.ts";
import { DIV_SAY } from "./divisions.words.ts";

/** Title, body and button of the confirm before removing `names` from the division. */
export function removeConfirm(names: readonly string[], division: string): { title: string; body: string; confirm: string } {
  const who = names.length === 1 ? names[0]! : agentsText(names.length);
  const say = DIV_SAY();
  return {
    title: say.removeTitle(who, division),
    body: say.removeBody(names.length),
    confirm: names.length === 1 ? say.remove : say.removeAgents(names.length),
  };
}

/** Removes `names` from the division; the success notice carries Undo, which puts them back. */
export function removeMembers(onWrite: DivisionWrite, d: Pick<DivisionView, "id" | "name">, names: readonly string[]): Promise<boolean> {
  const who = names.length === 1 ? names[0]! : agentsText(names.length);
  return onWrite((etag) => changeRoster(d.id, { unassign: [...names] }, etag), () => ({
    tone: "success", text: DIV_SAY().removed(who, d.name),
    undo: () => void onWrite((etag) => changeRoster(d.id, { assign: [...names] }, etag), () => ({ tone: "success", text: DIV_SAY().backOn(who, names.length, d.name) })),
  }));
}
