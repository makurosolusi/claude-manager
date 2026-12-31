import { describe, expect, test } from "bun:test";
import { readRegistration } from "../src/web/lib/chats.paste.ts";

const HASH = "0123456789abcdef0123456789abcdef";
const OTHER = "fedcba9876543210fedcba9876543210";

describe("readRegistration", () => {
  test("behind the labels, with or without colons, over line breaks, any case", () => {
    expect(readRegistration(`App configuration\nApp api_id:\n  1234567\nApp api_hash:\n${HASH}\nProduction key ${OTHER}\n443`)).toEqual({ id: 1234567, hash: HASH });
    expect(readRegistration(`app API_ID 42 APP api_HASH ${HASH.toUpperCase()}`)).toEqual({ id: 42, hash: HASH });
  });
  test("a hash shown as dots is not replaced by another one on the page", () => {
    expect(readRegistration(`App api_id: 1234567\nApp api_hash: ••••••••\n${OTHER}`)).toEqual({ id: 1234567, hash: null });
  });
  test("without labels: a lone line of digits and a lone word of 32 hex digits", () => {
    expect(readRegistration(" 1234567 \r\n")).toEqual({ id: 1234567, hash: null });
    expect(readRegistration(`my hash is ${HASH}.`)).toEqual({ id: null, hash: HASH });
    expect(readRegistration(`1234567\n${HASH}`)).toEqual({ id: 1234567, hash: HASH });
  });
  test("nothing that can be trusted", () => {
    for (const text of ["", "App title and short name", "123", "1234567890123", "call 1234567 now", `${HASH}a`, `${HASH} ${OTHER}`, "1234567\n7654321", "App api_id: 1234567890123"])
      expect([text, readRegistration(text)]).toEqual([text, { id: null, hash: null }]);
  });
});
