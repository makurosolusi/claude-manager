import { DRIVE_OPS, DRIVE_PLAN_MAX, type DriveStep } from "../../host/drive.types.ts";
import { parseRef } from "./drive.target.ts";
import { splitSubmit } from "./drive.type.ts";

// T-857: a plan is up to DRIVE_PLAN_MAX drive ops the owner approves once. This file says each step in plain words for the
// confirmation card (never the text a step would type) and checks the steps again in the tab.

/** A ref as the owner reads it: `button:Save` is "Save", a spot id stays as it is. */
const what = (ref: string | undefined): string => (ref ? `"${parseRef(ref)?.label ?? ref}"` : "it");

/** One step in plain words, e.g. `Type 12 characters into "Search"`. */
export function stepText(s: DriveStep): string {
  switch (s.op) {
    case "look": return "Look at the page";
    case "go": return `Open the page ${s.path ?? ""}`.trim();
    case "point": return `Point at ${s.text ? `"${s.text}" in ` : ""}${s.cell ? `the ${s.cell.row} / ${s.cell.col} cell of ` : ""}${what(s.target)}`;
    case "scroll": return `Scroll ${s.dir ?? ""}`.trim();
    case "open": return `Open ${what(s.target)}`;
    case "click": return `Click ${what(s.target)}`;
    case "set": return `Set ${what(s.target)} to ${s.value === true ? "on" : s.value === false ? "off" : `"${String(s.value ?? "")}"`}`;
    case "type": {
      const { text, submit } = splitSubmit(typeof s.value === "string" ? s.value : "", s.submit);
      return `Type ${text.length} characters into ${what(s.target)}${submit ? " and press Enter" : ""}`;
    }
    case "key": return `Press ${s.key ?? "a key"}${s.target ? ` in ${what(s.target)}` : ""}`;
    case "back": return "Go back";
    case "undo": return "Undo the last change";
    case "plan": return "A plan inside a plan (not allowed)";
  }
}

/** Why these steps cannot run as a plan, or null. The host checks each step's fields; this is the tab's own floor. */
export function planProblem(steps: unknown): string | null {
  if (!Array.isArray(steps) || steps.length === 0 || steps.length > DRIVE_PLAN_MAX) return `steps must be a list of 1 to ${DRIVE_PLAN_MAX} ops`;
  for (const [i, s] of (steps as Partial<DriveStep & { steps: unknown }>[]).entries()) {
    if (!s || !DRIVE_OPS.includes(s.op as DriveStep["op"])) return `step ${i + 1}: op must be one of ${DRIVE_OPS.join(", ")}`;
    if (s.op === "plan" || s.steps !== undefined) return `step ${i + 1}: a plan step cannot be a plan`;
  }
  return null;
}
