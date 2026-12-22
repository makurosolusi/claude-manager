import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { renderToStaticMarkup } from "react-dom/server";
import { CheckResult, SameBadge, TryRealtime } from "../src/web/components/speech.realtime.try.tsx";
import { CHECK_CUT, checkAllPrice, READ_MAX_CHARS, readAloud, readPrice, REALTIME_VOICES, runCheck, sumCheck, type TrialRead, usdWords } from "../src/web/lib/speech.realtime.client.ts";

// Settings › Voice › step 2 › Realtime (T-962): the trial's page and its client, with a fake fetch.

const read = (over: Partial<TrialRead> = {}): TrialRead => ({ text: "Tugas itu belum selesai.", transcript: "Tugas itu belum selesai.", same: true, fault: null, ms: 1200, usd: 0.001, ...over });
const missed = read({ transcript: "Tugas itu sudah selesai.", same: false, fault: "words", ms: 2000 });
const realFetch = globalThis.fetch;
let asked: { url: string; body: any }[];
let answer: () => Response;
beforeEach(() => {
  asked = [];
  globalThis.fetch = (async (url: string, init?: RequestInit) => {
    if (String(url).endsWith("/api/session")) return Response.json({ token: "t", readOnly: false });
    asked.push({ url: String(url), body: JSON.parse(String(init?.body)) });
    return answer();
  }) as typeof fetch;
});
afterEach(() => { globalThis.fetch = realFetch; });
const stream = (...chunks: string[]) => new Response(new ReadableStream({ start(c) { for (const x of chunks) c.enqueue(new TextEncoder().encode(x)); c.close(); } }));

describe("the page", () => {
  test("says it is a trial, offers Realtime's voices with the owner's own chosen, and shows each price before its button", () => {
    const html = renderToStaticMarkup(<TryRealtime saved="cedar" lang="id" disabled={false} />);
    expect(html).toContain("This is only a trial of the voice.");
    expect(html).toContain("Your manager keeps the voice it has now.");
    for (const v of REALTIME_VOICES) expect(html).toContain(`value="${v}"`);
    expect(html).toMatch(/<option value="cedar" selected="">/);
    expect(html).toContain(`maxLength="${READ_MAX_CHARS}"`);
    const at = (s: string) => { expect(html).toContain(s); return html.indexOf(s); };
    expect(at("for this sentence")).toBeLessThan(at("Read it aloud</button>"));
    expect(at(checkAllPrice())).toBeLessThan(at("Check 20 sentences</button>"));
    expect(renderToStaticMarkup(<TryRealtime saved={undefined} lang="id" disabled />)).not.toMatch(/<button(?![^>]*disabled="")/);
  });
  test("prices read as money", () => {
    expect(checkAllPrice()).toBe("≈ $0.03 for all 20");
    expect(readPrice("x".repeat(75))).toBe("≈ $0.0021 for this sentence · ≈ $0.02 a minute of speech");
    expect([usdWords(0), usdWords(0.00001)]).toEqual(["$0", "≈ $0.0001"]);
  });
  test("the check: how many matched, middle time, cost, and only the ones that did not with both texts", () => {
    const html = renderToStaticMarkup(<CheckResult reads={[read(), missed, read({ fault: "slow", same: false, transcript: "", ms: 8000, text: "Lain." })]} state="over" />);
    expect(html).toContain("1 of 3 read word for word.");
    expect(html).toContain("Middle time 1.6 s a sentence. ≈ $0.0030 in total.");
    expect(html.match(/<li/g)).toHaveLength(2);
    for (const s of ["Different words", "Tugas itu belum selesai.", "Tugas itu sudah selesai.", "Not read in time"]) expect(html).toContain(s);
    const stopped = renderToStaticMarkup(<CheckResult reads={[read()]} state="stopped" />);
    expect(stopped).toContain("You stopped it after 1 of 20");
    expect(renderToStaticMarkup(<CheckResult reads={[read()]} state="running" />)).toContain("so far, 19 to go.");
    expect(renderToStaticMarkup(<SameBadge read={read()} />)).toContain("Word for word");
    expect(sumCheck([])).toEqual({ read: 0, same: 0, missed: [], medianMs: null, usd: 0 });
  });
});

describe("the client", () => {
  test("one sentence: its sound as a playable address, or the server's own sentence", async () => {
    answer = () => Response.json({ ...read(), audio: btoa("RIFF") });
    const r = await readAloud("marin", "Halo.");
    expect(asked).toEqual([{ url: "/api/speech/try/realtime", body: { voice: "marin", text: "Halo." } }]);
    if (!("url" in r)) throw new Error(r.error);
    expect(r.url).toStartWith("blob:");
    URL.revokeObjectURL(r.url);
    expect(r).toEqual({ ...read(), url: r.url });
    answer = () => Response.json({ error: "OpenAI refused the key.", code: "provider" }, { status: 422 });
    expect(await readAloud("marin", "Halo.")).toEqual({ error: "OpenAI refused the key.", code: "provider" } as never);
  });
  test("the check tells each result, also when a line comes in pieces; a cut answer says so", async () => {
    const got: TrialRead[] = [];
    const line = `${JSON.stringify({ type: "read", read: missed })}\n`;
    answer = () => stream(line.slice(0, 30), line.slice(30) + line, `${JSON.stringify({ type: "end", why: null })}\n`);
    expect(await runCheck("marin", (r) => got.push(r), new AbortController().signal)).toBeNull();
    expect(got).toEqual([missed, missed]);
    answer = () => stream(line);
    expect(await runCheck("marin", () => {}, new AbortController().signal)).toBe(CHECK_CUT);
    answer = () => Response.json({ error: "One try at a time." }, { status: 429 });
    expect(await runCheck("marin", () => {}, new AbortController().signal)).toBe("One try at a time.");
  });
  test("Stop ends it without an error and closes the request", async () => {
    let closed = false;
    const ctrl = new AbortController();
    answer = () => new Response(new ReadableStream({ start(c) { ctrl.signal.addEventListener("abort", () => { closed = true; c.error(new Error("aborted")); }); c.enqueue(new TextEncoder().encode(`${JSON.stringify({ type: "read", read: read() })}\n`)); } }));
    expect(await runCheck("marin", () => ctrl.abort(), ctrl.signal)).toBeNull();
    expect(closed).toBe(true);
  });
});
