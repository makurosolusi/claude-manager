import { describe, expect, test } from "bun:test";
import { createRedactor, SECRET_MIN } from "../src/telegram/telegram.redact.ts";

// M9: what leaves for Telegram is masked: vault values, maskText patterns and bot tokens.

const TOKEN = "123456789:AAtestTOKENtestTOKENtestTOKENtest12"; // test-only
const VAULT = "vault-secret-value"; // test-only

describe("telegram redact", () => {
  test("masks vault values, bot tokens and maskText patterns", () => {
    const redact = createRedactor(() => [VAULT]);
    const out = redact(`token ${TOKEN}, vault ${VAULT}, key sk-ant-api03-${"x".repeat(40)}`);
    expect(out).not.toContain(TOKEN);
    expect(out).not.toContain(VAULT);
    expect(out).not.toContain("sk-ant-api03");
    expect(out).toContain("***");
  });

  test("reads the vault list on each call; values shorter than SECRET_MIN are left alone", () => {
    let list: string[] = [];
    const redact = createRedactor(() => list);
    expect(redact(`a ${VAULT}`)).toContain(VAULT);
    list = [VAULT, "ab".slice(0, SECRET_MIN - 1)];
    expect(redact(`a ${VAULT} ab`)).toBe("a *** ab");
  });
});
