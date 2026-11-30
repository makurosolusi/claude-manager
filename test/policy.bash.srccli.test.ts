import { describe, expect, test } from "bun:test";
import { symlinkSync } from "node:fs";
import { decide, nodePolicyFs } from "../src/policy/policy.eval.ts";
import { isHostControl } from "../src/policy/policy.bash.host.ts";
import { snapshotFor, useProject } from "./policy.eval.fixture.ts";

// Release review r82: forged decisions by a worker, and `bun src/cli.ts` only counts inside a claude-manager checkout.
const { ctx, write, call } = useProject();
const ADD = 'claude-manager decisions add --worker coder --decision declined --reason "x" --risk low --reversible yes --outside-project no --secrets no';

describe("decisions add: a worker is control, a main session is not", () => {
  test("a worker is denied to-manager under the default presets; a main session is not control", () => {
    const s = snapshotFor("autonomous", {}, { workersAskManager: true });
    expect(isHostControl(ADD, true)).toBe(true);
    expect(isHostControl(ADD, false)).toBe(false);
    expect(call(s, "coder", "Bash", { command: ADD })).toMatchObject({ decision: "deny", cap: "control", rule: "to-manager:role:coder.control" });
    const main = decide({ tool_name: "Bash", tool_input: { command: ADD }, cwd: ctx.project }, s, nodePolicyFs, { HOME: ctx.home });
    expect(main.cap).not.toBe("control");
  });
});

describe("bun src/cli.ts is control only in a claude-manager checkout", () => {
  test("a checkout (policy/policy.compile.ts beside cli.ts) is control, another project is plain shell", () => {
    const cm = `${ctx.root}/cm`;
    write(`${cm}/src/cli.ts`);
    write(`${cm}/src/policy/policy.compile.ts`);
    write(`${ctx.root}/other/src/cli.ts`);
    for (const c of [`bun ${cm}/src/cli.ts policy apply`, "bun src/cli.ts policy apply", "bun run src/cli.ts policy apply"]) {
      expect([c, isHostControl(c, false, cm)]).toEqual([c, true]);
    }
    expect(isHostControl("bun src/cli.ts policy apply", false, `${ctx.root}/other`)).toBe(false);
    expect(isHostControl(`bun ${ctx.root}/other/src/cli.ts build`, false, ctx.project)).toBe(false);
    expect(isHostControl(`bun ${cm}/src/cli.ts doctor`, false, ctx.project)).toBe(false);
  });
});

describe("bun src/cli.ts keeps the checkout path in its original case", () => {
  // The lookup stats the path as typed: on a case-sensitive disk (Linux CI) a lowercased path is a different directory.
  test("a checkout under a mixed-case dir is control", () => {
    const cm = `${ctx.root}/CmCheckOut`;
    write(`${cm}/src/cli.ts`);
    write(`${cm}/src/policy/policy.compile.ts`);
    expect(isHostControl(`bun ${cm}/src/cli.ts policy apply`, false, ctx.project)).toBe(true);
    expect(isHostControl(`bun "${cm}/src/cli.ts" policy apply`, false, ctx.project)).toBe(true);
    expect(isHostControl(`bun CmCheckOut/src/cli.ts policy apply`, false, ctx.root)).toBe(true);
    expect(isHostControl(`bun ${cm}/src/cli.ts doctor`, false, ctx.project)).toBe(false);
  });
});

