import { describe, expect, test } from "bun:test";
import { existsSync, mkdirSync, readFileSync, readdirSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { PolicyFloors } from "../src/web/components/policy.floors.tsx";
import { handlePrompt } from "../src/commands/hook.prompt.ts";
import { ordersCommand } from "../src/commands/orders.command.ts";
import { loadConfig } from "../src/config/config.store.ts";
import { install } from "../src/install/install.service.ts";
import { resolveTarget } from "../src/install/install.target.ts";
import { applyPolicy } from "../src/policy/policy.apply.ts";
import { liftMarkerPath, listOrders, orderPath, readLiftMarker, writeLiftMarker, writeOrder } from "../src/policy/policy.orders.ts";
import { policySnapshotPath } from "../src/policy/policy.paths.ts";
import { applyPreset } from "../src/policy/policy.service.ts";
import { useTempHome } from "./test.home.ts";

const ctx = useTempHome();
const S = "11111111-2222-4333-8444-555555555555"; // test-only session id
const PROMPT = "tolong push ke origin dan buat release v1.0.0";
const NOW = new Date("2026-11-29T10:00:00Z");
const audit = () => (existsSync(join(ctx.app, "policy-audit.jsonl")) ? readFileSync(join(ctx.app, "policy-audit.jsonl"), "utf8").split("\n").filter(Boolean) : []);
const askRules = () => (JSON.parse(readFileSync(join(ctx.claude, "settings.json"), "utf8")).permissions?.ask ?? []) as string[];
const captured = async (fn: () => unknown) => {
  const lines: string[] = [];
  const log = console.log;
  console.log = (...a: unknown[]) => void lines.push(a.join(" "));
  try {
    await fn();
  } finally {
    console.log = log;
  }
  return lines;
};
const snapshot = () => {
  mkdirSync(ctx.app, { recursive: true });
  writeFileSync(policySnapshotPath(), "{}");
};

describe("hook user-prompt-submit", () => {
  test("an order is written 0600 with the prompt hash only, plus one audit line; a sync is asked for once verified", async () => {
    snapshot();
    let syncs = 0;
    // test-only: the typed record of this prompt, as Claude Code writes it (promptId = the hook's prompt_id).
    const transcript_path = join(ctx.claude, "projects", "-p", `${S}.jsonl`), prompt_id = "aaaaaaaa-1111-4222-8333-444444444444";
    mkdirSync(join(ctx.claude, "projects", "-p"), { recursive: true });
    writeFileSync(transcript_path, `${JSON.stringify({ type: "user", promptId: prompt_id, origin: { kind: "human" }, promptSource: "typed", message: { role: "user", content: PROMPT } })}\n`);
    const input = { session_id: S, prompt: PROMPT, permission_mode: "default", transcript_path, prompt_id };
    expect(await handlePrompt(input, { now: NOW, sync: () => syncs++, verifyWaitMs: 0 })).toEqual(["push", "release"]);
    const path = orderPath(S)!;
    expect(statSync(path).mode & 0o777).toBe(0o600);
    expect(statSync(join(ctx.app, "orders")).mode & 0o777).toBe(0o700);
    const text = readFileSync(path, "utf8");
    expect(JSON.parse(text).remote).toBe("origin");
    expect(JSON.parse(text).prompt_hash).toBe(new Bun.CryptoHasher("sha256").update(PROMPT).digest("hex"));
    expect(text).not.toContain(PROMPT);
    expect(text).not.toContain("tolong");
    const lines = audit();
    expect(lines).toHaveLength(1);
    expect(JSON.parse(lines[0]!)).toMatchObject({ kind: "order", actions: ["push", "release"], session_id: S, decision: "allow", rule: "order:push+release" });
    expect(lines[0]).not.toContain("origin");
    expect(syncs).toBe(1);
    expect(JSON.parse(readFileSync(path, "utf8")).verified).toBe(true);
  });

  test("no order for questions, negations, host notes or a bad session id; merge and an unverified order need no sync", async () => {
    snapshot();
    let syncs = 0;
    const sync = () => syncs++;
    for (const prompt of ["sudah push?", "jangan push", "[claude-manager] Owner approved: coder.push. Retry the blocked step."]) {
      expect(await handlePrompt({ session_id: S, prompt }, { now: NOW, sync })).toEqual([]);
    }
    expect(await handlePrompt({ session_id: "../evil", prompt: "push" }, { now: NOW, sync })).toEqual([]);
    expect(await handlePrompt({ session_id: S, prompt: "merge sekarang" }, { now: NOW, sync })).toEqual(["merge"]);
    expect(await handlePrompt({ session_id: S, prompt: "push" }, { now: NOW, sync })).toEqual(["push"]); // no transcript: rejected
    expect([syncs, existsSync(join(ctx.app, "evil.json"))]).toEqual([0, false]);
  });

  test("without a compiled policy nothing syncs; an expired lift marker asks for one on the next prompt", async () => {
    let syncs = 0;
    const sync = () => syncs++;
    await handlePrompt({ session_id: S, prompt: "push" }, { now: NOW, sync });
    expect(syncs).toBe(0);
    snapshot();
    writeLiftMarker("2026-11-29T09:59:00.000Z");
    await handlePrompt({ session_id: S, prompt: "hello" }, { now: NOW, sync });
    writeLiftMarker("2026-11-29T10:30:00.000Z");
    await handlePrompt({ session_id: S, prompt: "hello" }, { now: NOW, sync });
    expect(syncs).toBe(1);
  });
});

describe("orders CLI", () => {
  test("list shows active orders; clear revokes them", async () => {
    expect(await captured(() => ordersCommand.run([]))).toEqual(["No active owner orders."]);
    writeOrder(S, ["push", "release"], { source: "host" });
    const [line] = await captured(() => ordersCommand.run(["list"]));
    expect(line).toStartWith("push, release until ");
    expect(line).toContain(`(session ${S.slice(0, 8)})`);
    const json = JSON.parse((await captured(() => ordersCommand.run(["--json"]))).join("\n"));
    expect(json.orders[0]).toMatchObject({ session: S, order: { actions: ["push", "release"] } });
    expect(await captured(() => ordersCommand.run(["clear"]))).toEqual(["Revoked 1 owner order(s)."]);
    expect(listOrders()).toEqual([]);
    await expect(ordersCommand.run(["nope"])).rejects.toThrow("orders: unknown arguments");
  });
});

describe("dashboard floors panel", () => {
  test("names each active order with its expiry and session", () => {
    const html = renderToStaticMarkup(createElement(PolicyFloors, { orders: [{ session: S, actions: ["push"], until: new Date(2026, 10, 29, 14, 32).toISOString() }] }));
    expect(html).toContain(`Owner orders: push until 14:32 (session ${S.slice(0, 8)})`);
    expect(renderToStaticMarkup(createElement(PolicyFloors, {}))).not.toContain("Owner orders");
  });
});

describe("settings ask rules follow the orders", () => {
  test("an active push order drops the push-family ask rules (rm -r stays); clear brings them back", async () => {
    await install(resolveTarget("user"), await loadConfig());
    await applyPolicy((c) => applyPreset(c, "balanced", "user"));
    expect(askRules()).toContain("Bash(git push *)");
    expect(existsSync(liftMarkerPath())).toBe(false);
    writeOrder(S, ["push"], { source: "host" });
    await captured(() => ordersCommand.run(["sync"]));
    expect(askRules()).not.toContain("Bash(git push *)");
    expect(askRules()).not.toContain("Bash(gh release *)");
    expect(askRules()).toContain("Bash(rm -rf *)");
    expect(readLiftMarker()).toBe(listOrders()[0]!.order.until);
    expect(statSync(liftMarkerPath()).mode & 0o777).toBe(0o600);
    await captured(() => ordersCommand.run(["clear"]));
    expect(askRules()).toContain("Bash(git push *)");
    expect(existsSync(liftMarkerPath())).toBe(false);
    expect(readdirSync(join(ctx.app, "orders"))).toEqual([]);
  });

  test("a merge-only order keeps the ask rules", async () => {
    await install(resolveTarget("user"), await loadConfig());
    writeOrder(S, ["merge"], { source: "host" });
    await applyPolicy((c) => applyPreset(c, "balanced", "user"));
    expect(askRules()).toContain("Bash(git push *)");
  });
});
