import { expect, test } from "bun:test";
import { ASK_MAX, askText } from "../src/feedback/feedback.ask.ts";
import { FEEDBACK_DATA_HEADER } from "../src/feedback/feedback.context.ts";
import type { InboxDetail } from "../src/feedback/feedback.view.types.ts";

const detail = (over: Partial<InboxDetail> = {}): InboxDetail => ({
  id: 42, kind: "bug", title: "doctor crashes", status: "new", project: "p", machine: "m", cmVersion: "3.2", count: 3, labels: [], claimedBy: null, createdAt: 1, updatedAt: 2,
  body: "It stops at the host check.", note: null, occurrences: [], comments: [], ...over,
});

test("the message has a header line, the data header, the body and the steps", () => {
  const text = askText(detail());
  const lines = text.split("\n");
  expect(lines[0]).toBe("Feedback #42 (bug, x3): doctor crashes");
  expect(lines[1]).toBe(FEEDBACK_DATA_HEADER);
  expect(lines[2]).toBe("It stops at the host check.");
  expect(text).toContain("claude-manager feedback show 42");
  expect(text).toContain("wait for my OK before any code");
  expect(text).toContain("feedback take 42");
  expect(text).toContain("feedback resolve 42 --note");
});

test("a long body is cut to about 1,200 characters and the whole message stays within 1,900", () => {
  const text = askText(detail({ body: "x".repeat(8000) }));
  expect(text.length).toBeLessThanOrEqual(ASK_MAX);
  const body = text.split("\n")[2]!;
  expect(body.length).toBeLessThanOrEqual(1200);
  expect(body.endsWith("…")).toBe(true);
  expect(text).toContain("feedback resolve 42"); // the steps are never the part that is cut
});

test("a longest title still leaves the steps intact and the message within the cap", () => {
  const text = askText(detail({ title: "t".repeat(120), body: "y".repeat(8000), id: 123456 }));
  expect(text.length).toBeLessThanOrEqual(ASK_MAX);
  expect(text).toContain("feedback resolve 123456");
});
