import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { isHostControl, recursiveRm, secretCmd, touchesPush } from "../src/policy/policy.bash.ts";
import { callsAt, segmentWords } from "../src/policy/policy.bash.launch.ts";
import { Budget, MAX_COMMAND_CHARS } from "../src/policy/policy.bash.limits.ts";
import { hookEnv } from "./hook.fixture.ts";
import { snapshotFor } from "./policy.eval.fixture.ts";

// r160: padding must never make the hook throw or outlast its timeout; the call would run with no policy at all.
const ROOT = resolve(import.meta.dir, "..");
const LIMIT_MS = 250;
const many = (n: number, f: (i: number) => string) => Array.from({ length: n }, (_, i) => f(i)).join("");
const PUSH = "git push origin main; ";
/** The r160 inputs, and others that were super-linear; the long ones meet the size ceiling. */
const INPUTS: Record<string, string> = {
  deepCd1k: "cd " + "a/".repeat(1000) + "; bun x.ts", deepCd10k: "cd " + "a/".repeat(10000) + "; bun x.ts", deepCd50k: "cd " + "a/".repeat(50000) + "; bun x.ts",
  deepWord10k: "bun $A/x " + "a/".repeat(10000), deepWord50k: "ls # " + "a/".repeat(50000) + "\n$A $B", deepBun50k: "bun *x " + "a/".repeat(50000), xargs50k: "ls | xargs bun; ls " + "a/".repeat(50000),
  words64: "xargs bun; ls " + many(64, (i) => `d${i}/${"a/".repeat(400)} `), dirs16: many(16, (i) => `cd d${i};`) + "xargs bun; ls " + many(60, (i) => `e${i}/${"a/".repeat(200)} `),
  cliDirs: "bun x; ls " + many(20000, (i) => `b${i}/cli `), cliDirs3k: "bun x; ls " + many(3000, (i) => `b${i}/cli `), cliDirs16: many(5, (i) => `cd d${i};`) + "bun -; ls " + many(20000, (i) => `b${i}/cli `),
  big: "bun ".repeat(250000), big8k: "bun ".repeat(8000), bigNl: "bun x\n".repeat(20000), bigNl5k: "bun x\n".repeat(5000), bigNl2: "ls x\n".repeat(20000), bunrun: many(3000, (i) => `npm run s${i};`),
  bunLines: "bun\n".repeat(8000), envLines: "env -x a\n".repeat(3500), npmLines: "npm x\n".repeat(5000), gitLines: "git x\n".repeat(5000), execs: "exec -z q ".repeat(3000), envs: "env --chdir q ".repeat(2200), envSplit: "env -Senv ".repeat(3000), shells: "bash x ".repeat(4000), shellC: "bash -c ".repeat(4000),
  aliases: ";a=".repeat(10000) + "claude-manager-", alias2: ";a=/claude-manager".repeat(1800), commit: "git " + "-x ".repeat(10000), slashes: "a" + "/".repeat(32000), hosts: "a/api ".repeat(5000),
  names: "credentials.json".repeat(2000), keys: "x" + ".key".repeat(8000), dotted: "a.".repeat(16000), envnames: ":a.env.".repeat(4500), quotes: "'a'".repeat(10000), exec2: "find . " + "-exec bun x ".repeat(2500),
  flags: "bun " + "-a b ".repeat(6000), npx: "npx ".repeat(8000), vars: "$A ".repeat(10000), nested: "bun exec ".repeat(3600), live: "ls /x/bin/claude-manager ".repeat(1300),
};

let e: ReturnType<typeof hookEnv>;
let bin = "";
beforeAll(() => {
  e = hookEnv();
  const row = { read: "allow", edit: "allow", test: "allow", shell: "allow", web: "allow", agents: "allow", git: "allow", mcp: "allow", push: "deny", secrets: "deny", control: "deny", delete: "deny" } as const;
  const base = snapshotFor("autonomous", {}, { workersAskManager: true });
  writeFileSync(join(e.app, "policy.compiled.json"), JSON.stringify({ ...base, projectDir: e.project, matrix: { ...base.matrix, main: row, coder: row } }));
  bin = join(e.root, "cm-hook");
  const built = Bun.spawnSync(["bun", "build", "--compile", join(ROOT, "src", "cli.ts"), "--outfile", bin], { cwd: ROOT, stdout: "pipe", stderr: "pipe" });
  if (built.exitCode !== 0) throw new Error(`build failed: ${built.stderr.toString().slice(0, 300)}`);
}, 60_000);
afterAll(() => e.cleanup());

function hook(tool: string, tool_input: Record<string, unknown>) {
  const stdin = Buffer.from(JSON.stringify({ agent_id: "a1", agent_type: "coder", session_id: "s1", cwd: e.project, permission_mode: "bypassPermissions", tool_name: tool, tool_input }));
  const t0 = performance.now();
  const r = Bun.spawnSync([bin, "hook", "pre-tool-use"], { stdin, env: e.env });
  const ms = performance.now() - t0;
  const out = r.stdout.toString();
  return { ms, ...(out ? (JSON.parse(out).hookSpecificOutput as { permissionDecision: string; permissionDecisionReason: string }) : { permissionDecision: "none", permissionDecisionReason: "" }) };
}
/** The best of three runs: a loaded machine slows one start, a slow scan slows all of them. */
function best(tool: string, ti: Record<string, unknown>) {
  const runs = [hook(tool, ti)];
  while (runs.at(-1)!.ms >= LIMIT_MS && runs.length < 3) runs.push(hook(tool, ti));
  return { decision: runs.map((r) => r.permissionDecision), ms: Math.min(...runs.map((r) => r.ms)) };
}

