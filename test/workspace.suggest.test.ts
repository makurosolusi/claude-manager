import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { dismissedSuggestions, suggest, tailForAsk, type SuggestInputs } from "../src/web/lib/workspace.suggest.ts";
import type { ShellInfo } from "../src/web/lib/workspace.shells.ts";

// test-only fixtures
const shell = (id: string, over: Partial<ShellInfo> = {}): ShellInfo => ({ id, root: "r", title: id, command: null, startedAt: "2026-12-11T00:00:00Z", state: "running", ports: [], ...over });
const base: SuggestInputs = { detect: null, previews: [], shells: [], hints: [] };
const detect = (over: Partial<NonNullable<SuggestInputs["detect"]>> = {}) => ({ scripts: [], staticEntry: null, ports: [], ...over });
const keys = (i: SuggestInputs) => suggest(i).map((s) => s.key);

describe("suggest rules", () => {
  test("a script and nothing running offers to start it", () => {
    const i = { ...base, detect: detect({ scripts: [{ name: "dev", run: "bun run dev", hmr: true }] }) };
    const [s] = suggest(i);
    expect(s!.key).toBe("start:dev");
    expect(s!.text).toContain("bun run dev");
    expect(s!.actions[0]!.act).toEqual({ kind: "start", command: "bun run dev" });
  });
  test("no start offer while a task shell runs or a port listens", () => {
    const d = detect({ scripts: [{ name: "dev", run: "bun run dev", hmr: true }] });
    expect(keys({ ...base, detect: d, shells: [shell("a", { command: "bun run dev" })] })).toEqual([]);
    expect(keys({ ...base, detect: { ...d, ports: [{ port: 5173, pid: 1, name: "node" }] } })).toEqual(["port:5173"]);
  });
  test("a static entry offers a preview until one exists", () => {
    const d = detect({ staticEntry: "index.html" });
    expect(suggest({ ...base, detect: d })[0]!.actions[0]!.act).toEqual({ kind: "static" });
    expect(keys({ ...base, detect: d, previews: [{ id: "s", kind: "static", target: null, port: 9000, state: "up", hmr: false }] })).toEqual([]);
  });
  test("a listening port is offered once, and not again after it is previewed", () => {
    const d = detect({ ports: [{ port: 3000, pid: 1, name: "bun" }] });
    const shells = [shell("a", { ports: [3000] })]; // the same port seen by a hint and by lsof is one suggestion
    expect(keys({ ...base, detect: d, shells })).toEqual(["port:3000"]);
    const previews = [{ id: "p", kind: "port" as const, target: 3000, port: 9001, state: "up" as const, hmr: true }];
    expect(keys({ ...base, detect: d, shells, previews })).toEqual([]);
  });
  test("an error that names a file offers Open file line N and Ask", () => {
    const hints = [{ shell: "a", hint: { kind: "error" as const, text: "boom at src/x.tsx:12:3", file: "src/x.tsx", line: 12, col: 3 } }];
    const [s] = suggest({ ...base, shells: [shell("a")], hints });
    expect(s!.actions[0]).toEqual({ label: "Open src/x.tsx line 12", act: { kind: "open", file: "src/x.tsx", line: 12 } });
    expect(s!.actions[1]!.act.kind).toBe("ask");
  });
  test("hints of a closed shell are ignored", () => {
    expect(keys({ ...base, shells: [], hints: [{ shell: "gone", hint: { kind: "test-fail", text: "1 fail" } }] })).toEqual([]);
  });
  test("a test failure offers Ask Claude to fix with the log in the text", () => {
    const [s] = suggest({ ...base, shells: [shell("a")], hints: [{ shell: "a", hint: { kind: "test-fail", text: "expected 1 got 2" } }] });
    expect(s!.actions).toHaveLength(1);
    const act = s!.actions[0]!.act;
    expect(act.kind === "ask" && act.text).toContain("expected 1 got 2");
  });
  test("a task that exited non-zero offers Restart and Ask; code 0 and plain shells do not", () => {
    const crashed = shell("a", { command: "bun run dev", state: "exited", exit: { code: 1, signal: null } });
    const [s] = suggest({ ...base, shells: [crashed] });
    expect(s!.key).toBe("exit:a");
    expect(s!.actions.map((a) => a.act.kind)).toEqual(["restart", "ask"]);
    expect(keys({ ...base, shells: [{ ...crashed, exit: { code: 0, signal: null } }] })).toEqual([]);
    expect(keys({ ...base, shells: [{ ...crashed, command: null }] })).toEqual([]);
  });
});

describe("tailForAsk", () => {
  test("keeps the last 80 lines and at most 6 KB", () => {
    const lines = Array.from({ length: 200 }, (_, i) => `line ${i}`).join("\n");
    const t = tailForAsk(lines).split("\n");
    expect(t).toHaveLength(80);
    expect(t.at(-1)).toBe("line 199");
    expect(new TextEncoder().encode(tailForAsk("x".repeat(20_000))).length).toBeLessThanOrEqual(6 * 1024);
  });
});

describe("dismissed keys", () => {
  const store = new Map<string, string>();
  beforeEach(() => { store.clear(); (globalThis as any).sessionStorage = { getItem: (k: string) => store.get(k) ?? null, setItem: (k: string, v: string) => void store.set(k, v) }; });
  afterEach(() => { delete (globalThis as any).sessionStorage; });
  test("stay dismissed, per project", () => {
    dismissedSuggestions("r1").add("port:3000");
    dismissedSuggestions("r1").add("static");
    expect([...store]).toEqual([["cm.ws.suggest.dismissed.r1", '["port:3000","static"]']]);
    expect([...dismissedSuggestions("r1").all()]).toEqual(["port:3000", "static"]);
    expect(dismissedSuggestions("r2").all().size).toBe(0);
  });
  test("a corrupt value reads as nothing dismissed", () => {
    store.set("cm.ws.suggest.dismissed.r1", "{not json");
    expect(dismissedSuggestions("r1").all().size).toBe(0);
  });
});
