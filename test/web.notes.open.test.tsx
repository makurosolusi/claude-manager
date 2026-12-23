import { describe, expect, test } from "bun:test";
import { renderToStaticMarkup } from "react-dom/server";
import type { Recording } from "../src/notes/notes.rec.types.ts";
import { NoteActions } from "../src/web/components/notes.actions.tsx";
import { canRewrite } from "../src/web/components/recording.panel.tsx";

const noop = () => undefined;
const html = renderToStaticMarkup;
const text = (el: Parameters<typeof html>[0]) => html(el).replace(/<[^>]+>/g, "|").replace(/\|+/g, "|").replace(/&#x27;/g, "'");
const act = { pinned: false, historyOpen: false, busy: false, onPin: noop, onHistory: noop, onSummarise: noop, onPromote: noop, onTrash: noop };
const detail = (state: Recording["state"] = "ready") => ({
  recording: { v: 1 as const, note: "note000001", project: "_global", state, startedAt: "", lastAt: "", endedAt: null, ended: "owner" as const, segs: [{ n: 1, mime: "audio/webm", at: 0, ms: 30_000, bytes: 1000, parts: 10, closed: true, cut: "pause" as const, state: "done" as const, tries: 1, text: "words", usd: 0.002 }], why: null, audio: "kept" as const, overCap: false, trashedAt: null, summary: { state: "done" as const, hash: "h", usd: 0.05 } },
  seconds: 90, bytes: 5 * 1024 * 1024, usd: 0.056, price: { provider: "OpenRouter", usdPerHour: 0.27 },
});

describe("actions of the open note", () => {
  test("the actions bar has Pin, History, Summarise with manager, Promote and Delete", () => {
    const out = html(<NoteActions {...act} />);
    for (const label of ["Pin", "History", "Summarise with manager", "Promote", "Delete"]) expect(out).toContain(label);
    expect(html(<NoteActions {...act} pinned />)).toContain("Unpin");
  });
  test("a recorded note is not sent to a manager; its summary can be written again", () => {
    const out = text(<NoteActions {...act} rewrite={{ disabled: false, onClick: noop }} />);
    expect(out).toContain("Write the summary again");
    expect(out).not.toContain("Summarise with manager");
    expect(text(<NoteActions {...act} />)).toContain("Summarise with manager");
    expect([canRewrite(detail()), canRewrite(detail("writing")), canRewrite(null)]).toEqual([true, false, false]);
  });
});
