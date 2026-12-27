// A chat that was hidden (<Activity>), offline or asleep catches up: no missing turns, no repeats, no answered card, no stale "working".
import { beforeEach, describe, expect, test } from "bun:test";
import { Activity } from "react";
import { flushSync } from "react-dom";
import { createRoot } from "react-dom/client";
import { CATCH_UP_PAGES } from "../src/web/components/manager.session.actions.tsx";
import { ActiveChat } from "../src/web/components/workspace.active.tsx";
import { RETRY_WAITS_MS } from "../src/web/lib/read.retry.ts";
import { resetSubtitles } from "../src/web/lib/subtitle.store.ts";
import { useManagersSocket } from "../src/web/lib/use.managers.ts";
import { ID, act, all, approval, away, back, box, catching, draw, frame, installCatchUp, lose, open, reader, root, rows, server, session, settle, snapshot } from "./web.chat.catchup.helpers.tsx";
import { markupOf, press, tinyBox } from "./tiny.dom.helpers.ts";

installCatchUp();
// A sentence a voice test left as "playing now" would put the subtitle bar, which this DOM cannot measure, in the chat.
beforeEach(resetSubtitles);

function Shell() {
  useManagersSocket();
  return null;
}

describe("catching up after the chat was away", () => {
  test("a snapshot that joins up reads no transcript", async () => {
    await open();
    draw("hidden");
    await settle();
    server.ring = [3, 4];
    server.turns = 4;
    draw("visible");
    await back();
    expect(rows()).toEqual(["u3", "u4"]);
    expect(server.asked).toBe(0);
    expect(session.view.gap).toBeUndefined();
  });

  test("three missed turns come back with no hole and no repeat", async () => {
    await open();
    await away(7);
    await back();
    expect(rows()).toEqual(all(1, 7));
    expect(session.view.gap).toBeUndefined();
  });

  test("more missed than the pages read: no hole, the rest stays behind Load earlier", async () => {
    await open();
    await away(900);
    await back();
    expect(server.asked).toBe(CATCH_UP_PAGES);
    expect(rows()).toEqual(all(401, 900));
    expect(act.earlier.before).toBe(400);
  });

  test("a failed read keeps the rows, says why, and Retry fills them", async () => {
    await open();
    server.transcriptDown = true;
    await away(7);
    await back();
    expect(catching.error).toContain("disk says no");
    expect(rows()).toEqual(["u3", "u7"]);
    server.transcriptDown = false;
    flushSync(() => catching.retry());
    await settle();
    expect(catching.error).toBeNull();
    expect(rows()).toEqual(all(1, 7));
  });

  test("a reader above the end keeps his row", async () => {
    await open();
    const at = (top: number) => ({ top, bottom: top + 10 });
    const row = { id: "u3", getBoundingClientRect: () => at(5) };
    reader.atBottom = false;
    reader.ref.current = { getBoundingClientRect: () => at(0), querySelectorAll: () => [row] } as unknown as HTMLElement;
    await away(200);
    await back();
    expect(rows()).toContain("u3");
    expect(rows()).toEqual(all(rows().length === 200 ? 1 : Number(rows()[0]!.slice(1)), 200));
    expect(reader.held).toBe(1);
  });

  test("open cards stay while the chat is read again; one answered elsewhere then stands answered", async () => {
    server.approvals = [approval("a1"), approval("a2")];
    await open();
    expect(session.approvals.map((a) => a.id)).toEqual(["a1", "a2"]);
    server.approvals = [approval("a2")];
    let release = () => {};
    server.gate = new Promise<void>((done) => { release = done; });
    await away(3);
    await settle();
    expect(session.fresh).toBe(false);
    expect(session.approvals.map((a) => [a.id, a.status])).toEqual([["a1", "pending"], ["a2", "pending"]]);
    release();
    server.gate = null;
    await back();
    expect(session.fresh).toBe(true);
    expect(session.approvals.map((a) => [a.id, a.status, a.by])).toEqual([["a1", "denied", "elsewhere"], ["a2", "pending", undefined]]);
  });

  test("an answer that arrives while the chat is being read wins over the older read", async () => {
    server.approvals = [approval("a1")];
    await open();
    let release = () => {};
    server.gate = new Promise<void>((done) => { release = done; });
    await away(3);
    await settle();
    frame({ type: "approval", managerId: ID, approval: approval("a9") });
    frame({ type: "resolved", managerId: ID, approvalId: "a1", decision: "allow", by: "tab" });
    release();
    server.gate = null;
    await settle();
    expect(session.approvals.map((a) => [a.id, a.status])).toEqual([["a1", "allowed"], ["a9", "pending"]]);
  });

  test("host down keeps the rows, and the snapshot after it is back reads the chat again", async () => {
    await open();
    server.down = true;
    await away(3);
    await settle();
    expect(session.problem?.state).toBe("error");
    expect(session.load.state).toBe("ready");
    expect(rows()).toEqual(["u3"]);
    server.down = false;
    await back();
    expect(session.problem).toBeNull();
    expect(session.fresh).toBe(true);
  });

  test("shown again while the link is down: not fresh, and read again once it is back", async () => {
    server.approvals = [approval("a1")];
    // The app around the page keeps the socket while the page is hidden.
    const app = createRoot(tinyBox());
    flushSync(() => app.render(<Shell />));
    await open();
    draw("hidden");
    await settle();
    lose();
    draw("visible");
    await settle();
    expect(session.fresh).toBe(false);
    expect(session.reconnecting).toBe(true);
    server.approvals = [];
    await Bun.sleep(1300);
    frame({ type: "ready" });
    snapshot();
    await settle();
    expect(session.fresh).toBe(true);
    expect(session.reconnecting).toBe(false);
    expect(session.approvals.map((a) => [a.id, a.status])).toEqual([["a1", "denied"]]);
    flushSync(() => app.unmount());
  });

  test("a failed read is asked again by itself", async () => {
    await open();
    server.down = true;
    await away(3);
    await settle();
    expect(session.problem?.state).toBe("error");
    server.down = false;
    await Bun.sleep(RETRY_WAITS_MS[0]! + 100);
    expect(session.problem).toBeNull();
    expect(session.fresh).toBe(true);
  });

  test("a lost link in the middle of a turn: Retry is off and no 'finished' while it is unknown", async () => {
    const changes = { entries: [], byTurn: () => undefined, upsert: () => {} } as never;
    server.ring = [3];
    flushSync(() => root.render(<ActiveChat id={ID} root={undefined} divisions={[]} changes={changes} onOpenChanges={() => {}} />));
    await settle();
    frame({ type: "ready" });
    snapshot();
    await settle();
    frame({ type: "ev", managerId: ID, ev: { type: "message", msgId: "a3", text: "working on it", toolUses: [] } });
    await settle();
    lose();
    await Bun.sleep(1150);
    expect(box.textContent).not.toContain("finished");
    expect(markupOf(box).match(/<button[^>]*aria-label="Retry"[^>]*>/i)?.[0]).toContain("disabled"); // in its place, not to be pressed
  });

  test("a lost link: not fresh until the next snapshot is read", async () => {
    await open();
    expect(session.fresh).toBe(true);
    frame({ type: "ready" });
    lose();
    await settle();
    expect(session.fresh).toBe(false);
    expect(rows()).toEqual(["u3"]);
  });
});