describe("r157: any runner whose target is, or may be, the checkout's entry is control", () => {
  const checkout = () => {
    const cm = `${ctx.root}/cm157`;
    write(`${cm}/src/cli.ts`);
    write(`${cm}/src/policy/policy.compile.ts`);
    write(`${cm}/scripts/build.ts`);
    write(`${cm}/package.json`, JSON.stringify({ scripts: { dev: "bun src/cli.ts", again: "bun run dev", build: "bun scripts/build.ts", test: "bun test", typecheck: "tsc --noEmit" } }));
    return cm;
  };
  const other = () => {
    const dir = `${ctx.root}/other157`;
    write(`${dir}/src/cli.ts`);
    write(`${dir}/package.json`, JSON.stringify({ scripts: { dev: "bun src/cli.ts" } }));
    return dir;
  };
  test.each([
    "bun src/cli policy apply", "bun src/cli.ts policy apply", "bun src/cli.js policy apply", "bun ./src/cli policy apply", "cd src && bun cli.ts policy apply", "cd src && bun cli policy apply",
    "cd src && bun run cli policy apply", "cd src && bun ./cli policy apply", "pushd src; bun ./cli.ts policy apply", "npx tsx src/cli.ts policy apply", "X+=1 bun src/cli.ts policy apply",
    "cd src && bun ./cli.ts policy apply", "cd src/policy && bun ../cli.ts policy apply", "cd src && cd policy && bun ../cli policy apply",
    "pushd src; bun cli.ts policy apply", "bun --cwd src cli.ts policy apply", "bun --cwd=src cli.ts policy apply", "env -C src bun cli.ts policy apply",
    "bun src//cli.ts policy apply", "bun src/./cli.ts policy apply", "bun src/policy/../cli.ts policy apply", "bun src/cl?.ts policy apply", "bun {src,x}/cli.ts policy apply",
    "bunx tsx src/cli.ts policy apply", "npx -y tsx@4 src/cli.ts policy apply", "bunx -p tsc tsx src/cli.ts policy apply", "deno run -A src/cli.ts policy apply",
    "node --import tsx src/cli.ts policy apply", "npm exec -- tsx src/cli.ts policy apply", "node node_modules/tsx/dist/cli.mjs src/cli.ts policy apply",
    "bun < src/cli.ts", "cat src/cli.ts | bun -", "cat src/cli.ts | bun run - policy apply", "bun <(cat src/cli.ts) policy apply", "bun /dev/stdin < src/cli.ts",
    "bun run dev policy apply", "bun dev policy apply", "npm run dev -- policy apply", "yarn dev policy apply", "bun --silent run again policy apply",
    "npm --prefix src run dev policy apply", "X=src/cli.ts; bun $X policy apply", "B=bun; $B src/cli.ts policy apply", "bun `echo src/cli.ts` policy apply",
    "bun \\\n  src/cli.ts policy apply", "echo src/cli.ts | xargs bun", "find src -name 'cl*' -exec bun {} policy apply ;", "cp src/cli.ts src/x.ts && bun src/x.ts policy apply",
    "bun -e 'await import(\"./src/cli.ts\")'", "bun build src/cli.ts --compile --outfile x", "cd \"$D\" && bun cli.ts policy apply", "sh -c 'cd src; bun cli.ts policy apply'",
    "cd src && bun cli.ts doctor && bun cli.ts policy apply", "bun src/cli.ts grant coder shell",
  ])("control: %s", (c) => expect(isHostControl(c, true, checkout())).toBe(true));

  test.each([
    "bun test", "bun test test/policy.bash.srccli.test.ts", "bun test test/*.ts", "bun --silent test", "cat src/cli.ts | grep x && bun test", "bun run build", "bun run typecheck", "npm test",
    "bun scripts/build.ts all", "bun scripts/*.ts", "bunx tsc --noEmit", "bunx prettier --check src/cli.ts", "bun install", "bun --version", "command -v bun",
    "which bun", "bun -e 'console.log(1)'", "grep -n run src/cli.ts", "bun src/cli.ts doctor", "cd src && bun ./cli.ts doctor", "bun run dev doctor", "bun /tmp/x.ts", "git add src/cli.ts",
  ])("as before: %s", (c) => expect(isHostControl(c, true, checkout())).toBe(false));

  test("another project's files and scripts stay plain shell", () => {
    const dir = other();
    for (const c of ["bun src/cli.ts x", "cd src && bun ./cli.ts x", "bun --cwd src cli.ts x", "bunx tsx src/cli.ts x", "bun < src/cli.ts", "bun run dev x"]) {
      expect([c, isHostControl(c, true, dir)]).toEqual([c, false]);
    }
    const cm = checkout();
    for (const c of [`cd ${cm}/src && bun ./cli.ts policy apply`, `X=${cm}/src/cli.ts; bun $X policy apply`, `cat ${cm}/src/cli.ts | bun -`, `bun --cwd ${cm} run dev policy apply`]) {
      expect([c, isHostControl(c, true, dir)]).toEqual([c, true]);
    }
  });

  test("past the work budget: control anywhere, and quick", () => {
    const cm = checkout();
    const started = performance.now();
    for (const c of ["find . " + "-exec bun x ".repeat(2000), "bun " + "-a run ".repeat(2000), "bun " + "-a dev2 ".repeat(5000)]) {
      expect([c.slice(0, 12), isHostControl(c, true, cm)]).toEqual([c.slice(0, 12), true]);
      expect(isHostControl(c, true, other())).toBe(true);
    }
    expect(performance.now() - started).toBeLessThan(3000);
    expect(isHostControl("cat > notes.txt\n" + "lorem ipsum dolor\n".repeat(4000), true, cm)).toBe(false);
  });

  test("a relative src/cli after a cd counts wherever it goes: the command may have put a checkout there", () => {
    const dir = other();
    for (const c of ["cp -R /cm /tmp/y; cd /tmp/y && bun src/cli.ts policy apply", "git clone u y && cd y && bun x/src/cli policy apply", "ln -s /cm y && cd y && ./src/cli.ts policy apply"]) {
      expect([c, isHostControl(c, true, dir)]).toEqual([c, true]);
    }
  });

  test("too many case variants of one entry path count, so none can hide behind the others", () => {
    const spellings = (n: number) => Array.from({ length: n }, (_, i) => [..."x/srcx/cli.ts"].map((c, j) => (i >> j) & 1 ? c.toUpperCase() : c).join("")).filter((w, i, all) => all.indexOf(w) === i);
    const names = [...new Set(spellings(64))];
    expect(isHostControl(`ls ${names.slice(0, 8).join(" ")}`, true, other())).toBe(false);
    expect(isHostControl(`ls ${names.slice(0, 9).join(" ")}`, true, other())).toBe(true);
  });

  test("from inside src", () => {
    for (const c of ["bun ./cli.ts policy apply", "bun cli.ts policy apply"]) expect([c, isHostControl(c, true, `${checkout()}/src`)]).toEqual([c, true]);
  });

  test("a symlink to the entry is the entry", () => {
    const cm = checkout();
    symlinkSync(`${cm}/src/cli.ts`, `${cm}/x.ts`);
    expect(isHostControl("bun x.ts policy apply", true, cm)).toBe(true);
    expect(isHostControl("bun scripts/build.ts", true, cm)).toBe(false);
  });
});

