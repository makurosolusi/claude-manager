import { afterEach, describe, expect, test } from "bun:test";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { listFor, rowsFor } from "../src/attachments/attachments.store.ts";
import { uploadsDir, type ImageBlock } from "../src/host/chat.attachments.ts";
import { resendImages, stagedNamePath, storeSent } from "../src/host/chat.images.ts";
import { sha256Of } from "../src/attachments/attachments.blocks.ts";
import { wireContent } from "../src/attachments/picture.marks.ts";
import type { UiEvent } from "../src/host/chat.events.ts";
import { requeueNote, requeueTurns } from "../src/host/manager.reattach.ts";
import { wasDelivered } from "../src/policy/policy.orders.delivered.ts";
import type { ManagerRecord } from "../src/host/host.types.ts";
import type { ExitInfo } from "../src/host/manager.registry.ts";
import { one, projectIn, regs, setup, T0 } from "./manager.registry.fixture.ts";
import { useTempHome } from "./test.home.ts";

// A manager whose session Claude Code never wrote, or no longer has: the owner's "No conversation found" crash (host 3.2.0).

afterEach(async () => {
  await Promise.all(regs.splice(0).map((r) => r.stopAll()));
});
const home = useTempHome();
const STAGED = "00000000-0000-4000-8000-000000000001"; // test-only upload id
const PNG_B64 = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg=="; // test-only 1x1 PNG

/** A suspended chat manager from an earlier host run; `transcriptPath` is where the host last saw the session. */
const saved = (cwd: string, transcriptPath: string | null): ManagerRecord => ({
  id: "6d0c2f0e-0000-4000-8000-000000000001", cwd, projectKey: "-proj", brainKey: "-proj", agent: "manager", mode: "chat", pinned: true,
  status: "suspended", transcriptPath, createdAt: new Date(T0).toISOString(), lastEventAt: null, pid: null, exit: null, restarts: [],
});
const stateOf = (rec: ManagerRecord) => ({ version: 1 as const, managers: [rec], pins: { [rec.projectKey]: rec.id } });

describe("a session Claude Code never wrote", () => {
  test("a manager started without a turn and stopped is started again with --session-id, not --resume", async () => {
    const s = setup();
    const m = await s.reg.start({ cwd: projectIn(home.home) }); // no prompt: Claude Code writes nothing yet
    await s.reg.stop(m.id);
    await s.reg.send(m.id, "hello again", "u-1", "owner");
    await s.turnEnd("u-1");
    expect(s.cmds[1]).toContain("--session-id");
    expect(s.cmds[1]).not.toContain("--resume");
    expect(s.cmds[1]).toContain(m.id);
    expect(one(s.reg, m.id).exit).toBeNull();
    expect(one(s.reg, m.id).status).toBe("waiting");
  });

  test("the same manager with a transcript on disk is still resumed", async () => {
    const s = setup({ find: () => join(home.home, "session.jsonl") }); // test-only
    const m = await s.reg.start({ cwd: projectIn(home.home), prompt: "hi" });
    await s.turnEnd();
    await s.reg.stop(m.id);
    await s.reg.send(m.id, "back", "u-2");
    await s.turnEnd("u-2");
    expect(s.cmds[1]).toContain("--resume");
  });

  test("a saved record without a transcript path (the owner's case) sends the turn to a new session", async () => {
    const cwd = projectIn(home.home);
    const s = setup({ state: stateOf(saved(cwd, null)) });
    await s.reg.send(saved(cwd, null).id, "are you there?", "u-3", "owner");
    await s.turnEnd("u-3");
    expect(s.cmds[0]).toContain("--session-id");
    expect(s.cmds[0]).not.toContain("--resume");
  });
});

