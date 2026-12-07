import { describe, expect, test } from "bun:test";
import { AGENT_FILE_MAX_BYTES, DAMAGED, NOT_AGENT_FILE, parseAgentFile, TOO_BIG } from "../src/agentfile/agentfile.parse.ts";
import { agentFileObj, agentFileText, fileEntry, toText } from "./agentfile.fixture.ts";
import { sha256Hex } from "../src/market/contract/contract.signature.ts";
import { SCRIPT } from "./market.bundle.fixture.ts";

const parse = (text: string) => () => parseAgentFile(text, "3.16.0");

describe("parseAgentFile", () => {
  test("round trip: a valid file parses to exactly its content", () => {
    const obj = agentFileObj();
    expect(parseAgentFile(toText(obj))).toEqual(obj as never);
  });

  test("a leading BOM and CRLF line endings in the envelope are accepted", () => {
    const text = agentFileText();
    expect(parseAgentFile(`﻿${text}`).name).toBe("shot");
    const crlf = parseAgentFile(text.replace(/\n/g, "\r\n"));
    expect(crlf.files.find((f) => f.path === "scripts/shot.mjs")!.content).toBe(SCRIPT(1)); // content is JSON-escaped: untouched
  });

  test("an unknown key is refused (fail closed), at the top level and in a file entry", () => {
    expect(parse(toText({ ...agentFileObj(), extra: 1 }))).toThrow(/unknown key "extra"/);
    const obj = agentFileObj();
    (obj.files as Record<string, unknown>[])[0]!.owner = "x";
    expect(parse(toText(obj))).toThrow(/unknown key "owner"/);
  });

  test("formatVersion 2 says which client it needs", () => {
    expect(parse(toText({ ...agentFileObj(), formatVersion: 2, minClientVersion: "4.0.0", newThing: true }))).toThrow(
      "This agent file needs claude-manager ≥ 4.0.0 (you have 3.16.0). Run claude-manager update.",
    );
  });

  test("a sha mismatch names the damaged file", () => {
    const obj = agentFileObj();
    const files = obj.files as ReturnType<typeof fileEntry>[];
    files[1] = { ...files[1]!, content: SCRIPT(2) }; // same size, other bytes
    expect(parse(toText(obj))).toThrow("damaged: scripts/shot.mjs does not match its checksum");
  });

  test("a truncated file is damaged, not foreign", () => {
    const text = agentFileText();
    expect(parse(text.slice(0, text.length / 2))).toThrow(DAMAGED);
  });

  test("over 4 MiB is refused", () => {
    expect(parse("x".repeat(AGENT_FILE_MAX_BYTES + 1))).toThrow(TOO_BIG);
  });

  test("AppleDouble bytes and a Humanloop YAML .agent are not ours", () => {
    const appleDouble = new TextDecoder().decode(new Uint8Array([0, 5, 22, 7, 0, 2, 0, 0, ...new TextEncoder().encode("Mac OS X        "), 0, 0, 0xff]));
    expect(parse(appleDouble)).toThrow(NOT_AGENT_FILE);
    expect(parse("---\nmodel: gpt-4o\ntemperature: 0.7\n---\n<system>You help.</system>\n")).toThrow(NOT_AGENT_FILE);
    expect(parse(JSON.stringify({ format: "other" }))).toThrow(NOT_AGENT_FILE);
  });

  test("a bad bundle path is refused", () => {
    const obj = agentFileObj();
    (obj.files as unknown[]).push(fileEntry("scripts/../x.mjs", "x"));
    expect(parse(toText(obj))).toThrow(/files\[2\]\.path: segment starts with a dot/);
  });

  test("a forbidden SKILL.md key is refused", () => {
    const skill = "---\nname: shot\ndescription: Steps\nallowed-tools: Bash\n---\nbody\n";
    expect(parse(agentFileText({ files: { "SKILL.md": skill } }))).toThrow(/"allowed-tools" is not allowed/);
  });

  test("a signed file whose content differs from its manifest is damaged", () => {
    const obj = agentFileObj();
    const files = (obj.files as ReturnType<typeof fileEntry>[]).map(({ content: _c, ...f }) => f);
    const manifest = { id: "acme/shot", version: "1.0.0", sha256: "0".repeat(64), size: 1, tools: ["Read"], createdAt: "2026-12-01T00:00:00Z", keyId: "k", files, signature: Buffer.alloc(64).toString("base64") };
    expect(parse(toText({ ...obj, market: { url: "https://bundle.example.com", manifest } }))).toThrow(/does not match its signed manifest/);
  });

  test("a bundled agent must name itself in its front matter, signed or not", () => {
    const agent = "---\ndescription: Takes screenshots\nskills: shot\n---\nYou take screenshots.\n";
    for (const signed of [false, true]) {
      const obj = agentFileObj({ agent });
      if (signed) {
        const files = (obj.files as ReturnType<typeof fileEntry>[]).map(({ content: _c, ...f }) => f);
        const manifest = { id: "acme/shot", version: "1.0.0", sha256: sha256Hex(agent), size: new TextEncoder().encode(agent).byteLength, tools: ["Read"], createdAt: "2026-12-01T00:00:00Z", keyId: "k", files, signature: Buffer.alloc(64).toString("base64") };
        obj.market = { url: "https://bundle.example.com", manifest };
      }
      expect(parse(toText(obj))).toThrow(/no name in its front matter/);
    }
  });
});
