import type { ManagerRow } from "../../server/managers.types.ts";
import { managerPersona } from "./bot.persona.ts";

/** The name a manager is called everywhere (sidebar chat line, Home, the working menu): its call name, else `fallback` (default: its persona's nickname) for a record without one. */
export const callNameOf = (m: Pick<ManagerRow, "callName" | "agent">, fallback: string = managerPersona(m.agent || "manager").nickname): string => m.callName?.trim() || fallback;
