import { describe, expect, test } from "bun:test";
import { explainSsh } from "../src/nodes/ssh.explain.ts";
import type { SshFailKind } from "../src/nodes/nodes.view.types.ts";
import type { SshResult } from "../src/nodes/nodes.ssh.ts";

const res = (over: Partial<SshResult>): SshResult => ({ code: 255, stdout: "", stderr: "", timedOut: false, authFailed: false, ...over });

// Real ssh stderr samples (OpenSSH on macOS and Linux).
const CASES: [SshFailKind, Partial<SshResult>][] = [
  ["auth", { stderr: "bip@noc: Permission denied (publickey,password).", authFailed: true }],
  ["hostkey", { stderr: "No ED25519 host key is known for noc and you have requested strict checking.\nHost key verification failed." }],
  ["hostkey-changed", { stderr: "@@@ WARNING: REMOTE HOST IDENTIFICATION HAS CHANGED! @@@\nOffending ECDSA key in /Users/x/.ssh/known_hosts:4\nHost key verification failed." }],
  ["dns", { stderr: "ssh: Could not resolve hostname noc: nodename nor servname provided, or not known" }],
  ["timeout", { stderr: "ssh: connect to host 10.0.0.9 port 22: Operation timed out" }],
  ["timeout", { stderr: "", timedOut: true, code: 143 }],
  ["refused", { stderr: "ssh: connect to host noc port 22: Connection refused" }],
  ["network", { stderr: "ssh: connect to host noc port 22: No route to host" }],
  ["network", { stderr: "Connection closed by 10.0.0.9 port 22" }],
  ["not-installed", { code: 127, stderr: "bash: claude-manager: command not found" }],
  ["unknown", { stderr: "something odd happened" }],
];

describe("explainSsh", () => {
  test.each(CASES)("%s", (kind, over) => {
    const out = explainSsh(res(over));
    expect(out).toMatchObject({ ok: false, kind, status: null });
    expect(out.title.length).toBeGreaterThan(0);
    expect(out.fix).toBeTruthy();
  });
  test("a clean exit is ok with no kind", () => {
    expect(explainSsh(res({ code: 0 }))).toMatchObject({ ok: true, kind: null, fix: null });
  });
  test("detail is one plain line: no markup or control characters, capped", () => {
    const out = explainSsh(res({ stderr: `x\n<script>alert(1)</script>\x1b[31m ${"y".repeat(500)}` }));
    expect(out.detail).not.toMatch(/[<>\x1b]/);
    expect(out.detail!.length).toBeLessThanOrEqual(200);
  });
});
