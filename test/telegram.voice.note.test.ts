import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { createTgApi } from "../src/telegram/telegram.api.ts";
import { sendNote } from "../src/telegram/telegram.outbox.ts";
import { fakeError, startFakeTelegram, type FakeTelegram } from "./telegram.fake.ts";

let fake: FakeTelegram;
beforeEach(() => void (fake = startFakeTelegram()));
afterEach(() => fake.stop());

const deps = () => ({ api: () => createTgApi(fake.token, fake.url), chatId: () => 42 });
const clip = () => new Blob(["audio"], { type: "audio/mpeg" });

describe("sendNote", () => {
  test("uploads the voice as a silent reply without a caption", async () => {
    expect(await sendNote(deps(), clip(), "voice.mp3", { replyTo: 7, silent: true })).toBeGreaterThan(0);
    const [call] = fake.callsTo("sendVoice");
    expect(call!.params).toMatchObject({ chat_id: "42", disable_notification: "true", reply_parameters: { message_id: 7, allow_sending_without_reply: true } });
    expect((call!.params.voice as File).name).toBe("voice.mp3");
    expect(call!.params.caption).toBeUndefined();
  });

  test("sends no reply or silent fields unless asked", async () => {
    await sendNote(deps(), clip(), "voice.mp3");
    expect(Object.keys(fake.callsTo("sendVoice")[0]!.params).sort()).toEqual(["chat_id", "voice"]);
  });

  test("a refusal and a missing pairing are thrown", async () => {
    fake.script("sendVoice", fakeError.server());
    await expect(sendNote(deps(), clip(), "voice.mp3")).rejects.toThrow();
    await expect(sendNote({ ...deps(), chatId: () => null }, clip(), "voice.mp3")).rejects.toThrow("no paired owner");
  });
});
