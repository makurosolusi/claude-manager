import { afterEach, describe, expect, test } from "bun:test";
import type { AuthView } from "../src/claude/claude.auth.types.ts";
import { cancelLogin, getAuth, signInStep, startLogin } from "../src/web/lib/claude.auth.ts";
import { ManagersApiError } from "../src/web/lib/managers.client.ts";

const view = (state: AuthView["state"], login: Partial<AuthView["login"]> = {}): AuthView => ({ state, method: null, checkedAt: "2026-12-03T10:00:00Z", login: { state: "idle", url: null, ...login } }); // test-only
const apiErr = (code: string) => new ManagersApiError("POST", "/api/claude/auth/login", 403, "x", false, false, code);

describe("signInStep", () => {
  test("maps the view to the sheet's step", () => {
    expect(signInStep(null)).toBe("ready");
    expect(signInStep(view("signed-out"))).toBe("ready");
    expect(signInStep(view("signed-out", { state: "cancelled" }))).toBe("ready");
    expect(signInStep(view("signed-out", { state: "waiting", url: "https://claude.ai/x" }))).toBe("waiting");
    expect(signInStep(view("signed-out", { state: "failed", reason: "exited" }))).toBe("failed");
    expect(signInStep(view("signed-out", { state: "failed", reason: "timeout" }))).toBe("timeout");
    expect(signInStep(view("signed-in", { state: "done" }))).toBe("done");
    expect(signInStep(view("signed-in"))).toBe("done");
    expect(signInStep(view("connection"))).toBe("connection");
    expect(signInStep(view("missing"))).toBe("missing");
  });

  test("a request error code wins over the view", () => {
    expect(signInStep(view("signed-out"), apiErr("local-only"))).toBe("local-only");
    expect(signInStep(view("signed-out"), apiErr("connection"))).toBe("connection");
    expect(signInStep(view("signed-out"), apiErr("claude-missing"))).toBe("missing");
    expect(signInStep(view("signed-out"), new Error("boom"))).toBe("ready");
  });
});

describe("requests", () => {
  const real = globalThis.fetch;
  afterEach(() => void (globalThis.fetch = real));

  test("getAuth, startLogin and cancelLogin hit the auth routes with the right methods", async () => {
    const seen: string[] = [];
    globalThis.fetch = (async (path: string, init?: RequestInit) => {
      if (path === "/api/session") return Response.json({ token: "t".repeat(64), readOnly: false });
      seen.push(`${init?.method} ${path}`);
      return Response.json(view("signed-out"));
    }) as never;
    await getAuth();
    await startLogin();
    await cancelLogin();
    expect(seen).toEqual(["GET /api/claude/auth", "POST /api/claude/auth/login", "POST /api/claude/auth/login/cancel"]);
  });
});
