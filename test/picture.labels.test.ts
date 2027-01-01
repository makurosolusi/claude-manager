import { describe, expect, test } from "bun:test";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { resolvePage } from "../src/attachments/attachments.resolve.ts";
import { putBlob, recordRows } from "../src/attachments/attachments.store.ts";
import { sha256Of } from "../src/attachments/attachments.blocks.ts";
import { mapLine, newMapState } from "../src/host/chat.events.ts";
import { parseEntry } from "../src/ingest/ingest.parser.ts";
import { readPage } from "../src/managers/transcript.read.ts";
import { lastOrder } from "../src/policy/state.checkpoint.ts";
import { promptLine } from "../src/server/session.title.ts";
import { lastOwnerText } from "../src/voice/voice.owner.ts";
import { useTempHome } from "./test.home.ts";

// The labels the host adds for the model ("Image 1:") never read as the owner's words: not in the live chat, the transcript
// page, the stored prompts (titles, search), the language check or the checkpoint. The lines have the shape claude 2.1.345 wrote.

const home = useTempHome();
const SID = "4b0cf840-1111-4222-8333-444455557777"; // test-only session id
const PNG = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg=="; // test-only 1x1 PNG
const SAID = "the button in [Image 1], like [Image 2]";
const label = (text: string) => ({ type: "text", text });
const img = { type: "image", source: { type: "base64", media_type: "image/png", data: PNG } };
const LABELLED = [label("Image 1 from earlier message 1:"), img, label("Image 1:"), img, label("Image 2 (login page.png):"), img, label(SAID)];
const line = (content: unknown, uuid = "u1") => ({ type: "user", uuid, timestamp: "2026-12-23T10:00:00Z", message: { role: "user", content } });

function transcript(...lines: object[]): string {
  const dir = join(home.claude, "projects", "-tmp-proj");
  mkdirSync(dir, { recursive: true });
  const path = join(dir, `${SID}.jsonl`);
  writeFileSync(path, lines.map((l) => `${JSON.stringify(l)}\n`).join(""));
  return path;
}

describe("the picture labels are not the owner's words", () => {
  test("in the echo of a live turn, which tells this message's images from the ones carried along", () => {
    const e = mapLine({ ...line(LABELLED), isReplay: true }, newMapState());
    expect(e).toMatchObject({ type: "user", text: SAID });
    expect((e as { images: { earlier?: boolean }[] }).images.map((i) => i.earlier)).toEqual([true, undefined, undefined]);
  });

  test("on the transcript page, also with the stored images swapped in", () => {
    const path = transcript(line(LABELLED));
    const page = readPage(path, { showUserText: true });
    expect(page.items.map((m) => m.text)).toEqual([SAID]);
    expect(page.items[0]!.images!.map((i) => i.earlier)).toEqual([true, undefined, undefined]);
    const bytes = Buffer.from(PNG, "base64");
    putBlob(sha256Of(bytes), bytes);
    recordRows([0, 1, 2].map((idx) => ({ uuid: "u1", idx, manager_id: "m", session_id: SID, kind: "user" as const, sha: sha256Of(bytes), mime: "image/png", name: null, bytes: bytes.length, by: "loopback", at: 1 })));
    expect(resolvePage(page, SID).items[0]!.images!.map((i) => [i.key, i.earlier])).toEqual([[sha256Of(bytes), true], [sha256Of(bytes), undefined], [sha256Of(bytes), undefined]]);
  });

  test("in the stored prompt that titles and search read", () => {
    expect(parseEntry({ ...line(LABELLED), sessionId: SID }, { sessionId: SID, agentId: null, storePromptText: true } as never).prompt?.text).toBe(SAID);
  });

  test("in the language check and the checkpoint's last order", () => {
    const path = transcript(line(LABELLED));
    expect(lastOwnerText(path)).toBe(SAID);
    expect(lastOrder(path)).toBe(SAID);
  });

  test("an older turn, and words that only look like a label, read as before", () => {
    const older = readPage(transcript(line([img, label(SAID)]), line([label("Image 1:"), label("no picture follows")], "u2"), line([label("see Image 1:"), img, label("x")], "u3"), line("Image 1:", "u4")), { showUserText: true });
    expect(older.items.map((m) => m.text)).toEqual([SAID, "Image 1:\nno picture follows", "see Image 1:\nx", "Image 1:"]);
  });
});

test("marks alone name no chat, nor do marks before the words; a sentence keeps its marks", () => {
  expect(promptLine("[Image 1] [gambar 2]")).toBe("");
  expect(promptLine("[Gambar 1]  tlg cek jdwal")).toBe("tlg cek jdwal");
  expect(promptLine(SAID)).toBe(SAID);
});
