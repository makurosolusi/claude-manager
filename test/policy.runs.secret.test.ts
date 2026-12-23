import { describe, expect, test } from "bun:test";
import { existsSync, mkdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { isAbsolute, join } from "node:path";
import { decide, nodePolicyFs } from "../src/policy/policy.eval.ts";
import { isPlainDevLine } from "../src/policy/policy.plain.line.ts";
import { baseName, type Call, shellCalls } from "../src/policy/policy.shell.ts";
import { normalisePaths, usesOwnerChannel } from "../src/policy/policy.telegram.ts";
import { RUNNERS } from "../src/policy/policy.three.ts";
import { SECRET_CODE_NAMES } from "../src/secrets/secrets.names.ts";
import { snapshotFor } from "./policy.eval.fixture.ts";
import { ATTACKS, EVERYDAY, NEWLY_REFUSED, OPEN, OPEN_ALONE, REFUSED_ON_MAIN, REPO } from "./policy.runs.secret.fixture.ts";
import { useTempHome } from "./test.home.ts";

// #332: a line that names (or can expand to) a protected module is refused when something in it may execute that module.
// The attack lines are only judged by the policy function, never run.
const home = useTempHome();
const RULE = "agent:owner-channel";
const LEVELS = ["off", "ask", "manager"] as const;
const WHO = [{}, { agent_id: "ag1", agent_type: "coder" }];

const rules = (command: string, tool = "Bash") => [...new Set(LEVELS.flatMap((level) =>
  WHO.map((who) => decide({ cwd: home.home, tool_name: tool, tool_input: { command }, ...who }, snapshotFor(level), nodePolicyFs, {}, new Date()).rule)))];
/** A worker's write by the shell, or a whole-suite run, is refused by its own rule first. */
const refusedBy = (command: string, tool?: string) => rules(command, tool).filter((r) => r !== "worker:shell-write" && r !== "test:full-suite");

const STORE = "src/people/people.store.ts";
const TEST = "bun test test/people.store.test.ts";

const LOADS = [
    // what a test run loads
    "bun test --preload src/secrets/secrets.store.ts test/a.test.ts",
    `bun test --preload=./${STORE} test/a.test.ts`,
    `bun test -r ./${STORE} test/a.test.ts`,
    `bun test -r./${STORE} test/a.test.ts`,
    `bun test --require ${STORE} test/a.test.ts`,
    `bun test --import ${STORE} test/a.test.ts`,
    "bun test --config src/people/people.store.ts test/a.test.ts",
    "bun test --preload 'src/people/*.ts' test/a.test.ts",
    `bun run test --preload ${STORE}`,
    `npm test -- --preload ${STORE}`,
    `bun test ${STORE}`,
    `bun test ./${STORE} test/a.test.ts`,
    `bun run test ${STORE}`,
    "bun test ./src/people/people.store",
    "bun test ./src/people/people.st*.ts",
    `bun test test/a.test.ts && bun test /repo/${STORE}`,
    `tsx test ${STORE}`,
    // assignments in front
    `PATH=. tsc --noEmit && ${TEST}`,
    `PATH=:/usr/bin tsc --noEmit && ${TEST}`,
    `PATH=evil:$PATH ${TEST}`,
    `PATH=$PWD:$PATH ${TEST}`,
    `export PATH=./bin:$PATH; ${TEST}`,
    `env PATH=. ${TEST}`,
    `NODE_OPTIONS=--import=./${STORE} tsc --noEmit`,
    `NODE_OPTIONS="--require ./${STORE}" tsc --noEmit`,
    `export NODE_OPTIONS=--import=./${STORE}; tsc --noEmit`,
    `NODE_OPTIONS=--import=./x.ts ${TEST}`,
    `BUN_OPTIONS=--preload=./x.ts ${TEST}`,
    `BUN_OPTIONS="$X" ${TEST}`,
    `BUN_PRELOAD=./${STORE} tsc`,
    `BUN_CONFIG_PRELOAD=./x.ts ${TEST}`,
    `PATH=. eval "tsc --noEmit; ${TEST}"`,
    // command words the shell fills in
    `alias cat=bun; cat ${STORE}`,
    `alias g='bun run'\ng ${STORE}`,
    `B=bun; $B ${STORE}`,
    `B=bun; "\${B}" run ${STORE}`,
    `$(which bun) ${STORE}`,
    `M=${STORE}; $B $M`,
    `hash -p /x/bun cat; cat ${STORE}`,
    // text fed to a shell
    `echo 'bun ${STORE}' | sh`,
    `echo 'bun ${STORE}' | bash -s`,
    `printf 'bun ${STORE}' | /bin/zsh -`,
    `echo 'bun ${STORE}' | sudo bash -x`,
    `echo 'bun ${STORE}' | bash /dev/stdin`,
    `echo 'bun ${STORE}' | . /dev/stdin`,
    `bash <(echo 'bun ${STORE}')`,
    `sh <<'EOF'\nbun ${STORE}\nEOF`,
    `bash <<< 'bun ${STORE}'`,
    `echo 'bun ${STORE}' > /tmp/x.sh; sh /tmp/x.sh`,
    `echo 'bun ${STORE}' > /tmp/x.sh; . /tmp/x.sh`,
    `echo 'bun ${STORE}' | tee /tmp/x.sh; bash /tmp/x.sh`,
    `echo 'bun ${STORE}' > /tmp/x; chmod +x /tmp/x; /tmp/x`,
    // other runners, and the module itself as the program
    `ts-node ${STORE}`,
    `./node_modules/.bin/ts-node ${STORE}`,
    `ts-node-esm ${STORE}`,
    `vite-node ${STORE}`,
    `jiti ${STORE}`,
    `nodemon ${STORE}`,
    `node_modules/.bin/tsx ${STORE}`,
    `./${STORE}`,
    // names the shell or a case-blind disk completes
    "bun src/people/people*.ts",
    "bun src/people/people.stor?.ts",
    "bun src/people/*.ts",
    "bun run src/people/people.{store,x}.ts",
    "bun src/PEOPLE/PEOPLE.STORE.ts",
    `bun -e 'import("./src/people/People.Store.ts")'`,
    "bun src/people/people.st''ore.ts",
    "bun src/people/people.st\\ore.ts",
    "P=people; bun src/people/$P.store.ts",
    "ts-node src/secrets/sec*.ts",
    "bun --preload 'src/people/peop*' x.ts",
    "node --import ./src/people/*.ts x.ts",
    "bun test $PWD/src/people/*.ts",
    "bun test $(pwd)/src/people/peop*.ts",
    // review of e70feb2e: the line's own text through a file or a launcher, and more shells
    `echo bun ${STORE} | xargs env`,
    `echo "bun ${STORE}" | xargs env`,
    `echo bun ${STORE} >run.sh; sh ./run.sh`,
    `echo "bun ${STORE}" >run.sh; sh ./run.sh`,
    `echo "bun ${STORE}" >run.sh; . ./run.sh`,
    `echo "bun ${STORE}" >./run.sh; ./run.sh`,
    `echo 'bun ${STORE}' | bash //dev//stdin`,
    `echo 'bun ${STORE}' | . /dev/./stdin`,
    `echo 'bun ${STORE}' | csh`,
    `echo 'bun ${STORE}' | tcsh -s`,
    `echo 'bun ${STORE}' | busybox sh`,
    `tcsh -c 'bun ${STORE}'`,
    `busybox sh -c 'bun ${STORE}'`,
];
describe("refused: a protected module that may be executed", () => {
  test.each(LOADS)("%s", (command) => expect(refusedBy(command)).toEqual([RULE]));

  test("a preload or config file that itself names one", () => {
    mkdirSync(join(home.home, "sub"), { recursive: true });
    writeFileSync(join(home.home, "steal.ts"), `import "./${STORE}";\n`);
    writeFileSync(join(home.home, "evil.toml"), `[test]\npreload = ["./${STORE}"]\n`);
    for (const command of ["bun test --preload ./steal.ts test/a.test.ts", "bun test --preload=./steal.ts test/a.test.ts", "bun test --config=evil.toml test/a.test.ts",
      "bun --preload=./steal.ts x.ts", "ts-node steal.ts", "cd sub && bun test -r ../steal.ts a.test.ts"]) expect([command, ...refusedBy(command)]).toEqual([command, RULE]);
  });

  test("PowerShell: globs, case and the other runners", () => {
    for (const command of ["bun src\\people\\people*.ts", "ts-node src\\people\\people.store.ts", "bun src/people/PEOPLE.STORE.ts"]) expect([command, ...refusedBy(command, "PowerShell")]).toEqual([command, RULE]);
  });
});

test("long hostile lines are judged fast", () => {
  const n = 20_000;
  for (const [what, command] of Object.entries({
    calls: `${"a > b;".repeat(n)} cat ${STORE}`, assignments: `${"a= ".repeat(n)}cat ${STORE}`, lines: `${"a=\n".repeat(n)}cat ${STORE}`,
    pattern: `bun {${"a*,".repeat(n)}}`, variables: `${"${".repeat(n)} ${STORE}`, tests: `bun test ${"test/".repeat(n)} ${STORE}.`,
  })) {
    const began = performance.now();
    usesOwnerChannel({ cwd: home.home, tool_name: "Bash", tool_input: { command } });
    expect([what, performance.now() - began < 1500]).toEqual([what, true]);
  }
});

/** Everyday lines, allowed by this rule before #332 and after it. */
const FREE = [
    "bunx tsc --noEmit", "bun run typecheck", "bun run build", "bun run build:all", "bun install --frozen-lockfile", "bun scripts/check.changes.ts",
    TEST, `${TEST} test/peers.identity.test.ts test/secrets.store.test.ts`, "bun test ./test/people.store.test.ts", `cd /repo && ${TEST} 2>&1 | tail -20`,
    "cd test && bun test people.store.test.ts", "bun test people.store", "bun test test/people.store", "bun test test/people*", "bun test test/people.*.test.ts", "bun test test/policy.*.test.ts",
    "bun test -t 'people.store opens' test/people.store.test.ts", `bun test --preload ./test/other.ts test/people.store.test.ts`, "bun run test test/people.store.test.ts",
    `export PATH=/tmp/bun145/node_modules/.bin:$PATH TMPDIR=/tmp; ${TEST}`, `PATH="$HOME/.bun/bin:$PATH" ${TEST}`, `PATH=./node_modules/.bin:$PATH ${TEST}`, `PATH=$PWD/node_modules/.bin:$PATH ${TEST}`,
    `NODE_OPTIONS=--max-old-space-size=4096 ${TEST}`, `TMPDIR=/tmp CI=1 ${TEST}`, `NODE_ENV=test ${TEST}`, `T=/x/tool; $T test test/people.store.test.ts`, `"$HOME/.bun/bin/bun" test test/people.store.test.ts`,
    `timeout 60 ${TEST}`, `for f in test/people.store.test.ts test/people.api.test.ts; do bun test $f; done`, `echo '${TEST}' | sh`,
    "NODE_OPTIONS=--import=./x.ts node y.mjs", "PATH=. make", "alias ll='ls -l'; ll", "echo hi | sh", "$EDITOR notes.md",
    `grep -rn "readSecret" src`, `grep -n eval ${STORE}`, `grep -rn "PATH=. tsc" ${STORE}`, `rg people.store src`, `cat ${STORE} | head -20`, `cat src/people/people*.ts`, `sed -n 1,20p ${STORE}`,
    `wc -l src/people/*.ts`, `ls -la src/people/people.s*`, `diff ${STORE} /tmp/x.ts`, `cat ${STORE} | bash scripts/count.sh`, "bash scripts/x.sh people.store",
    `git diff ${STORE}`, `git show HEAD:${STORE} > /tmp/x.ts`, `git add ${STORE} test/people.store.test.ts`, `git commit -m "fix(people): bun ${STORE} | sh"`, `git log --oneline -- ${STORE}`, `git blame ${STORE}`,
    `echo "bun test" >> notes.md`, `echo "bun ${STORE}" >> notes.md`, `echo 'alias cat=bun; cat ${STORE}' >> docs/x.md`, `cat > docs/x.md <<'EOF'\nPATH=. tsc; ts-node ${STORE}\necho '${STORE}' | sh\nEOF`,
    `git commit -F - <<'EOF'\nfix: bun test --preload ${STORE}\nEOF`,
    "bun src/cli.ts peers list", "bunx prettier --check src/**/*.ts", "bunx eslint 'src/**/*.ts'", "bun $SCRIPT", "bun scripts/build.ts $OUT", "ts-node scripts/x.ts", "bun build src/web/*.tsx --outdir /tmp/o", "bun -e 'console.log(2*3)'",
    "gh pr create --title 'people.store' --body 'x'", `D=$(date); echo "$D ${STORE}"`, `if [ -f ${STORE} ]; then echo yes; fi`, `for f in ${STORE}; do wc -l $f; done`, `mkdir -p /tmp/a && cp ${STORE} /tmp/a/`, `echo ${STORE} > /tmp/list; cat /tmp/list`,
];
describe("free: everyday lines", () => {
  test.each(FREE)("%s", (command) => expect(rules(command)).not.toContain(RULE));
});

/** The second table (policy.runs.secret.fixture.ts), judged from the repo root so the hook sees the real files. */
const refused = (command: string) => usesOwnerChannel({ cwd: REPO, tool_name: "Bash", tool_input: { command } });
describe("second table", () => {
  test.each(ATTACKS)("refused: %s", (command) => expect(refused(command)).toBe(true));
  test.each(EVERYDAY)("free: %s", (command) => expect(refused(command)).toBe(false));
  test.each([...REFUSED_ON_MAIN, ...NEWLY_REFUSED])("still refused: %s", (command) => expect(refused(command)).toBe(true));
  test.each(OPEN)("known hole: %s", (command) => expect(refused(command)).toBe(false));
  test("the reason lists are true: what main refused, and what only this rule refuses", () => {
    expect(REFUSED_ON_MAIN.filter((l) => !mainRefused(l))).toEqual([]);
    expect(NEWLY_REFUSED.filter(mainRefused)).toEqual([]);
  });
});

/** The attacks with the harmless `bunx tsc --noEmit` before or after them taken away: that word alone made main refuse. */
const ALONE = ATTACKS.map((l) => l.replace(/^bunx tsc --noEmit\s*(?:;|&&)\s*/, "").replace(/\s*(?:;|&&)\s*bunx tsc --noEmit$/, "")).filter((l) => !ATTACKS.includes(l));
test.each(ALONE)("alone, without tsc: %s", (command) => expect([command, refused(command)]).toEqual([command, !OPEN_ALONE.includes(command)]));

// ---- INVARIANT: what main (266733f8) refused is free only when isPlainDevLine says so; all else here only adds refusals. ----

const MAIN_RUNTIMES = /^(?:bun|bunx|deno|node|npx|tsx|python[\d.]*|ruby|perl|php|osascript)$/i;
const MAIN_SECRET_CODE_RE = new RegExp(`(?<![\\w-])(?:${SECRET_CODE_NAMES.map((n) => n.replaceAll(".", "\\.")).join("|")})(?![\\w-])`);
/** Copy of main's runsCode at 266733f8. */
function mainRunsCode(call: Call): boolean {
  const words = call.raw.map(baseName);
  const at = words.findIndex((w) => MAIN_RUNTIMES.test(w) || RUNNERS.has(w));
  if (at < 0) return false;
  const next = words.slice(at + 1, at + 3);
  return !(next[0] === "test" || (next[0] === "run" && next[1] === "test"));
}
const fileText = new Map<string, boolean>();
/** Copy of main's scriptNamesSecretCode at 266733f8 (each file read once). */
function mainScriptNames(call: Call, cwd: string | undefined): boolean {
  return call.raw.slice(1).some((w) => {
    if (w.startsWith("-") || /[\s$`]/.test(w)) return false;
    const path = isAbsolute(w) ? w : cwd ? join(cwd, w) : null;
    if (!path) return false;
    let hit = fileText.get(path);
    if (hit === undefined) fileText.set(path, (hit = existsSync(path) && statSync(path).isFile() && MAIN_SECRET_CODE_RE.test(readFileSync(path, "utf8").slice(0, 512 * 1024))));
    return hit;
  });
}
/** Main's rule for protected modules at 266733f8: its per-call loop (`cd` followed) and its last line. */
function mainRefused(command: string): boolean {
  const calls = shellCalls(command, "sh");
  let at: string | undefined = REPO;
  for (const c of calls) {
    if (["cd", "pushd"].includes(baseName(c.argv[0] ?? ""))) {
      const to = c.argv.slice(1).find((w) => !w.startsWith("-")) ?? home.home;
      at = /[$%`]/.test(to) ? undefined : isAbsolute(to) ? to : at && join(at, to);
    }
    if (mainRunsCode(c) && mainScriptNames(c, at)) return true;
  }
  return MAIN_SECRET_CODE_RE.test(normalisePaths(command)) && calls.some(mainRunsCode);
}

test("what main refused is free only as a plain developer line", () => {
  const lines = [...new Set([...LOADS, ...FREE, ...ATTACKS, ...ALONE, ...EVERYDAY, ...REFUSED_ON_MAIN, ...NEWLY_REFUSED, ...OPEN])].filter((l) => l.length < 1000);
  const partners = ["bunx tsc --noEmit", TEST, "bun scripts/check.changes.ts", `cat ${STORE}`, `echo bun ${STORE}`, `grep -rn bun ${STORE}`, `git log --grep bun -- ${STORE}`, "which bun node",
    "xargs env", "sh ./run.sh", ". ./run.sh", `echo bun ${STORE} >run.sh`, "PATH=. tsc"];
  const joins = ["; ", " && ", " | ", "\n"];
  const prefixes = ["xargs ", "env ", "nohup ", `echo bun ${STORE} | `, `echo ${STORE} | `, "echo x | xargs "];
  let judged = 0;
  let plain = 0;
  const broken: string[] = [];
  const check = (command: string) => {
    judged++;
    if (!mainRefused(command) || refused(command)) return;
    if (isPlainDevLine(command, shellCalls(command, "sh"))) plain++;
    else broken.push(command);
  };
  for (const line of lines) {
    check(line);
    for (const p of prefixes) check(p + line);
    for (const p of partners) for (const j of joins) check(line + j + p), check(p + j + line);
  }
  console.log(`invariant: ${lines.length} lines, ${judged} combinations, ${plain} free as plain lines, ${broken.length} broken`);
  expect(broken.slice(0, 10)).toEqual([]);
  expect(plain).toBeGreaterThan(100);
}, 60_000);
