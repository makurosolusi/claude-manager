import { beforeEach, expect, test } from "bun:test";
import { join } from "node:path";
import { resetAuthCache, type StatusRun } from "../src/claude/claude.auth.ts";
import { connectionView, saveConnection } from "../src/claude/connection.store.ts";
import { checkAuth } from "../src/commands/doctor.auth.ts";
import { useTempHome } from "./test.home.ts";
import { scriptBin } from "./test.platform.ts";

const ctx = useTempHome();
beforeEach(resetAuthCache);

// A fake claude: `auth status` prints JSON (with an e-mail that must never surface) and exits with `code`.
const fake = (code: number) => scriptBin(join(ctx.home, `claude-${code}`), `console.log(JSON.stringify({ loggedIn: ${code === 0}, authMethod: "claude.ai", email: "owner@example.test" }));\nprocess.exit(${code});\n`);

test("logged in: ok, names the account login, never the e-mail", async () => {
  const c = await checkAuth({ bin: await fake(0) });
  expect(c).toEqual({ ok: true, label: "sign-in: account login (claude.ai)" });
}, 60_000);

test("not logged in: fail with the fixes; the SSH keychain cause only on macOS over SSH", async () => {
  const bin = await fake(1);
  const plain = await checkAuth({ bin, platform: "linux", ssh: true });
  expect(plain.ok).toBe(false);
  expect(plain.label).toContain("claude setup-token");
  expect(plain.label).toContain("CLAUDE_CODE_OAUTH_TOKEN");
  expect(plain.label).toContain("Claude page");
  expect(plain.label).not.toContain("keychain");
  resetAuthCache();
  const mac = await checkAuth({ bin, platform: "darwin", ssh: true });
  expect(mac.label).toContain("SSH session on macOS");
  resetAuthCache();
  expect((await checkAuth({ bin, platform: "darwin", ssh: false })).label).not.toContain("keychain");
}, 60_000);

test("a saved custom API counts as signed in without spawning claude", async () => {
  saveConnection({ mode: "custom", baseUrl: "https://proxy.example.test", token: "tok-secret-1234" }, connectionView().etag); // test-only
  const c = await checkAuth({ bin: "/does/not/exist" });
  expect(c).toEqual({ ok: true, label: "sign-in: custom API from the Claude page" });
});

test("a status call that times out is a warn, not a hang or a fail", async () => {
  const run: StatusRun = async () => { throw new Error("timed out after 10000 ms"); };
  const c = await checkAuth({ run, bin: "claude" });
  expect(c.ok).toBe("warn");
  expect(c.label).toContain("could not be checked");
});

test("a missing claude binary is a warn", async () => {
  const run: StatusRun = async () => { throw Object.assign(new Error("spawn"), { code: "ENOENT" }); };
  expect((await checkAuth({ run, bin: "claude" })).ok).toBe("warn");
});

test("every warn ends with a Fix", async () => {
  const slow: StatusRun = async () => { throw new Error("timed out"); };
  const gone: StatusRun = async () => { throw Object.assign(new Error("spawn"), { code: "ENOENT" }); };
  expect((await checkAuth({ run: slow, bin: "claude" })).label).toContain("Fix: ");
  resetAuthCache();
  expect((await checkAuth({ run: gone, bin: "claude" })).label).toContain("Fix: ");
});