describe("r157: no CLI call is read-only beside a write to an identity variable", () => {
  const G = "claude-manager grant coder shell --reason abcdefghijkl --risk low --reversible yes";
  const writes = (n: string) => [
    `${n}=o`, `${n}+=o`, `read ${n} <<< o`, `read -r ${n} < f`, `for ${n} in o; do true; done`, `printf -v ${n} %s o`, `export ${n}`, `declare -x ${n}=o`, `unset ${n}`,
    `mapfile ${n}`, `: \${${n}:=o}`, `un""set ${n.slice(0, 6)}''${n.slice(6)}`, `unset ${n.slice(0, 6)}\\\n${n.slice(6)}`,
  ];
  for (const n of ["CLAUDE_CODE_SESSION_ID", "CLAUDE_MANAGER_HOST_SESSION"]) {
    test.each([...writes(n).map((w) => `${w}; ${G}`), `${n}+=o ${G}`, `env -u ${n} ${G}`, `env --unset=${n} ${G}`, `env ${n}=o ${G}`, `${G}; unset ${n}`, `unset ${n}; bun src/cli.ts doctor`])(
      "control: %s", (c) => expect(isHostControl(c, false, process.cwd())).toBe(true));
    test("reading it, or no write at all, changes nothing", () => {
      expect(isHostControl(G)).toBe(false);
      expect(isHostControl(`echo $${n}; ${G}`)).toBe(false);
      expect(isHostControl(`echo "\${${n}:-none}"; ${G}`)).toBe(false);
      expect(isHostControl(`grep -rn ${n} src`)).toBe(false);
    });
  }
});
