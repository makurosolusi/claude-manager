import { statSync } from "node:fs";
import { MCP_PROTOCOL_VERSIONS } from "./mcp.server.ts";

// An update replaces the binary on disk while a running claude keeps its `mcp serve` child, which is still the old code
// (and refuses a database the new version has migrated). A stdio server can't be swapped under its client, so the old one
// stays and hands the tool requests to the binary now on disk, run as its own child with the same arguments and env.
// It decides BEFORE a tool runs, so no call ever runs twice; if the new binary can't start, the old code answers.

/** How long a new child may take to answer `initialize` before the old code answers instead. */
const HANDSHAKE_TIMEOUT_MS = 10_000;
const HANDSHAKE_ID = "claude-manager-relay";
const RELAYED = new Set(["tools/list", "tools/call"]);
const SIGNALS = { SIGHUP: 129, SIGINT: 130, SIGTERM: 143 } as const;

export interface McpRelay {
  /** The new binary's answer to this message, or undefined when the running code must answer it. */
  answer(msg: unknown): Promise<object | undefined>;
  /** Ends the child once it has answered what it was given. */
  close(): Promise<void>;
}

type Rpc = { id?: unknown; method?: unknown };
interface Child {
  /** The binary this child was started from. */
  stamp: string;
  pid: number;
  alive(): boolean;
  request(msg: Rpc): Promise<object>;
  end(): Promise<void>;
  kill(): void;
}

/** Changes whenever another file is put at `path` (or it is rewritten); undefined while it can't be read. */
function stampOf(path: string): string | undefined {
  try {
    const s = statSync(path);
    return `${s.dev}:${s.ino}:${s.size}:${s.mtimeMs}`;
  } catch {
    return undefined; // between two renames of a replace: nothing to switch to yet
  }
}

/** Spawns `binary args` and speaks newline JSON-RPC to it, matching answers to requests by id. */
function spawnChild(binary: string, args: string[], stamp: string): Child {
  const proc = Bun.spawn([binary, ...args], { stdin: "pipe", stdout: "pipe", stderr: "inherit", env: process.env });
  const pending = new Map<string, { resolve: (m: object) => void; reject: (e: Error) => void }>();
  let alive = true;
  const read = async () => {
    const decoder = new TextDecoder();
    let buf = "";
    for await (const chunk of proc.stdout) {
      buf += decoder.decode(chunk, { stream: true });
      let nl: number;
      while ((nl = buf.indexOf("\n")) >= 0) {
        const msg = JSON.parse(buf.slice(0, nl)) as Rpc & object;
        buf = buf.slice(nl + 1);
        const key = JSON.stringify(msg.id);
        pending.get(key)?.resolve(msg);
        pending.delete(key);
      }
    }
  };
  const fail = (reason: string) => {
    alive = false;
    for (const p of pending.values()) p.reject(new Error(reason));
    pending.clear();
  };
  void read().then(
    () => fail(`${binary} (pid ${proc.pid}) ended without answering`),
    (err) => {
      proc.kill();
      fail(`reading from ${binary} (pid ${proc.pid}): ${(err as Error).message}`);
    },
  );
  return {
    stamp,
    pid: proc.pid,
    alive: () => alive && proc.exitCode === null,
    request: (msg) =>
      new Promise((resolve, reject) => {
        if (!alive) return reject(new Error(`${binary} (pid ${proc.pid}) has ended`));
        pending.set(JSON.stringify(msg.id), { resolve, reject });
        proc.stdin.write(`${JSON.stringify(msg)}\n`);
        proc.stdin.flush();
      }),
    end: async () => {
      await proc.stdin.end();
      await proc.exited;
    },
    kill: () => proc.kill(),
  };
}

/** Starts a child and proves it speaks MCP; throws (with the child killed) when it doesn't. */
async function startChild(binary: string, args: string[], stamp: string, timeoutMs: number): Promise<Child> {
  const child = spawnChild(binary, args, stamp);
  const timer = setTimeout(() => child.kill(), timeoutMs);
  try {
    const out = await child.request({ jsonrpc: "2.0", id: HANDSHAKE_ID, method: "initialize", params: { protocolVersion: MCP_PROTOCOL_VERSIONS[0] } } as Rpc);
    if (!("result" in out)) throw new Error("initialize was refused");
    return child;
  } catch (err) {
    child.kill();
    throw new Error(`start ${binary} as the new MCP server: ${(err as Error).message}`, { cause: err });
  } finally {
    clearTimeout(timer);
  }
}

/** Relays to `binary` (the path this process was started from) once the file there is no longer the one it started as. */
export function binaryRelay(binary: string, args: string[], timeoutMs: number = HANDSHAKE_TIMEOUT_MS): McpRelay {
  const startedAs = stampOf(binary);
  const children = new Set<Child>();
  let current: { stamp: string; child: Promise<Child | undefined> } | undefined;

  const killAll = () => children.forEach((c) => c.kill());
  const onSignal = Object.entries(SIGNALS).map(([signal, code]) => [signal, () => (killAll(), process.exit(code))] as const);
  const watch = () => {
    process.on("exit", killAll);
    for (const [signal, handler] of onSignal) process.on(signal, handler);
  };
  const unwatch = () => {
    process.off("exit", killAll);
    for (const [signal, handler] of onSignal) process.off(signal, handler);
  };

  const start = async (stamp: string): Promise<Child | undefined> => {
    try {
      const child = await startChild(binary, args, stamp, timeoutMs);
      if (!children.size) watch();
      children.add(child);
      return child;
    } catch (err) {
      console.error(`${(err as Error).message}; the running version keeps answering`);
      return undefined; // remembered for this stamp: the next update tries again
    }
  };

  /** The child for the binary now on disk; one start per new binary, or after the last child died. */
  const childFor = async (stamp: string): Promise<Child | undefined> => {
    const known = current;
    if (known?.stamp === stamp) {
      const child = await known.child;
      if (!child || child.alive()) return child;
      if (current !== known) return childFor(stamp);
    }
    const next = { stamp, child: start(stamp) };
    const previous = current?.child;
    current = next;
    void previous?.then((c) => c?.end()); // it finishes what it was given, then exits
    return next.child;
  };

  return {
    async answer(msg) {
      const { id, method } = (msg ?? {}) as Rpc;
      if (id === undefined || typeof method !== "string" || !RELAYED.has(method)) return undefined;
      const stamp = stampOf(binary);
      if (!stamp || stamp === startedAs) return undefined;
      const child = await childFor(stamp);
      if (!child) return undefined;
      try {
        return await child.request(msg as Rpc);
      } catch (err) {
        // It was handed over, so it may have run: report it, never run it again.
        const text = `the updated claude-manager (pid ${child.pid}) stopped before answering, so this may or may not have run: ${(err as Error).message}`;
        return { jsonrpc: "2.0", id, error: { code: -32603, message: text } };
      }
    },
    async close() {
      await Promise.all([...children].map((c) => c.end()));
      unwatch();
    },
  };
}
