/** How much a helper's prompt and brief must spell out for its model. */
export type Care = "steps" | "checks" | "none";

/** haiku needs fixed steps, opus and fable need none; every other model (sonnet, a full id, "inherit", unknown) gets the checks. */
export function careOf(model: string): Care {
  const family = /\b(haiku|opus|fable)\b/i.exec(model)?.[1]?.toLowerCase();
  return family === "haiku" ? "steps" : family ? "none" : "checks";
}
