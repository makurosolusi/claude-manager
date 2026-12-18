import { afterEach, beforeEach, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { fetchInbox, inboxAction, refreshNewCache } from "../src/feedback/feedback.inbox.ts";
import { projectKey } from "../src/feedback/feedback.project.ts";
import { sendFeedback } from "../src/feedback/feedback.send.ts";
import { cachePath } from "../src/feedback/feedback.types.ts";
import { setupFeedbackEnv } from "./feedback.fixture.ts";
import { type Relay, startRelay } from "./peers.link.helpers.ts";
import { useTempHome } from "./test.home.ts";

// The client against the real feedback-server app (the one its own tests build), on a local port. The fake in feedback.fixture.ts
// is written by hand, so it cannot tell when the server's wire shape moves; this is the compat check. Never the live server.
const ADMIN = "admin-token-0123456789"; // test-only: feedback-server/test/helpers.ts

useTempHome();
let relay: Relay;
let restore = () => {};

const admin = async (path: string, body: unknown) => {
  const r = await fetch(`${relay.url}${path}`, { method: "POST", headers: { authorization: `Bearer ${ADMIN}`, "content-type": "application/json" }, body: JSON.stringify(body) });
  expect(r.status).toBe(200);
  return r.json() as Promise<{ token: string }>;
};
const readerToken = async (name: string) => (await admin("/v1/admin/tokens", { name, projects: ["*"] })).token;
const env = (token: string) => { restore = setupFeedbackEnv(relay.url, { "cm-feedback-reader": token }).restore; };

beforeEach(() => { relay = startRelay(); });
afterEach(() => { restore(); restore = () => {}; relay.close(); });

test("send, list, take, resolve: the client's calls and the real server's answers agree", async () => {
  env(await readerToken("ana"));
  const sent = await sendFeedback({ kind: "bug", title: "doctor fails on a fresh install", body: "steps" });
  expect(sent).toMatchObject({ sent: 1, pending: 0 });

  const here = projectKey(process.cwd());
  const fresh = await fetchInbox({ status: "new", projects: [here] });
  expect(fresh).toHaveLength(1);
  expect(fresh[0]).toMatchObject({ kind: "bug", title: "doctor fails on a fresh install", status: "new", project: here, claimedBy: null, count: 1 });
  expect(fresh[0]!.createdAt).toBeGreaterThan(0);
  expect(await fetchInbox({ status: "new", projects: ["other-000000"] })).toEqual([]);

  const id = fresh[0]!.id;
  await inboxAction(id, "take");
  expect((await fetchInbox({ status: "mine" })).map((i) => [i.id, i.claimedBy])).toEqual([[id, "ana"]]);
  expect(await fetchInbox({ status: "new" })).toEqual([]);

  await inboxAction(id, "release");
  expect((await fetchInbox({ status: "new" })).map((i) => i.id)).toEqual([id]);

  await inboxAction(id, "take");
  await inboxAction(id, "resolve", "fixed in 3.27");
  expect((await fetchInbox({ status: "done" })).map((i) => i.id)).toEqual([id]);
  expect(await fetchInbox({ status: "mine" })).toEqual([]);
});

test("an item another reader holds answers 409 'taken by <name>', and the same report counts up instead of adding a row", async () => {
  const bo = await readerToken("bo");
  env(await readerToken("ana"));
  await sendFeedback({ kind: "idea", title: "dark mode for the dashboard" });
  const [item] = await fetchInbox({ status: "new" });
  const claim = await fetch(`${relay.url}/v1/inbox/${item!.id}/claim`, { method: "POST", headers: { authorization: `Bearer ${bo}`, "content-type": "application/json" }, body: "{}" });
  expect(claim.status).toBe(200);
  const err = (await inboxAction(item!.id, "take").catch((e: Error) => e)) as Error;
  expect(err.message).toContain("server answered 409");
  expect(err.message).toContain("taken by bo");

  await sendFeedback({ kind: "idea", title: "dark mode for the dashboard" }); // same fingerprint: the server counts it
  expect((await fetchInbox({})).map((i) => [i.id, i.count])).toEqual([[item!.id, 2]]);
});

test("the host's new-items cache and a wrong token, against the real server", async () => {
  const token = await readerToken("ana");
  env(token);
  await sendFeedback({ kind: "bug", title: "first" });
  expect(await refreshNewCache()).toBe(true);
  const cache = JSON.parse(readFileSync(cachePath(), "utf8")) as { projects: Record<string, { count: number; titles: string[] }> };
  expect(cache.projects[projectKey(process.cwd())]).toMatchObject({ count: 1, titles: ["first"] });

  restore();
  env("not-a-token-0123456789");
  const err = (await fetchInbox({}).catch((e: Error) => e)) as Error;
  expect(err.message).toMatch(/server answered 40[13]/);
  expect(err.message).not.toContain("not-a-token-0123456789");
});