describe("startFresh after a resume found no conversation", () => {
  test("the dead child's first turn is handed to a new session under the same id", async () => {
    const cwd = projectIn(home.home);
    const rec = saved(cwd, join(home.home, "gone.jsonl")); // test-only: a path Claude Code no longer has
    const s = setup({ state: stateOf(rec), fixture: "resume-missing" });
    const infos: ExitInfo[] = [];
    s.reg.onChildExit((_m, _e, info) => void infos.push(info));
    await s.reg.send(rec.id, "owner words", "u-4", "owner");
    await s.until(() => (one(s.reg, rec.id).exit?.reason === "missing-transcript" ? true : undefined), "missing-transcript exit");
    expect(s.cmds[0]).toContain("--resume");
    expect(infos[0]?.first).toEqual({ text: "owner words", app: false, uuid: "u-4", tail: { chars: 11 } });

    s.env.FAKE_CLAUDE_FIXTURE = "multi-turn";
    expect(await s.reg.startFresh(rec.id, infos[0]!.first)).toBe(true);
    await s.turnEnd();
    expect(s.cmds[1]).toContain("--session-id");
    expect(s.cmds[1]).not.toContain("--resume");
    const now = one(s.reg, rec.id);
    expect(now).toMatchObject({ exit: null, transcriptPath: null, pinned: true, id: rec.id });
    expect(s.evs().some((e) => e.type === "system" && e.text.includes("restarted it with the project brain"))).toBe(true);
  });

  test("the handed-on first turn carries its stored images to the new session", async () => {
    const cwd = projectIn(home.home);
    const rec = saved(cwd, join(home.home, "gone.jsonl")); // test-only
    const s = setup({ state: stateOf(rec), fixture: "resume-missing" });
    const infos: ExitInfo[] = [];
    s.reg.onChildExit((_m, _e, info) => void infos.push(info));
    mkdirSync(uploadsDir(), { recursive: true });
    writeFileSync(join(uploadsDir(), STAGED), Buffer.from(PNG_B64, "base64"));
    await s.reg.send(rec.id, "see this", "00000000-0000-4000-8000-00000000000a", "owner", [STAGED]);
    await s.until(() => (one(s.reg, rec.id).exit?.reason === "missing-transcript" ? true : undefined), "missing-transcript exit");
    s.env.FAKE_CLAUDE_FIXTURE = "multi-turn";
    expect(await s.reg.startFresh(rec.id, infos[0]!.first)).toBe(true);
    await s.turnEnd();
    const items = listFor(rec.id).items;
    expect(items).toHaveLength(2); // the first send and its resend under a new uuid, same image
    expect(new Set(items.map((i) => i.key)).size).toBe(1);
    expect(items.map((i) => i.uuid)).toContain("00000000-0000-4000-8000-00000000000a");
  });

  test("a requeued note's unread turns bring their images to the next turn", async () => {
    const cwd = projectIn(home.home);
    const rec = saved(cwd, null);
    mkdirSync(uploadsDir(), { recursive: true });
    writeFileSync(join(uploadsDir(), STAGED), Buffer.from(PNG_B64, "base64"));
    await storeSent([STAGED], { uuid: "00000000-0000-4000-8000-00000000000b", managerId: rec.id, sessionId: rec.id, by: "loopback" });
    requeueTurns(rec, undefined, [{ uuid: "00000000-0000-4000-8000-00000000000b", text: "look at this" }], () => {});
    expect(rec.noteImages).toEqual(["00000000-0000-4000-8000-00000000000b"]);
    const s = setup({ state: stateOf(rec) });
    await s.reg.send(rec.id, "and now?", "00000000-0000-4000-8000-00000000000c", "owner");
    await s.turnEnd("00000000-0000-4000-8000-00000000000c");
    expect(listFor(rec.id).items.map((i) => i.uuid)).toContain("00000000-0000-4000-8000-00000000000c");
    expect(one(s.reg, rec.id).noteImages).toBeUndefined();
  });

  test("a note's carried images and the turn's own new images are both kept, carried first, live and after reload", async () => {
    const cwd = projectIn(home.home);
    const rec = saved(cwd, null);
    const [OLD, NEW] = ["00000000-0000-4000-8000-0000000000d1", "00000000-0000-4000-8000-0000000000d2"]; // test-only uuids
    const second = "00000000-0000-4000-8000-000000000002"; // test-only upload id
    const other = Buffer.concat([Buffer.from(PNG_B64, "base64"), Buffer.from("x")]); // test-only: another PNG
    mkdirSync(uploadsDir(), { recursive: true });
    writeFileSync(join(uploadsDir(), STAGED), Buffer.from(PNG_B64, "base64"));
    writeFileSync(join(uploadsDir(), second), other);
    writeFileSync(stagedNamePath(second), "new.png");
    await storeSent([STAGED], { uuid: OLD, managerId: rec.id, sessionId: rec.id, by: "loopback" });
    requeueTurns(rec, undefined, [{ uuid: OLD, text: "look at this" }], () => {});
    const s = setup({ state: stateOf(rec) });
    await s.reg.send(rec.id, "and this one", NEW, "owner", [second]);
    await s.turnEnd(NEW);
    const shas: string[] = [sha256Of(Buffer.from(PNG_B64, "base64")), sha256Of(other)];
    expect(rowsFor([NEW]).get(NEW)!.map((r) => [r.idx, r.sha])).toEqual([[0, shas[0]!], [1, shas[1]!]]); // what a reload shows
    const live = s.evs().find((e) => e.type === "user" && e.uuid === NEW) as Extract<UiEvent, { type: "user" }> | undefined;
    expect(live?.images?.map((i) => i.key)).toEqual(shas);
    expect(live?.images?.[1]?.name).toBe("new.png");
    expect(live?.images?.map((i) => i.earlier)).toEqual([true, undefined]); // the page numbers only the turn's own image
    // The prompt hook gets the labels in front: it still knows this turn as the host's, so no order is read from it.
    expect(wasDelivered(rec.id, `Image 1 from earlier message 1:\nImage 1 (new.png):\n${requeueNote(undefined, ["look at this"])}\n\nand this one`)).toBe(true);
  });

  test("the model hears which images are this turn's: a note's come from an earlier message, a turn sent again keeps its numbers", async () => {
    const [OLD, OLDER, AGAIN] = ["00000000-0000-4000-8000-0000000000e1", "00000000-0000-4000-8000-0000000000e2", "00000000-0000-4000-8000-0000000000e3"]; // test-only uuids
    const second = "00000000-0000-4000-8000-000000000003"; // test-only upload id
    mkdirSync(uploadsDir(), { recursive: true });
    for (const id of [STAGED, second]) writeFileSync(join(uploadsDir(), id), Buffer.from(PNG_B64, "base64"));
    writeFileSync(stagedNamePath(second), "login.png");
    const meta = { managerId: "m", sessionId: "s", by: "loopback" };
    await storeSent([STAGED], { uuid: OLDER, ...meta });
    const own = await storeSent([STAGED, second], { uuid: OLD, ...meta });
    const labels = (images: ImageBlock[] | undefined) => (wireContent("t", images!) as { text?: string }[]).flatMap((b) => (b.text ? [b.text] : []));
    expect(labels(own.blocks)).toEqual(["Image 1:", "Image 2 (login.png):", "t"]);
    const carried = resendImages([OLDER, OLD], { uuid: AGAIN, ...meta }, () => {});
    expect(labels([...carried!, ...own.blocks])).toEqual([
      "Image 1 from earlier message 1:", "Image 1 from earlier message 2:", "Image 2 from earlier message 2 (login.png):", "Image 1:", "Image 2 (login.png):", "t",
    ]);
    expect(labels(resendImages([OLD], { uuid: AGAIN, ...meta, again: { earlier: 0 } }, () => {}))).toEqual(["Image 1:", "Image 2 (login.png):", "t"]);
    expect(labels(resendImages([OLD], { uuid: AGAIN, ...meta, again: { earlier: 1 } }, () => {}))).toEqual(["Image 1 from earlier message 1:", "Image 1 (login.png):", "t"]);
  });

  test("a failing transcript lookup leaves the saved path as it was", async () => {
    const cwd = projectIn(home.home);
    const rec = saved(cwd, join(home.home, "gone.jsonl")); // test-only
    const s = setup({ state: stateOf(rec), find: () => { throw new Error("list projects: EACCES"); } });
    await expect(s.reg.startFresh(rec.id)).rejects.toThrow("EACCES");
    expect(one(s.reg, rec.id).transcriptPath).toBe(rec.transcriptPath);
  });

  test("nothing changes while Claude Code does have a transcript for the id, or a child runs", async () => {
    const cwd = projectIn(home.home);
    const rec = saved(cwd, join(home.home, "elsewhere.jsonl")); // test-only
    const s = setup({ state: stateOf(rec), find: () => join(home.home, "other-project", "x.jsonl") });
    expect(await s.reg.startFresh(rec.id)).toBe(false);
    expect(one(s.reg, rec.id).transcriptPath).toBe(rec.transcriptPath);
    expect(s.cmds).toHaveLength(0);
  });
});
