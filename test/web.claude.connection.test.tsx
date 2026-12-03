import { describe, expect, test } from "bun:test";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import type { ConnectionView } from "../src/claude/connection.store.ts";
import { ConnectionForm } from "../src/web/components/claude.connection.tsx";
import { blocker, draftOf, isDirty, NOTE, payload, savedText, urlProblem, type Draft } from "../src/web/lib/claude.connection.ts";

// test-only fixtures
const view = (o: Partial<ConnectionView> = {}): ConnectionView => ({ mode: "account", configured: false, baseUrl: null, tokenSet: false, tokenLast4: null, etag: "none", envApiKey: false, settingsEnv: [], ...o });
const noop = () => {};
const form = (v: ConnectionView, d: Draft, o: { readOnly?: boolean; test?: { ok: boolean; message: string } | null } = {}) =>
  renderToStaticMarkup(createElement(ConnectionForm, { view: v, draft: d, readOnly: o.readOnly ?? false, busy: false, testing: false, test: o.test ?? null, onChange: noop, onRemoveToken: noop, onTest: noop }));

describe("connection card", () => {
  test("Claude account: two radio cards, no URL or token fields, the terminal note", () => {
    const out = form(view(), draftOf(view()));
    expect(out).toContain("Claude account");
    expect(out).toContain("Custom API");
    expect(out).not.toContain("Base URL");
    expect(out).toContain(NOTE);
  });

  test("Custom API empty: URL and a password token field, Test disabled", () => {
    const v = view({ mode: "custom" });
    const out = form(v, draftOf(v));
    expect(out).toContain("Base URL");
    expect(out).toContain('type="password"');
    expect(out).toMatch(/<button[^>]*disabled[^>]*>Test connection/);
  });

  test("a saved token shows Saved and its tail with Replace and Remove, never an input", () => {
    const v = view({ mode: "custom", configured: true, baseUrl: "https://p.example.test", tokenSet: true, tokenLast4: "abcd" });
    const out = form(v, draftOf(v));
    expect(out).toContain("Saved · ends in abcd");
    expect(out).toContain("Replace");
    expect(out).toContain("Remove");
    expect(out).not.toContain('aria-label="Auth token"');
  });

  test("read-only hides Replace and Remove and disables the radios", () => {
    const v = view({ mode: "custom", configured: true, baseUrl: "https://p.example.test", tokenSet: true, tokenLast4: "abcd" });
    const out = form(v, draftOf(v), { readOnly: true });
    expect(out).not.toContain("Replace");
    expect(out).toMatch(/<input[^>]*type="radio"[^>]*disabled/);
  });

  test("a bad URL shows its reason, and a test result is announced", () => {
    const v = view({ mode: "custom" });
    expect(form(v, { mode: "custom", baseUrl: "http://proxy.example.test", token: "" })).toContain("use https");
    expect(form(v, draftOf(v), { test: { ok: false, message: "The endpoint rejected the token." } })).toContain('role="alert"');
  });
});

describe("connection card notes", () => {
  test("custom shows the token-in-environment note; account shows the API key and settings notes only when they apply", () => {
    const c = view({ mode: "custom" });
    expect(form(c, draftOf(c))).toContain("can read this token");
    const a = view({ envApiKey: true, settingsEnv: ["ANTHROPIC_BASE_URL"] });
    const out = form(a, draftOf(a));
    expect(out).toContain("ANTHROPIC_API_KEY is set in the environment");
    expect(out).toContain("define ANTHROPIC_BASE_URL under env");
    expect(form(view(), draftOf(view()))).not.toContain("define ");
  });

  test("a new host with a saved token asks for the token again and blocks Save until typed", () => {
    const saved = view({ mode: "custom", configured: true, baseUrl: "https://p.example.test", tokenSet: true, tokenLast4: "abcd" });
    const d: Draft = { mode: "custom", baseUrl: "https://other.example.test", token: "" };
    expect(form(saved, d)).toContain("Enter the token again");
    expect(blocker(saved, d)).toBe("Enter the token again for the new host");
    expect(blocker(saved, { ...d, token: "t" })).toBeNull();
    expect(payload({ ...d, mode: "account" })).toEqual({ mode: "account" });
  });
});

describe("draft logic", () => {
  const saved = view({ mode: "custom", configured: true, baseUrl: "https://p.example.test", tokenSet: true, tokenLast4: "abcd" });
  test("dirty only when something changed", () => {
    expect(isDirty(saved, draftOf(saved))).toBe(false);
    expect(isDirty(saved, { ...draftOf(saved), token: "new" })).toBe(true);
    expect(isDirty(saved, { ...draftOf(saved), mode: "account" })).toBe(true);
    expect(isDirty(view(), draftOf(view()))).toBe(false);
  });

  test("custom needs a URL and a token (typed or saved)", () => {
    expect(blocker(view(), { mode: "custom", baseUrl: "", token: "" })).toBe("Enter the base URL");
    expect(blocker(view(), { mode: "custom", baseUrl: "https://p.example.test", token: "" })).toBe("Enter the auth token");
    expect(blocker(saved, draftOf(saved))).toBeNull();
    expect(blocker(view(), { mode: "account", baseUrl: "", token: "" })).toBeNull();
  });

  test("payload omits an empty token so the saved one is kept; localhost http is fine", () => {
    expect(payload(draftOf(saved))).toEqual({ mode: "custom", baseUrl: "https://p.example.test" });
    expect(payload({ ...draftOf(saved), token: "t" })).toMatchObject({ token: "t" });
    expect(urlProblem("http://localhost:8080")).toBeNull();
    expect(savedText(view({ tokenSet: true }))).toBe("Saved");
  });
});
