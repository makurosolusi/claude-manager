import { personName } from "../../host/manager.people.ts";
import type { ManagerRow } from "../../server/managers.types.ts";
import { managerPersona } from "./bot.persona.ts";
import { CENTRAL_NAME, isCentralRow } from "./central.ts";

/** The name a manager is called everywhere (sidebar chat line, Home, the working menu): Central is always "Central"; else its call name, else `fallback` (default: its persona's nickname) for a record without one. */
export const callNameOf = (m: Pick<ManagerRow, "callName" | "agent"> & { central?: true }, fallback: string = managerPersona(m.agent || "manager").nickname): string =>
  isCentralRow(m) ? CENTRAL_NAME : personName(m.callName?.trim() ?? "") || fallback;
