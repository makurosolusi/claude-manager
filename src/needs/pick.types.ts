// A choice with pictures: the line `owner_question` returns when the options have one picture each.
// Shared by the host, the MCP server, the transcript reader and the page, so it imports nothing.

export const PICK_TOOL = "mcp__cm__owner_question";
/** Key only such a result has; its value is the question's number. */
export const PICK_MARK = "cmPick";

export interface PickOption { label: string; file: string }

/** File name prefix of a set whose pictures are all taller than wide: the page knows the shape before any picture loads. */
export const PICK_TALL = "pick-tall";
export const isTall = (file: string): boolean => file.slice(Math.max(file.lastIndexOf("/"), file.lastIndexOf("\\")) + 1).startsWith(`${PICK_TALL}-`);

export interface PickLine {
  cmPick: number;
  question: string;
  options: PickOption[];
  recommend?: string;
  /** For the manager only; the card ignores it. */
  note: string;
}

const isOption = (v: unknown): v is PickOption => !!v && typeof (v as PickOption).label === "string" && typeof (v as PickOption).file === "string";

/** The choice a result line holds, or null for any other text (an error message, a cut line). */
export function parsePick(text: string | undefined): PickLine | null {
  if (!text?.startsWith(`{"${PICK_MARK}":`)) return null;
  let v: Partial<PickLine>;
  try {
    v = JSON.parse(text) as Partial<PickLine>;
  } catch {
    return null; // a cut or edited line is no choice; the step row still shows the text
  }
  return Number.isInteger(v.cmPick) && typeof v.question === "string" && Array.isArray(v.options) && v.options.length >= 2 && v.options.every(isOption)
    && (v.recommend === undefined || typeof v.recommend === "string") ? (v as PickLine) : null;
}
