import { describe, expect, test } from "bun:test";
import { lstatSync, mkdirSync, readFileSync, statSync, symlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { addMarketEntry, removeMarketEntry } from "../src/market/market.config.ts";
import { connectMarketToken, credentialsPath, marketTokenView, readMarketCredential, removeMarketToken, saveMarketToken } from "../src/market/market.credentials.ts";
import { decide, nodePolicyFs, parseSnapshot } from "../src/policy/policy.eval.ts";
import { fakeMarket, json, MARKET_URL, pinned } from "./market.fixture.ts";
import { TOKEN } from "./market.publish.fixture.ts";
import { useTempHome } from "./test.home.ts";

const ctx = useTempHome();

describe("market credentials", () => {
  test("saved 0600 under the app dir; the view carries set, last4 and handle, never the token", () => {
    const view = saveMarketToken(`${MARKET_URL}/`, TOKEN, "ana");
    expect(view).toEqual({ set: true, last4: "cdef", handle: "ana" });
    expect(JSON.stringify(view)).not.toContain(TOKEN);
    expect(credentialsPath().startsWith(ctx.app)).toBe(true);
    if (process.platform !== "win32") expect(statSync(credentialsPath()).mode & 0o777).toBe(0o600);
    expect(readMarketCredential(MARKET_URL)?.token).toBe(TOKEN);
    expect(marketTokenView("https://other.example.com")).toEqual({ set: false, last4: null, handle: null });
  });

  test("the file is written through a fresh 0600 temp file: a symlink at its path is replaced, never written through", () => {
    if (process.platform === "win32") return;
    const outside = join(ctx.home, "outside.txt");
    writeFileSync(outside, "{}");
    mkdirSync(ctx.app, { recursive: true });
    symlinkSync(outside, credentialsPath());
    saveMarketToken(MARKET_URL, TOKEN);
    expect(readFileSync(outside, "utf8")).toBe("{}");
    expect(lstatSync(credentialsPath()).isSymbolicLink()).toBe(false);
    expect(statSync(credentialsPath()).mode & 0o777).toBe(0o600);
  });

  test("a short token shows no tail; spaces or an empty value are refused", () => {
    expect(saveMarketToken(MARKET_URL, "amk_short").last4).toBeNull();
    expect(() => saveMarketToken(MARKET_URL, "amk with space")).toThrow("not a market token");
    expect(() => saveMarketToken(MARKET_URL, "  ")).toThrow("paste the publish token");
  });

  test("removing the last token deletes the file", async () => {
    saveMarketToken(MARKET_URL, TOKEN);
    expect(removeMarketToken(MARKET_URL)).toBe(true);
    expect(removeMarketToken(MARKET_URL)).toBe(false);
    expect(await Bun.file(credentialsPath()).exists()).toBe(false);
  });

  test("connect checks the token on /v1/me with a Bearer header and keeps the handle (not the email)", async () => {
    const fake = fakeMarket();
    fake.override["GET /v1/me"] = (_u, init) => (new Headers(init?.headers).get("authorization") === `Bearer ${TOKEN}` ? json({ handle: "ana", email: "ana@example.com" }) : json({}, { status: 401 }));
    expect(await connectMarketToken(pinned(), TOKEN, { fetchFn: fake.fetchFn })).toEqual({ set: true, last4: "cdef", handle: "ana" });
    expect(await Bun.file(credentialsPath()).text()).not.toContain("ana@example.com");
    expect(fake.calls.every((c) => !c.key.includes(TOKEN))).toBe(true);
  });

  test("a refused token is not saved and the error does not repeat it", async () => {
    const fake = fakeMarket();
    fake.override["GET /v1/me"] = json({ error: { code: "unauthorized", message: "Sign in" } }, { status: 401 });
    const err = await connectMarketToken(pinned(), TOKEN, { fetchFn: fake.fetchFn }).catch((e: Error) => e);
    expect((err as Error).message).toContain("HTTP 401 unauthorized");
    expect((err as Error).message).not.toContain(TOKEN);
    expect(readMarketCredential(MARKET_URL)).toBeUndefined();
  });

  test("removing a market removes its token", async () => {
    await addMarketEntry(pinned());
    saveMarketToken(MARKET_URL, TOKEN);
    await removeMarketEntry(MARKET_URL);
    expect(readMarketCredential(MARKET_URL)).toBeUndefined();
  });
});

describe("protection hook", () => {
  const asks = (command: string, tool = "Bash") => {
    const snap = parseSnapshot(JSON.stringify({ version: 3, compiledBy: "t", configSha: "t", protect: "ask", matrix: { main: {} }, testCommands: ["bun test"], delegate: { caps: [], maxTtlMin: 60 } }));
    return decide({ tool_name: tool, tool_input: { command }, session_id: "s", cwd: ctx.home } as never, snap, nodePolicyFs).decision === "ask";
  };

  test("market publish and market token ask; a dry run, reads and help stay free", () => {
    for (const c of ["claude-manager market publish agent code-reviewer", "claude-manager market token set acme", "bun src/cli.ts market publish division qa"]) expect([c, asks(c)]).toEqual([c, true]);
    for (const c of ["claude-manager market publish agent code-reviewer --dry-run", "claude-manager market list", "claude-manager market publish --help"]) expect([c, asks(c)]).toEqual([c, false]);
  });

  test("the credentials file is a guarded secret path", () => {
    // Quoted: an unquoted `\` is an escape in a Bash command, so a bare Windows path names no such file there. PowerShell takes it bare.
    expect(asks(`cat '${credentialsPath()}'`)).toBe(true);
    expect(asks(`cat ${credentialsPath()}`, "PowerShell")).toBe(true);
  });
});