describe("the chat page while it catches up", () => {
  const changes = { entries: [], byTurn: () => undefined, upsert: () => {} } as never;
  const chat = (mode: "visible" | "hidden") => flushSync(() => root.render(
    <Activity mode={mode}><ActiveChat id={ID} root={undefined} divisions={[]} changes={changes} onOpenChanges={() => {}} /></Activity>,
  ));
  const text = () => box.textContent ?? "";

  test("keeps the rows with a strip when the read fails, never a skeleton or an error page", async () => {
    server.ring = [3];
    chat("visible");
    await settle();
    expect(text()).toContain("turn 3");
    chat("hidden");
    await settle();
    server.down = true;
    chat("visible");
    await settle();
    expect(text()).toContain("turn 3");
    expect(text()).toContain("Could not read what is new. What you see may be out of date.");
    // The technical reason is only the tooltip.
    expect(text()).not.toContain("/api/managers");
    expect(markupOf(box)).toContain('title="');
    server.down = false;
    flushSync(() => press(box, "Try again"));
    await settle();
    expect(text()).toContain("turn 3");
    expect(text()).not.toContain("Could not read what is new.");
  });

  test("keeps Stop for a second, then drops it and says Catching up until the chat is read", async () => {
    server.ring = [3];
    chat("visible");
    await settle();
    const stop = () => markupOf(box).includes('aria-label="Stop"');
    expect(stop()).toBe(true);
    chat("hidden");
    await settle();
    let release = () => {};
    server.gate = new Promise<void>((done) => { release = done; });
    chat("visible");
    await settle();
    expect(stop()).toBe(true);
    expect(text()).not.toContain("Catching up…");
    await Bun.sleep(1100);
    expect(stop()).toBe(false);
    expect(text()).toContain("Catching up…");
    release();
    server.gate = null;
    await settle();
    expect(text()).not.toContain("Catching up…");
    expect(stop()).toBe(true);
  });
});
