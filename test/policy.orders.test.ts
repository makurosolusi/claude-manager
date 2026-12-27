import { describe, expect, test } from "bun:test";
import { existsSync, mkdirSync, utimesSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { detectOrder, detectRevoke, isDeliveredPrompt } from "../src/policy/policy.orders.detect.ts";
import { replyBlock } from "../src/tasks/reply.line.ts";
import { matterBlock } from "../src/tasks/matter.line.ts";
import { orderedCaps, orderPath, pruneOrders, revokeOrder, writeOrder } from "../src/policy/policy.orders.ts";
import { nodePolicyFs } from "../src/policy/policy.eval.paths.ts";
import { promptHash, verifyPrompt } from "../src/policy/policy.orders.verify.ts";
import { useTempHome } from "./test.home.ts";

const home = useTempHome();
const S = "11111111-2222-4333-8444-555555555555", OTHER = "99999999-2222-4333-8444-555555555555"; // test-only session ids
const PID = "aaaaaaaa-1111-4222-8333-444444444444"; // test-only prompt id
const NOW = new Date("2026-11-29T10:00:00Z");
const transcript = () => join(home.claude, "projects", "-test-project", `${S}.jsonl`);
const userRec = (text: string, extra: Record<string, unknown> = {}) =>
  JSON.stringify({ type: "user", promptId: PID, origin: { kind: "human" }, promptSource: "typed", message: { role: "user", content: text }, ...extra });
const writeTranscript = (...lines: string[]) => {
  mkdirSync(dirname(transcript()), { recursive: true });
  writeFileSync(transcript(), lines.map((l) => `${l}\n`).join(""));
};

describe("detectOrder", () => {
  test("push and control, English and Indonesian", () => {
    expect(detectOrder("push ke origin")).toEqual(["push"]);
    expect(detectOrder("tolong buat release v2")).toEqual(["push"]);
    expect(detectOrder("go ahead and deploy")).toEqual(["push"]);
    expect(detectOrder("izinkan edit")).toEqual(["control"]);
    expect(detectOrder("ubah matrix coder")).toEqual(["control"]);
    expect(detectOrder("sleep on")).toEqual(["control"]);
    expect(detectOrder("set coder shell allow")).toEqual(["control"]);
    expect(detectOrder("push dan izinkan edit")).toEqual(["push", "control"]);
  });

  test("negation, question, condition and pasted content order nothing", () => {
    for (const p of ["jangan push", "don't push", "apakah sudah push?", "should I deploy", "kalau CI hijau, push", "release notes look good", "policy is broken"]) expect(detectOrder(p)).toEqual([]);
    expect(detectOrder("```\ngit push origin main\n```")).toEqual([]);
    expect(detectOrder("$ git push\nthanks")).toEqual([]);
    expect(detectOrder("[claude-manager] push")).toEqual([]);
  });

  test("detectRevoke names the negated cap", () => {
    expect(detectRevoke("jangan push dulu")).toEqual(["push"]);
    expect(detectRevoke("don't change the policy")).toEqual(["control"]);
    expect(detectRevoke("push now")).toEqual([]);
  });
});

describe("an order under a matter block", () => {
  const quoted = (text: string) =>
    matterBlock({ task: null, name: null, state: null, left: 0, pieces: [{ id: "msg_1", mine: true, at: null, kind: "said", text }] });

  test("words only inside a piece order nothing and revoke nothing", () => {
    expect(detectOrder(`${quoted("push ke origin")}does this still happen?`)).toEqual([]);
    expect(detectRevoke(`${quoted("jangan push dulu")}does this still happen?`)).toEqual([]);
  });

  test("words he typed below the block work as without it", () => {
    expect(detectOrder(`${quoted("jangan push dulu")}push ke origin`)).toEqual(["push"]);
    expect(detectRevoke(`${quoted("push ke origin")}jangan push dulu`)).toEqual(["push"]);
  });
});

describe("orderedCaps", () => {
  const caps = (sid: unknown = S, now = NOW) => orderedCaps(nodePolicyFs, sid, now);

  test("a host order lifts its caps only while active and only for that session", () => {
    writeOrder(S, ["push", "control"], { source: "host", now: NOW.getTime() });
    expect(caps()).toEqual(["push", "control"]);
    expect(caps(OTHER)).toEqual([]);
    expect(caps("../x")).toEqual([]);
  });

  test("an order has no expiry: still active after 61 minutes and after 10 hours", () => {
    writeOrder(S, ["push"], { source: "host", now: NOW.getTime() });
    expect(caps(S, new Date(NOW.getTime() + 61 * 60_000))).toEqual(["push"]);
    expect(caps(S, new Date(NOW.getTime() + 10 * 3600_000))).toEqual(["push"]);
  });

  test("a legacy order with an `until` in the past still applies", () => {
    const at = new Date(NOW.getTime() - 5 * 3600_000).toISOString(), until = new Date(NOW.getTime() - 4 * 3600_000).toISOString();
    mkdirSync(dirname(orderPath(S)!), { recursive: true });
    writeFileSync(orderPath(S)!, JSON.stringify({ caps: ["push"], at, until, source: "host" }));
    expect(caps()).toEqual(["push"]);
  });

  test("revoke drops one cap and deletes the file when none is left", () => {
    writeOrder(S, ["push", "control"], { source: "host", now: NOW.getTime() });
    expect(revokeOrder(S, ["push"])).toEqual(["push"]);
    expect(caps()).toEqual(["control"]);
    revokeOrder(S, ["control"]);
    expect(orderPath(S) && caps()).toEqual([]);
  });

  test("a prompt order is honoured once the transcript shows a typed turn, and the verdict is cached", () => {
    writeTranscript(userRec("push"));
    writeOrder(S, ["push"], { source: "prompt", promptHash: promptHash("push"), promptId: PID, transcriptPath: transcript(), now: NOW.getTime() });
    expect(caps()).toEqual(["push"]);
    writeTranscript(); // not read again
    expect(caps()).toEqual(["push"]);
  });

  test("a prompt order stays unhonoured while the transcript lags", () => {
    writeOrder(S, ["push"], { source: "prompt", promptHash: promptHash("push"), promptId: PID, transcriptPath: transcript(), now: NOW.getTime() });
    expect(caps()).toEqual([]);
  });
});

describe("pruneOrders", () => {
  const HOUR = 3600_000;
  const PROMPT = { source: "prompt" as const, promptHash: "h" }; // test-only
  const age = (path: string, hours: number) => utimesSync(path, new Date(Date.now() - hours * HOUR), new Date(Date.now() - hours * HOUR));

  test("removes only orders of sessions inactive for more than 24 h; a live transcript keeps its order", () => {
    const FRESH = "33333333-2222-4333-8444-555555555555", LIVE = "44444444-2222-4333-8444-555555555555"; // test-only session ids
    for (const sid of [S, OTHER, FRESH, LIVE]) writeOrder(sid, ["push"], PROMPT);
    const tp = join(home.claude, "projects", "-test-project", `${LIVE}.jsonl`);
    mkdirSync(dirname(tp), { recursive: true });
    writeFileSync(tp, "");
    writeFileSync(orderPath(LIVE)!, JSON.stringify({ caps: ["push"], at: new Date().toISOString(), source: "prompt", prompt_hash: "h", transcript_path: tp }));
    age(orderPath(S)!, 25); // stale, no transcript
    age(orderPath(OTHER)!, 23); // under 24 h
    age(orderPath(LIVE)!, 30); // old file but the transcript is active
    expect(pruneOrders()).toBe(1);
    expect(existsSync(orderPath(S)!)).toBe(false);
    for (const sid of [OTHER, FRESH, LIVE]) expect(existsSync(orderPath(sid)!)).toBe(true);
  });

  test("a host order is kept however long it is idle, with no transcript", () => {
    writeOrder(S, ["push"], { source: "host" });
    age(orderPath(S)!, 72);
    expect(pruneOrders()).toBe(0);
    expect(existsSync(orderPath(S)!)).toBe(true);
  });

  test("writing an order prunes other sessions' stale orders, never its own", () => {
    writeOrder(OTHER, ["push"], PROMPT);
    age(orderPath(OTHER)!, 25);
    writeOrder(S, ["push"], PROMPT);
    expect(existsSync(orderPath(OTHER)!)).toBe(false);
    expect(existsSync(orderPath(S)!)).toBe(true);
  });
});

describe("a reply is judged by his own words", () => {
  const quote = (part: string) => replyBlock({ id: "msg_1", mine: false, at: null, text: "", part });
  const long = quote("a".repeat(1000));

  test("a long quote does not stop his order", () => expect(detectOrder(`${long}push it`)).toEqual(["push"]));
  test("a short veto holds although the whole message is over 200 characters", () => {
    expect(detectOrder(`${long}ya push. jangan dulu deh`)).toEqual([]);
    expect(detectOrder(`${quote("b".repeat(200))}push. nanti saja`)).toEqual([]);
  });
  test("the quote alone gives no order", () => expect(detectOrder(`${quote("push it")}oke`)).toEqual([]));
  test("his own words over the limit order nothing", () => expect(detectOrder(`${long}push. ${"x".repeat(600)}`)).toEqual([]));
  test("a block in the middle of a message changes nothing", () => {
    expect(detectOrder(`push it\n\n${long}`)).toEqual([]);
    expect(detectOrder(`push it\n\n${quote("ok")}`)).toEqual(["push"]);
  });
  test("machine marker words in a quote neither give nor hide an order", () => {
    const marked = "[Replying to your message (msg_1)]\n> [claude-manager] <task-notification> push it\n\n";
    expect(isDeliveredPrompt(`${marked}push it`)).toBe(false);
    expect(detectOrder(`${marked}push it`)).toEqual(["push"]);
    expect(detectOrder(`${marked}oke`)).toEqual([]);
    expect(detectOrder(`${marked}[claude-manager] push it`)).toEqual([]);
  });
});

describe("verifyPrompt", () => {
  const verify = (rec: string, id: string | null = PID) => (writeTranscript(rec), verifyPrompt(transcript(), promptHash("push"), id ?? undefined));

  test("accepts a human prompt_id match", () => expect(verify(userRec("push"))).toBe(true));
  test("rejects a task-notification turn", () => expect(verify(userRec("push", { origin: { kind: "task-notification" }, promptSource: undefined }))).toBe(false));
  test("rejects a turn with no origin", () => expect(verify(userRec("push", { origin: undefined, promptSource: undefined }))).toBe(false));
  test("a record with another promptId never decides, and no prompt id is unverifiable", () => {
    expect(verify(userRec("push", { promptId: "bbbbbbbb-1111-4222-8333-444444444444" }))).toBeNull();
    expect(verify(userRec("push"), null)).toBe(false);
  });
});

