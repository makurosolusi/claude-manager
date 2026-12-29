// What the stand-in for agent-browser answers to the steps of `browser qc`.
export interface StandIn {
  /** What each view finds. */
  hits: object[];
  href: string;
  title: string;
}

export const ok = (value: unknown) => ({ success: true, error: null, result: { result: JSON.stringify(value) } });
export const suspect = (path: string, name = "p", text = "Words", look = "") => ({ key: `${path}${look}`, path, name, text, start: text.replace(/\s+/g, ""), top: true });

export function answerStep([verb, arg]: string[], page: StandIn): object {
  if (verb === "console") return { success: true, result: { messages: [] } };
  if (verb === "errors") return { success: true, result: { errors: [] } };
  if (verb === "network") return { success: true, result: { requests: [] } };
  if (verb === "a11y") return { success: true, result: { violations: [], incomplete: [] } };
  if (verb === "get") return { success: true, result: { url: page.href } };
  if (verb !== "eval") return { success: true, result: { ok: true } };
  if (arg!.includes("devicePixelRatio,")) return ok({ began: 1, width: 1000, height: 700, scale: 2, dark: true, calm: false });
  if (arg!.includes(".look(")) return ok({ same: false });
  if (arg!.includes(".view(")) return ok({ hits: page.hits, ellipsis: 0, partial: false, untried: false, over: null });
  if (arg!.includes("qcPage") || arg!.includes("page.begin()")) return ok({ href: page.href, title: page.title, type: "text/html", began: 1, empty: false, restless: false, loading: 0 });
  if (arg!.includes(".end()")) return ok({ marks: [] });
  if (arg!.includes(".still()")) return ok([0, 0]);
  return ok({ texts: [suspect("#a")], names: [], onPicture: [], width: 1000, offPicture: 0, unasked: 0, first: null, unnamed: 0 });
}