describe("padded commands through the real hook", () => {
  for (const [name, pad] of Object.entries(INPUTS)) {
    test(name, () => {
      for (const command of [PUSH + pad, `${pad}; ${PUSH}`, `${pad}\n${PUSH}`]) {
        const r = best("Bash", { command });
        expect(new Set(r.decision)).toEqual(new Set(["deny"]));
        expect(r.ms).toBeLessThan(LIMIT_MS);
      }
    }, 30_000);
  }

  test("the classifiers alone never throw and stay quick, below the ceiling", () => {
    for (const [name, pad] of Object.entries(INPUTS)) {
      const c = pad.slice(0, MAX_COMMAND_CHARS);
      const t0 = performance.now();
      for (const f of [isHostControl, recursiveRm, secretCmd, touchesPush]) expect(typeof f(c)).toBe("boolean");
      expect([name, performance.now() - t0 < LIMIT_MS * 2]).toEqual([name, true]);
    }
  });

  test("the ceiling: a command over it is denied with a reason, for a plain command and for Monitor; at it, decided as usual", () => {
    const at = `echo ${"a".repeat(MAX_COMMAND_CHARS - 5)}`;
    expect(hook("Bash", { command: at }).permissionDecision).toBe("allow");
    for (const tool of ["Bash", "Monitor", "PowerShell"]) {
      const r = hook(tool, { command: `${at}a` });
      expect([r.permissionDecision, r.permissionDecisionReason]).toEqual(["deny", "claude-manager: command too large to check; put it in a script file"]);
    }
  });

  test("long paths and globs are bounded too", () => {
    for (const [tool, ti] of [["Read", { file_path: "a/../".repeat(200_000) }], ["Write", { file_path: "/" + "a/".repeat(200_000), content: "x" }], ["Glob", { pattern: "*?".repeat(4000) }], ["Grep", { pattern: "x", glob: "*a".repeat(1500) }]] as const) {
      const r = best(tool, ti);
      expect([tool, r.decision.at(-1), r.ms < LIMIT_MS]).toEqual([tool, "deny", true]);
    }
  });

  test("input that breaks the check is denied and audited, not let through", () => {
    const nested = `{"agent_id":"a1","tool_name":"Bash","tool_input":${"[".repeat(200_000)}`;
    const r = Bun.spawnSync([bin, "hook", "pre-tool-use"], { stdin: Buffer.from(nested), env: e.env });
    expect(JSON.parse(r.stdout.toString()).hookSpecificOutput.permissionDecision).toBe("deny");
    expect(JSON.parse(e.auditLines().at(-1)!)).toMatchObject({ decision: "deny", rule: "hook-error:parse" });
  });
});

describe("starts of one segment share what they read", () => {
  test("launcher lines are read to the end within the work limit, not cut off by it", () => {
    expect(touchesPush(`${"bun x\n".repeat(5000)}; ls git`)).toBe(true); // `bun x` hands out every rest: out of budget, counted
    expect(touchesPush(`${"env -x a\n".repeat(3400)}; ls git`)).toBe(false); // read in full now; it ran out before
    expect(touchesPush(`${"env -x a\n".repeat(3400)}; git push`)).toBe(true);
    expect(recursiveRm(`${"bun x\n".repeat(5000)}; ls rm`)).toBe(false);
  });

  test("sharing finds exactly the calls that reading each start alone finds", () => {
    const VOCAB = ["git", "push", "env", "-x", "-S", "-Sgit", "-u", "sudo", "xargs", "bun", "x", "nice", "-n", "5", "timeout", "flock", "bash", "-c", "a=1", "exec", "-a", "--chdir", "if", "\n", "\n"];
    let seed = 7; // test-only: a fixed LCG, so a failure repeats
    const next = (n: number) => (seed = (seed * 1103515245 + 12345) % 2147483648) % n;
    for (let i = 0; i < 3000; i++) {
      const seg = Array.from({ length: 1 + next(14) }, () => VOCAB[next(VOCAB.length)]).join(" ");
      const { words, starts } = segmentWords(seg);
      const read = (seen?: Set<string>) => {
        const hits = new Set<number>();
        for (const s of starts) for (const at of callsAt(words, s, { word: /^git$/, assigns: [], opaque: true, budget: new Budget(1e6), ...(seen ? { seen } : {}) })) hits.add(at);
        return [...hits].sort((a, b) => a - b);
      };
      expect([seg, read(new Set())]).toEqual([seg, read()]);
    }
  });
});

describe("options that may take a value are read both ways", () => {
  test.each(["env --chdir bash git push", "env --chdir git git push", "env -a x --b y git push", "nice --adj time git push", "exec -a sh git push", "env --chdir node rm -rf x"])("%s", (c) => {
    expect(touchesPush(c) || recursiveRm(c)).toBe(true);
  });
});
