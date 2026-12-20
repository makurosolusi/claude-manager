import { describe, expect, test } from "bun:test";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
import { listFromInput } from "../src/claude/connections.input.ts";
import { connectionPath, emptyList, loadList, readList, writeList } from "../src/claude/connection.store.ts";
import { backupsView, restoreBackup, viewOfLoaded } from "../src/claude/connections.view.ts";
import { listBackupFiles } from "../src/claude/connection.backup.ts";
import { useTempHome } from "./test.home.ts";

useTempHome();
const URL_OK = "https://proxy.example.test"; // test-only
const SECRET = "sk-test-secret-token-abcd"; // test-only
const MODELS = { opus: "gpt-6.2-sol", sonnet: "gpt-5.5", haiku: "gpt-5.4-mini" };
const tok = (extra: Record<string, unknown> = {}) => ({ name: "A", kind: "token", baseUrl: URL_OK, token: SECRET, ...extra });
const body = (entries: unknown[]) => ({ mode: "auto" as const, entries });
const save = (entries: unknown[]) => {
  const { list, etag } = loadList();
  writeList(listFromInput(body(entries), list), etag);
  return readList();
};
const msg = (fn: () => unknown) => {
  try {
    fn();
  } catch (e) {
    return (e as Error).message;
  }
  return "";
};

describe("connection api and models fields", () => {
  test("a PUT round trip keeps api and models in the file, the list and the view", () => {
    const list = save([tok({ api: "openai", models: MODELS })]);
    expect(list.entries[0]!.api).toBe("openai");
    expect(list.entries[0]!.models).toEqual(MODELS);
    expect(JSON.parse(readFileSync(connectionPath(), "utf8")).entries[0].models).toEqual(MODELS);
    const view = viewOfLoaded(loadList());
    expect(view.entries[0]!.api).toBe("openai");
    expect(view.entries[0]!.models).toEqual(MODELS);
    expect(JSON.stringify(view)).not.toContain(SECRET);
  });

  test("an entry sent without the fields defaults to anthropic and no models; an edit without them keeps the old values", () => {
    expect(save([tok()]).entries[0]).toMatchObject({ api: "anthropic" });
    expect(readList().entries[0]!.models).toBeUndefined();
    const id = save([tok({ api: "openai", models: MODELS })]).entries[0]!.id;
    const kept = save([{ id, name: "A", kind: "token", baseUrl: URL_OK }]).entries[0]!;
    expect(kept.api).toBe("openai");
    expect(kept.models).toEqual(MODELS);
    expect(save([{ id, name: "A", kind: "token", baseUrl: URL_OK, models: null }]).entries[0]!.models).toBeUndefined();
  });

  test("an old file without the fields reads as anthropic and null", () => {
    mkdirSync(dirname(connectionPath()), { recursive: true });
    const entry = { id: "old1", name: "Old", kind: "token", baseUrl: URL_OK, token: SECRET, tokenSetAt: "2026-01-01T00:00:00.000Z" };
    writeFileSync(connectionPath(), JSON.stringify({ version: 2, mode: "auto", setAt: "2026-01-01T00:00:00.000Z", source: "ui", entries: [entry] }));
    const view = viewOfLoaded(loadList());
    expect(view.entries[0]).toMatchObject({ api: "anthropic", models: null });
  });

  test("a stored bad api or models value is dropped on read, not fatal", () => {
    mkdirSync(dirname(connectionPath()), { recursive: true });
    const entry = { id: "bad1", name: "Bad", kind: "token", baseUrl: URL_OK, token: SECRET, tokenSetAt: "", api: "grpc", models: { opus: "a b" } };
    writeFileSync(connectionPath(), JSON.stringify({ version: 2, mode: "auto", setAt: "", source: "ui", entries: [entry] }));
    expect(readList().entries[0]).not.toHaveProperty("api");
    expect(readList().entries[0]).not.toHaveProperty("models");
  });

  test("a bad api or models value is rejected naming the field", () => {
    const prev = emptyList();
    expect(msg(() => listFromInput(body([tok({ api: "grpc" })]), prev))).toContain("api:");
    expect(msg(() => listFromInput(body([tok({ models: "gpt" })]), prev))).toContain("models:");
    expect(msg(() => listFromInput(body([tok({ models: { opus: "a b" } })]), prev))).toContain("models:");
    expect(msg(() => listFromInput(body([tok({ models: { opus: "x".repeat(201) } })]), prev))).toContain("models:");
    expect(msg(() => listFromInput(body([tok({ models: { mega: "x" } })]), prev))).toContain("models:");
    expect(msg(() => listFromInput(body([tok({ models: { opus: "" } })]), prev))).toContain("models:");
  });

  test("a login entry ignores both fields", () => {
    const list = save([{ name: "Me", kind: "login", api: "openai", models: MODELS }]);
    expect(list.entries[0]).not.toHaveProperty("api");
    expect(list.entries[0]).not.toHaveProperty("models");
    expect(viewOfLoaded(loadList()).entries[0]).toMatchObject({ api: "anthropic", models: null });
  });

  test("backup and restore keep the fields", () => {
    save([tok({ api: "openai", models: MODELS })]);
    save([tok({ name: "B" })]); // backs up the first list's text
    const backup = listBackupFiles()[0]!;
    expect(backupsView()).toHaveLength(1);
    restoreBackup(backup.id, loadList().etag);
    expect(readList().entries[0]).toMatchObject({ api: "openai", models: MODELS });
  });
});
