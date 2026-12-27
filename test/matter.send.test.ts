import { afterEach, describe, expect, spyOn, test } from "bun:test";
import { mkdirSync, unlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { blobPath, rowsFor } from "../src/attachments/attachments.store.ts";
import { wireContent } from "../src/attachments/picture.marks.ts";
import { IMAGES_MAX, uploadsDir, type ImageBlock } from "../src/host/chat.attachments.ts";
import { quotedImages, sentRefs, storeSent } from "../src/host/chat.images.ts";
import { ChatProcess } from "../src/host/chat.process.ts";
import { matterBlock, type Piece } from "../src/tasks/matter.line.ts";
import { one, projectIn, regs, setup } from "./manager.registry.fixture.ts";
import { useTempHome } from "./test.home.ts";

// "Discuss again": the pictures of the messages he quotes go to the manager with his words.

afterEach(async () => {
  await Promise.all(regs.splice(0).map((r) => r.stopAll()));
});
const home = useTempHome();
const PNG_B64 = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg=="; // test-only 1x1 PNG
const uuid = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`; // test-only
const [ORDER, SAID, ANSWER, NEW] = [uuid(1), uuid(2), uuid(3), uuid(4)];
const meta = { managerId: "m", sessionId: "s", by: "loopback" };
const BUSY = ["bun", "-e", "process.stdin.on('data', () => {}); setInterval(() => {}, 1000);"];

/** Stages one upload per tag, each a different picture, and returns their ids. */
function stage(...tags: number[]): string[] {
  mkdirSync(uploadsDir(), { recursive: true });
  return tags.map((t) => {
    const id = uuid(100 + t);
    writeFileSync(join(uploadsDir(), id), Buffer.concat([Buffer.from(PNG_B64, "base64"), Buffer.from(`#${t}`)]));
    return id;
  });
}
const store = (message: string, ...tags: number[]) => storeSent(stage(...tags), { uuid: message, ...meta });

const piece = (id: string, kind: Piece["kind"]): Piece => ({ id, mine: kind !== "answer", at: null, kind, text: "[Gambar 1] ini tombolnya ketutup" });
const block = (pieces: Piece[], out: string[] = []) => `${matterBlock({ task: null, name: null, state: null, pieces, left: 0 }, out)}[Gambar 1] masih sama`;
const ALL = [piece(ORDER, "order"), piece(SAID, "said"), piece(ANSWER, "answer")];

async function seed() {
  await store(ORDER, 1);
  await store(SAID, 1, 2); // the first one is the order's picture again
  await store(ANSWER, 3);
}

const labels = (text: string, images: readonly ImageBlock[] | undefined) => {
  const content = wireContent(text, images ?? []);
  return typeof content === "string" ? [] : (content as { type: string; text?: string }[]).map((b) => b.text?.startsWith("[Discussing") ? "his words" : (b.text ?? b.type));
};
/** What goes to the child for each message written while `run` runs. */
async function written(run: () => Promise<void>): Promise<Map<string, string[]>> {
  const out = new Map<string, string[]>();
  const real = ChatProcess.prototype.send;
  const spy = spyOn(ChatProcess.prototype, "send").mockImplementation(function (this: ChatProcess, text, id, images) {
    out.set(id, labels(text, images));
    return real.call(this, text, id, images);
  });
  try { await run(); } finally { spy.mockRestore(); }
  return out;
}
const BOTH = ["Image 1 from earlier message 1:", "image", "Image 2 from earlier message 2:", "image", "Image 1:", "image", "his words"];

describe("sending a Discussing again block", () => {
  test("the pictures of his quoted messages go ahead of the new one, each once, labelled as earlier", async () => {
    await seed();
    const s = setup();
    const m = await s.reg.start({ cwd: projectIn(home.home) });
    const sent = await written(async () => {
      await s.reg.send(m.id, block(ALL), NEW, "owner", stage(4), "owner", { ownerTry: true });
      await s.turnEnd(NEW);
    });
    expect(sent.get(NEW)).toEqual(BOTH);
    expect(sentRefs(NEW).map((r) => r.earlier)).toEqual([true, true, undefined]); // what the sender's bubble gets
  });

  test("a piece he took out sends no picture, and a terminal-less app turn sends none", async () => {
    await seed();
    const s = setup();
    const m = await s.reg.start({ cwd: projectIn(home.home) });
    const sent = await written(async () => {
      await s.reg.send(m.id, block(ALL, [ORDER, SAID]), NEW, "owner", [], "owner", { ownerTry: true });
      await s.turnEnd(NEW);
      await s.reg.send(m.id, block(ALL), uuid(5), "owner");
      await s.turnEnd(uuid(5));
    });
    expect([sent.get(NEW), sent.get(uuid(5))]).toEqual([[], []]);
    expect(rowsFor([NEW, uuid(5)]).size).toBe(0);
  });

  test("a message that waits in the line goes with the same labels, without rows written twice", async () => {
    await seed();
    const s = setup({ settings: { hostMaxManagers: 1 }, childCmd: BUSY });
    const b = await s.reg.start({ cwd: projectIn(home.home, "b") });
    await s.reg.stop(b.id);
    const a = await s.reg.start({ cwd: projectIn(home.home, "a") });
    await s.reg.send(a.id, "work", "u-a", "owner", [], "owner", { ownerTry: true });
    const sent = await written(async () => {
      await s.reg.send(b.id, block(ALL), NEW, "owner", stage(4), "owner", { ownerTry: true });
      expect(one(s.reg, b.id).line).toMatchObject([{ uuid: NEW, images: true }]);
      await s.reg.stop(a.id);
      await s.until(() => (one(s.reg, b.id).line ? undefined : true), "b started");
    });
    expect(sent.get(NEW)).toEqual(BOTH);
    expect(rowsFor([NEW]).get(NEW)).toHaveLength(3);
  }, 15_000);

  test("quoting that message later takes only its own pictures", async () => {
    await seed();
    const own = await store(NEW, 4);
    quotedImages(block(ALL), { uuid: NEW, ...meta }, IMAGES_MAX - own.blocks.length, () => {});
    const again = quotedImages(block([piece(NEW, "said")]), { uuid: uuid(6), ...meta }, IMAGES_MAX, () => {});
    expect(labels("t", again)).toEqual(["Image 1 from earlier message 1:", "image", "t"]);
    expect(rowsFor([uuid(6)]).get(uuid(6))).toHaveLength(1);
  });

  test("a stored file that is gone and what is over the limit are logged, and the rest goes", async () => {
    await seed();
    const logs: string[] = [];
    unlinkSync(blobPath(rowsFor([ORDER]).get(ORDER)![0]!.sha));
    const one_ = quotedImages(block(ALL), { uuid: NEW, ...meta }, IMAGES_MAX, (l) => logs.push(l));
    expect(labels("t", one_)).toEqual(["Image 2 from earlier message 2:", "image", "t"]);
    expect(logs).toHaveLength(1);
    expect(quotedImages(block(ALL), { uuid: uuid(7), ...meta }, 0, (l) => logs.push(l))).toBeUndefined();
    expect(logs.at(-1)).toContain("left out");
  });

  test("ids of nobody give no picture and no error", () => {
    expect(quotedImages(block([piece("nobody", "order")]), { uuid: NEW, ...meta }, IMAGES_MAX, () => {})).toBeUndefined();
    expect(quotedImages("plain words", { uuid: NEW, ...meta }, IMAGES_MAX, () => {})).toBeUndefined();
  });
});
