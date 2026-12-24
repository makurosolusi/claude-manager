import { afterEach, beforeEach, expect, test } from "bun:test";
import { chmodSync, existsSync, mkdtempSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { binaryRelay } from "../src/mcp/mcp.relay.ts";
import { type McpTool, serveStdio, toolOk } from "../src/mcp/mcp.server.ts";

// The "binary" is a script in a temp dir, replaced by rename as an update does; the new one is a fake MCP child that logs
// its pid, arguments and every tool call.

const posix = test.skipIf(process.platform === "win32");

let dir: string;
let binary: string;
let log: string;
let localRuns: number;

const tools: McpTool[] = [{ name: "echo", description: "", inputSchema: {}, handler: async () => (localRuns++, toolOk("old")) }];
const request = (id: number) => `${JSON.stringify({ jsonrpc: "2.0", id, method: "tools/call", params: { name: "echo" } })}\n`;

const FAKE_CHILD = `
const note = (line) => appendFileSync(process.env.CM_RELAY_LOG, line + "\\n");
note("start " + process.pid + " " + process.argv.slice(2).join(" "));
for await (const line of console) {
  if (!line) continue;
  const msg = JSON.parse(line);
  if (msg.method === "tools/call") {
    note("call " + msg.id);
    if (String(msg.id) === process.env.CM_RELAY_DIE) process.exit(1);
  }
  const result = msg.method === "tools/call" ? { content: [{ type: "text", text: "new" }] } : {};
  process.stdout.write(JSON.stringify({ jsonrpc: "2.0", id: msg.id, result }) + "\\n");
}
`;

function install(source: string, mode = 0o755): void {
  const tmp = `${binary}.tmp`;
  writeFileSync(tmp, source);
  chmodSync(tmp, mode);
  renameSync(tmp, binary);
}
const update = () => install(`#!${process.execPath}\nimport { appendFileSync } from "node:fs";\n${FAKE_CHILD}`);
const logged = () => (existsSync(log) ? readFileSync(log, "utf8").trim().split("\n") : []);
const childPid = () => Number(logged()[0]!.split(" ")[1]);
const isRunning = (pid: number) => {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false; // ESRCH: gone
  }
};

/** Serves the requests one after another, running `before[i]` ahead of request i; returns the answers' texts. */
async function serve(count: number, before: Record<number, () => void> = {}): Promise<string[]> {
  const out: string[] = [];
  let answered = () => {};
  async function* input() {
    for (let i = 0; i < count; i++) {
      before[i]?.();
      const next = new Promise<void>((r) => (answered = r));
      yield request(i + 1);
      await next;
    }
  }
  const write = (line: string) => {
    const m = JSON.parse(line);
    out.push(m.result?.content[0].text ?? m.error.message);
    answered();
  };
  await serveStdio(tools, input(), write, binaryRelay(binary, ["mcp", "serve", "--manager", "m1"]));
  return out;
}

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "cm-relay-"));
  binary = join(dir, "claude-manager");
  log = join(dir, "child.log");
  process.env.CM_RELAY_LOG = log;
  localRuns = 0;
  install("old");
});
afterEach(() => {
  delete process.env.CM_RELAY_LOG;
  delete process.env.CM_RELAY_DIE;
  rmSync(dir, { recursive: true, force: true });
});

posix("an unchanged binary starts nothing", async () => {
  expect(await serve(2)).toEqual(["old", "old"]);
  expect(logged()).toEqual([]);
});

posix("after an update the new binary answers, each call once, and its child ends with the server", async () => {
  expect(await serve(3, { 1: update })).toEqual(["old", "new", "new"]);
  expect(localRuns).toBe(1);
  expect(logged()).toEqual([`start ${childPid()} mcp serve --manager m1`, "call 2", "call 3"]);
  expect(isRunning(childPid())).toBe(false);
});

posix("a second update replaces the child instead of chaining one more", async () => {
  expect(await serve(2, { 0: update, 1: update })).toEqual(["new", "new"]);
  const starts = logged().filter((l) => l.startsWith("start "));
  expect(starts).toHaveLength(2);
  for (const line of starts) expect(isRunning(Number(line.split(" ")[1]))).toBe(false);
});

posix("a new binary that can't start leaves the running code answering", async () => {
  expect(await serve(2, { 0: () => install("not runnable", 0o644) })).toEqual(["old", "old"]);
  expect(localRuns).toBe(2);
});

posix("a child that dies during a call reports it and never runs it again", async () => {
  process.env.CM_RELAY_DIE = "1";
  const [first, second] = await serve(2, { 0: update });
  expect(first).toContain("may or may not have run");
  expect(second).toBe("new"); // a fresh child takes the next call
  expect(localRuns).toBe(0);
  expect(logged().filter((l) => l.startsWith("call "))).toEqual(["call 1", "call 2"]);
});

posix("a signal to the server ends the child too", async () => {
  const server = join(dir, "server.ts");
  const src = join(import.meta.dir, "..", "src", "mcp");
  writeFileSync(server, `
import { renameSync } from "node:fs";
import { binaryRelay } from ${JSON.stringify(join(src, "mcp.relay.ts"))};
const relay = binaryRelay(${JSON.stringify(binary)}, []);
renameSync(${JSON.stringify(`${binary}.next`)}, ${JSON.stringify(binary)});
await relay.answer({ jsonrpc: "2.0", id: 1, method: "tools/call", params: {} });
console.log("ready");
setInterval(() => {}, 1000);
`);
  update();
  renameSync(binary, `${binary}.next`);
  install("old");
  const proc = Bun.spawn([process.execPath, server], { stdout: "pipe", env: process.env });
  await proc.stdout.getReader().read();
  const pid = childPid();
  expect(isRunning(pid)).toBe(true);
  proc.kill("SIGTERM");
  expect(await proc.exited).toBe(143);
  // The child is now an orphan until init reaps it, which can lag the parent's exit by a moment.
  const deadline = Date.now() + 2000;
  while (isRunning(pid) && Date.now() < deadline) await Bun.sleep(10);
  expect(isRunning(pid)).toBe(false);
});
