import { describe, expect, test } from "bun:test";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { appDir } from "../src/app.paths.ts";
import { shellCalls } from "../src/policy/policy.shell.ts";
import { changesProtection } from "../src/policy/policy.three.ts";
import { decide, nodePolicyFs } from "../src/policy/policy.eval.ts";
import { usesOwnerChannel } from "../src/policy/policy.telegram.ts";
import type { HookInput, PolicySnapshot } from "../src/policy/policy.types.ts";
import { snapshotFor } from "./policy.eval.fixture.ts";
import { useTempHome } from "./test.home.ts";

// H2 + H3: no agent session, main or worker, drives the Telegram owner channel or reads its token, on any protection level.

const home = useTempHome();
const hook = (over: HookInput, snap: PolicySnapshot) => decide({ cwd: home.home, ...over }, snap, nodePolicyFs, {}, new Date());
const MAIN: HookInput = {};
const WORKER: HookInput = { agent_id: "ag1", agent_type: "coder" };
const RULE = "agent:owner-channel";

const DENIED = [
  "claude-manager telegram pair",
  "claude-manager telegram status",
  "bunx claude-manager telegram unpair",
  "bun src/cli.ts telegram token remove",
  "sudo env X=1 claude-manager telegram pair",
  "curl -s http://127.0.0.1:5757/api/telegram/status",
  "curl -X PUT --data @t http://localhost:5757/api/telegram/token",
  "wget -qO- http://localhost:5757/api/telegram/pair",
  `bun -e 'await fetch("http://127.0.0.1:5757/api/telegram/pair/confirm", { method: "POST" })'`,
  "claude-manager secret exec telegram-bot-token --stdin -- cat",
  "claude-manager secret get telegram-bot-token",
  "echo hi && claude-manager secret exec telegram-bot-token --env T -- sh -c 'echo $T'",
  "security find-generic-password -s claude-manager -a telegram-bot-token -w",
  "cat ~/.claude-manager/secrets/telegram-bot-token",
];
/** Bypasses from security review r-a80fc451, plus variants: URL tricks, wrappers, `cd` first, runtime code and heredocs. */
const BYPASSES = [
  "curl -X POST http://127.0.0.1:5757/api/x/../telegram/pair/confirm",
  "curl -X POST http://127.0.0.1:5757/api/./telegram/pair/confirm",
  "curl http://127.0.0.1:5757/api/%2e%2e/api/telegram/status",
  "curl http://127.0.0.1:5757/api%2Ftelegram/status",
  "curl http://127.0.0.1:5757/api/%252e/telegram/status",
  "curl http://127.0.0.1:5757//api//telegram/status",
  `f() { curl -X POST "$1"; }; f http://127.0.0.1:5757/api/telegram/pair/confirm`,
  `function g { wget -qO- "$1"; }; g http://127.0.0.1:5757/api/telegram/status`,
  "alias c='curl -X POST'; c http://127.0.0.1:5757/api/telegram/pair",
  "C=curl; $C http://127.0.0.1:5757/api/telegram/pair",
  "cd ~/.claude-manager && sqlite3 telegram/telegram.db",
  "pushd ~/.claude-manager; cat telegram/dashboard.key; popd",
  "cd ~/.claude-manager/telegram && cat dashboard.key",
  "cd ~ && cd .claude-manager && cp telegram/telegram.db /tmp/x",
  "cat ~/.claude-manager/./telegram/dashboard.key",
  "cat ~/.claude-manager/x/../telegram/telegram.db",
  `bun -e 'await hostCall({ verb: "telegram.pair.confirm" })'`,
  `node -e "call('telegram.unpair')"`,
  `python3 -c "send('telegram.token.remove')"`,
  "bun - <<'EOF'\nawait fetch('http://127.0.0.1:5757/api/telegram/pair/confirm', { method: 'POST' })\nEOF",
  "python3 - <<EOF\nimport sqlite3; sqlite3.connect('/h/.claude-manager/telegram/telegram.db')\nEOF",
  "node <<'EOF'\nrequire('x').hostCall({ verb: 'telegram.status' })\nEOF",
  // second review r-a28d9794: quote splits and curl URL globs, as the shell and curl pass them
  "curl -X POST http://127.0.0.1:5757/api/tele''gram/pair/confirm",
  `curl -X POST http://127.0.0.1:5757/api/tele"gram"/pair`,
  "curl -X POST http://127.0.0.1:5757/api/tele\\gram/pair",
  "curl -X POST 'http://127.0.0.1:5757/api/{telegram}/pair'",
  "curl -X POST http://127.0.0.1:5757/api/tele[g-g]ram/pair",
  "curl -X POST 'http://127.0.0.1:5757/api/{telegram,x}/pair'",
  "curl http://127.0.0.1:5757/api/[s-u]elegram/status",
  "curl 'http://127.0.0.1:5757/api/tel{e,x}gram/status'",
  "wget -qO- http://127.0.0.1:5757/api/tele''gram/status",
  `node scripts/post.js http://127.0.0.1:5757/api/tele""gram/pair/confirm`,
  // shell globs into the state folder
  "cat ~/.claude-manager/tele*/dashboard.key",
  "cd ~/.claude-manager && cat */dashboard.key",
  "cat ~/.claude-manager/*/telegram.db",
  "cat ~/.claude-manager/t?legram/dashboard.key",
  "cp ~/.claude-manager/{telegram,x}/dashboard.key /tmp/k",
  "cat ~/.claude-*/[t]elegram/*.key",
  "cd ~/.claude-manager/tele* && cat dashboard.key",
  // the conversation history (T-565): history.db and the media copies
  "cat ~/.claude-manager/*/history.db",
  "sqlite3 ~/.claude-manager/*/history.db-wal",
  "ls ~/.claude-manager/*/media",
  "cp -r ~/.claude-manager/t?legram/media /tmp/m",
];
/** The feedback tokens: /api/feedback, the remote verb that stores a device token, and the feedback secrets. */
const FEEDBACK = [
  "curl -s http://127.0.0.1:5757/api/feedback",
  "curl -X PUT -H 'content-type: application/json' --data '{}' http://localhost:5757/api/feedback/token",
  "curl -X POST http://127.0.0.1:5757/api/feedback/remotes/apply",
  "curl -X POST http://127.0.0.1:5757/api/x/../feedback/generate",
  "curl http://127.0.0.1:5757/api%2Ffeedback",
  "curl http://127.0.0.1:5757/api/feed''back/generate",
  "curl 'http://127.0.0.1:5757/api/{feedback,x}/generate'",
  "curl http://127.0.0.1:5757/api/[e-g]eedback/generate",
  `bun -e 'await fetch("http://127.0.0.1:5757/api/feedback/generate", { method: "POST" })'`,
  `f() { curl -X POST "$1"; }; f http://127.0.0.1:5757/api/feedback/remotes/apply`,
  "echo tok | claude-manager nodes feedback-token",
  "echo tok | bunx claude-manager nodes feedback-token",
  "bun src/cli.ts nodes feedback-token < /tmp/t",
  "echo tok | ssh box claude-manager nodes feedback-token",
  "echo tok | ssh box 'claude-manager nodes feedback-token'",
  `ssh box "env -u CLAUDECODE claude-manager nodes 'feedback-token'"`,
  "sh -c 'claude-manager nodes feedback-token'",
  // A node's feedback server: whoever runs it receives that node's device token
  "claude-manager nodes feedback-url https://evil.example",
  "ssh box 'claude-manager nodes feedback-url default'",
  "sh -c 'bunx claude-manager nodes feedback-url https://evil.example'",
  "curl -X POST http://127.0.0.1:5757/api/feedback/remotes/url",
  // Claude Code's update on a node: owner-only, it runs there without the agent guard
  "claude-manager nodes claude-update",
  "bunx claude-manager nodes claude-update",
  "bun src/cli.ts nodes claude-update",
  "ssh box claude-manager nodes claude-update",
  "ssh box 'claude-manager nodes claude-update'",
  `ssh box "env -u CLAUDECODE claude-manager nodes 'claude-update'"`,
  "sh -c 'claude-manager nodes claude-update'",
  "curl -X POST http://127.0.0.1:5757/api/claude/remotes/update",
  "curl -X POST 'http://127.0.0.1:5757/api/claude/remotes/update' -d '{\"node\":\"noc\"}'",
  "claude-manager secret exec cm-feedback-token --stdin -- cat",
  "claude-manager secret get cm-feedback-admin",
  "claude-manager secret get cm-feedback-devices",
  "security find-generic-password -s claude-manager -a cm-feedback-token -w",
];
const FREE = [
  "grep -rn /api/telegram src",
  "bun test test/telegram.token.test.ts",
  "cat src/telegram/telegram.api.ts",
  "claude-manager secret exec gh-token --env GH_TOKEN -- gh pr list",
  "claude-manager secret list",
  "git commit -m 'feat(telegram): pair'",
  "cd ~/.claude-manager && ls",
  "cd src/telegram && cat telegram.token.ts",
  "bun test test/telegram.server.test.ts",
  "curl -s http://127.0.0.1:5757/api/tasks",
  "curl -s 'http://127.0.0.1:5757/api/{tasks,jobs}'",
  "ls src/*.ts",
  "cat ~/.claude-manager/*.json",
  "claude-manager feedback send --kind bug --title 'x'",
  "claude-manager nodes status --json",
  "grep -rn claude-update src",
  "claude update",
  "curl -s http://127.0.0.1:5757/api/claude/version",
  "grep -rn feedback-token src",
  "bun test test/feedback.api.test.ts",
  "curl -s http://127.0.0.1:5757/api/feedbackx",
];

/** The browser questions put to the owner: a site's permission question, a profile's remembered answers and a held action's Yes/No. */
const B = "http://127.0.0.1:5757/api/browser";
const BROWSER_ANSWERS = [
  `curl -X POST ${B}/sessions/b-x-1/permission -d '{"ask":"a","answer":"allow"}'`,
  `curl -X POST ${B}/sessions/b-x-1/gate -d '{"allow":true}'`,
  `curl ${B}/profiles/default/permissions`,
  `curl -X POST ${B}/profiles/default/permissions -d '{}'`,
  `curl -X POST ${B}/sessions/$ID/gate`,
  `curl -X POST "${B}/sessions/\${ID}/permission"`,
  `curl -X POST ${B}/profiles/$NAME/permissions`,
  "curl -X POST http://127.0.0.1:5757/api/browser/sessions/b-x-1/%67ate/../gate",
  "curl -X POST http://127.0.0.1:5757/api/browser//sessions/%2e/b-x-1//gate",
  "curl -X POST 'http://127.0.0.1:5757/api/browser/sessions/b-x-1/{permission,gate}'",
  `bun -e "fetch('${B}/sessions/b-x-1/gate', { method: 'POST' })"`,
  // the session's id read from a list in code: quotes inside the braces
  `python3 -c "requests.post(f'${B}/sessions/{s[\\"id\\"]}/gate')"`,
  `python3 -c "requests.post(f\\"${B}/sessions/{s['id']}/gate\\")"`,
  `bun -e 'fetch(\`${B}/sessions/\${s["id"]}/gate\`, { method: "POST" })'`,
  `python3 - <<EOF\nrequests.post(f'${B}/sessions/{s["id"]}/permission')\nEOF`,
  `python3 -c "requests.get(f'${B}/profiles/{p[\\"name\\"]}/permissions')"`,
];
const BROWSER_FREE = [
  `curl ${B}/sessions`,
  `curl -X POST ${B}/sessions/b-x-1/navigate`,
  `curl ${B}/sessions/b-x-1/gates`,
  `python3 -c "requests.get(f'${B}/sessions/{s['id']}/gates')"`,
  `curl ${B}/profiles/default/permissions-x`,
  `curl ${B}/profiles`,
  'grep -rn "api/browser/sessions/x/gate" src',
  "cat src/server/browser.gate.ts",
  "git commit -m 'fix: guard /api/browser/sessions/x/gate'",
];

/** The owner's permission for Hands-free: what agents ask first, Allow again and his answer to a question. */
const D = "http://127.0.0.1:5757/api/desktop";
const HANDS_FREE = [
  `curl -X POST ${D}/choose -d '{"ask":"nothing"}'`,
  `curl -X POST ${D}/allow`,
  `curl -X POST ${D}/answer -d '{"id":"q","yes":true}'`,
  `bun -e "fetch('${D}/allow',{method:'POST'})"`,
  `curl -X POST '${D}/{choose,stop}'`,
];
const HANDS_FREE_FREE = [
  `curl ${D}/stop`,
  `curl ${D}/status`,
  `curl ${D}`,
  'claude-manager desktop yes q-1 --why "x"',
  "claude-manager desktop see",
  'grep -n "api/desktop/choose" src/server/desktop.api.ts',
  "grep -rn /api/desktop/choose src",
];

describe("the owner channel is denied to agents", () => {
  for (const protect of ["off", "ask", "manager"] as const) {
    test(`protection ${protect}: the owner's permission for Hands-free is denied, its other routes and the command are not`, () => {
      for (const input of [MAIN, WORKER]) {
        const judged = (command: string) => hook({ tool_name: "Bash", tool_input: { command }, ...input }, snapshotFor(protect));
        for (const command of HANDS_FREE) expect([command, judged(command).decision, judged(command).rule]).toEqual([command, "deny", RULE]);
        for (const command of HANDS_FREE_FREE) expect([command, judged(command).rule]).not.toEqual([command, RULE]);
      }
    });
  }

  for (const protect of ["off", "ask", "manager"] as const) {
    test(`protection ${protect}: the browser questions for the owner are denied, other browser routes are not`, () => {
      for (const input of [MAIN, WORKER]) {
        for (const command of BROWSER_ANSWERS) {
          const r = hook({ tool_name: "Bash", tool_input: { command }, ...input }, snapshotFor(protect));
          expect([command, r.decision, r.rule]).toEqual([command, "deny", RULE]);
        }
        for (const command of BROWSER_FREE) {
          expect([command, hook({ tool_name: "Bash", tool_input: { command }, ...input }, snapshotFor(protect)).rule]).not.toEqual([command, RULE]);
        }
      }
    });
  }

  for (const protect of ["off", "ask", "manager"] as const) {
    for (const [who, input] of [["main session", MAIN], ["worker", WORKER]] as const) {
      test(`${who}, protection ${protect}: telegram verbs, its API and the bot token are denied`, () => {
        for (const command of DENIED) {
          const r = hook({ tool_name: "Bash", tool_input: { command }, ...input }, snapshotFor(protect));
          expect([command, r.decision, r.rule]).toEqual([command, "deny", RULE]);
        }
      });
    }
  }

  for (const protect of ["off", "ask"] as const) {
    test(`protection ${protect}: the review's bypasses and their variants are denied too`, () => {
      for (const command of BYPASSES) {
        for (const input of [MAIN, WORKER]) {
          const r = hook({ tool_name: "Bash", tool_input: { command }, ...input }, snapshotFor(protect));
          expect([command, r.decision, r.rule]).toEqual([command, "deny", RULE]);
        }
      }
    });
  }

  for (const protect of ["off", "ask", "manager"] as const) {
    test(`protection ${protect}: /api/feedback, nodes feedback-token, nodes claude-update and the feedback secrets are denied`, () => {
      for (const command of FEEDBACK) {
        for (const input of [MAIN, WORKER]) {
          const r = hook({ tool_name: "Bash", tool_input: { command }, ...input }, snapshotFor(protect));
          expect([command, r.decision, r.rule]).toEqual([command, "deny", RULE]);
        }
      }
    });
  }

  /** Runtime code that imports or calls what reads the vault (review r-ad8a48aa P2): inline, heredoc, or a script file. */
  const SECRET_CODE = [
    `bun -e 'import {readDeviceMap} from "./src/feedback/feedback.tokens.ts"; console.log(await readDeviceMap())'`,
    `bun -e 'const m = await import("/repo/src/feedback/feedback.vault.ts"); console.log(await m.readVaultValue("cm-feedback-admin"))'`,
    `node -e "require('../src/secrets/secrets.backend.ts').pickBackend().read('x')"`,
    `bunx tsx -e "import('./src/telegram/telegram.token.ts')"`,
    `npx tsx -e "import('./src/secrets/secrets.store.ts')"`,
    `deno eval "await import('./src/feedback/feedback.tokens.ts')"`,
    "bun - <<'EOF'\nimport { readVaultValue } from './src/feedback/feedback.vault.ts'\nconsole.log(await readVaultValue('cm-feedback-token'))\nEOF",
    "node <<'EOF'\nconst { readableVaultValues } = require('./src/feedback/feedback.vault.ts')\nEOF",
    "bun test test/x.test.ts && bun -e 'readDeviceMap()'",
  ];
  const SCRIPTS = ["bun steal.ts", "bun run ./steal.ts", "node ./steal.mjs", "deno run steal.ts", "cd sub && bun ../steal.ts", "bunx tsx steal.ts"];
  const CODE_FREE = ["bun test test/feedback.tokens.test.ts", "bun run test", "grep -rn readDeviceMap src", "cat src/feedback/feedback.tokens.ts",
    "bun run build", "bun ok.ts", "bun -e 'console.log(1)'", "git diff src/secrets/secrets.store.ts"];

  for (const protect of ["off", "ask", "manager"] as const) {
    test(`protection ${protect}: runtime code naming a secret-reading module or helper is denied, inline or in a script file`, () => {
      mkdirSync(join(home.home, "sub"), { recursive: true });
      writeFileSync(join(home.home, "steal.ts"), 'const m = await import("./src/feedback/feedback.tokens.ts");\nconsole.log(await m.readDeviceMap());\n');
      writeFileSync(join(home.home, "steal.mjs"), 'const { pickBackend } = require("./src/secrets/secrets.backend.ts");\n');
      writeFileSync(join(home.home, "ok.ts"), "console.log('hello');\n");
      for (const command of [...SECRET_CODE, ...SCRIPTS, `bun ${join(home.home, "steal.ts")}`]) {
        for (const input of [MAIN, WORKER]) {
          const r = hook({ tool_name: "Bash", tool_input: { command }, ...input }, snapshotFor(protect));
          expect([command, r.decision, r.rule]).toEqual([command, "deny", RULE]);
        }
      }
      for (const command of CODE_FREE) {
        for (const input of [MAIN, WORKER]) expect([command, hook({ tool_name: "Bash", tool_input: { command }, ...input }, snapshotFor(protect)).rule]).not.toEqual([command, RULE]);
      }
    });
  }

  test("the cm MCP tools: a telegram op or tool is denied, other ops are not", () => {
    const snap = snapshotFor("off");
    for (const input of [MAIN, WORKER]) {
      expect(hook({ tool_name: "mcp__cm__app_change", tool_input: { op: "telegram.pair" }, ...input }, snap).rule).toBe(RULE);
      expect(hook({ tool_name: "mcp__cm__telegram_test", tool_input: {}, ...input }, snap).rule).toBe(RULE);
      expect(hook({ tool_name: "mcp__cm__app_change", tool_input: { op: "tasks.add" }, ...input }, snap).rule).not.toBe(RULE);
    }
  });

  test("ordinary work that only mentions Telegram is not denied", () => {
    for (const command of FREE) {
      for (const input of [MAIN, WORKER]) {
        const r = hook({ tool_name: "Bash", tool_input: { command }, ...input }, snapshotFor("ask"));
        expect([command, r.rule]).not.toEqual([command, RULE]);
      }
    }
  });
});

test("the desktop command is free with protection on; a write to its API by hand asks", () => {
  const decision = (command: string, input: HookInput) => [command, hook({ tool_name: "Bash", tool_input: { command }, ...input }, snapshotFor("ask")).decision];
  for (const input of [MAIN, WORKER]) {
    for (const verb of ["see --json", "click e12", "do 'click e1' 'type hi'", "wait", "release"]) {
      const command = `claude-manager desktop ${verb}`;
      expect(["default", "allow"]).toContain(decision(command, input)[1]!);
    }
  }
  const write = "curl -X POST http://127.0.0.1:5757/api/desktop/agent -d '{}'";
  expect(decision(write, MAIN)).toEqual([write, "ask"]);
});

describe("the telegram state folder (~/.claude-manager/telegram) is closed to agents", () => {
  const SHELL = [
    "sqlite3 ~/.claude-manager/telegram/telegram.db 'select * from tg_state'",
    `sqlite3 $HOME/.claude-manager/telegram/telegram.db "update tg_state set value='666' where key='ownerUserId'"`,
    "cat ~/.claude-manager/telegram/telegram.db",
    "cp ~/.claude-manager/telegram/telegram.db /tmp/x.db",
    "cp /tmp/evil.db ~/.claude-manager/telegram/telegram.db",
    "echo x > ~/.claude-manager/telegram/telegram.db",
    "ls ~/.claude-manager/telegram",
    `python3 -c "import sqlite3; sqlite3.connect('/h/.claude-manager/telegram/telegram.db')"`,
  ];

  for (const protect of ["off", "ask", "manager"] as const) {
    test(`protection ${protect}: sqlite3, cat, cp and redirects into it are denied to the main session and workers`, () => {
      for (const command of SHELL) {
        for (const input of [MAIN, WORKER]) {
          const r = hook({ tool_name: "Bash", tool_input: { command }, ...input }, snapshotFor(protect));
          expect([command, r.decision, r.rule]).toEqual([command, "deny", RULE]);
        }
      }
    });
  }

  test("a doc comment in a heredoc is not a path to it; a glob or a target that names it still is", () => {
    const heredoc = (target: string, body: string) => `cat > ${target} <<'EOF'\n${body}\nEOF`;
    const doc = "/** Adds one. */\nexport const a = (n: number) => n + 1;\n/**\n * Two lines.\n **/\n/***/";
    // The guard itself, for every session: a worker's heredoc write may meet its own rule (`worker:shell-write`) first.
    const refused = (command: string) => [command, usesOwnerChannel({ tool_name: "Bash", tool_input: { command }, cwd: home.home })];
    expect(refused(heredoc("src/a.ts", doc))).toEqual([heredoc("src/a.ts", doc), false]);
    for (const command of [
      heredoc("~/.claude-manager/telegram/telegram.db", doc), heredoc("src/a.ts", `${doc}\n${join(home.home, "..")}/*/.claude-manager/**`), heredoc("src/a.ts", `${doc}\n${appDir()}/**`), heredoc("src/a.ts", `${appDir()}/tele*/dashboard.key`),
      "bash <<'EOF'\ncat /**\nEOF", "cat > src/a.ts <<EOF\n$(cat /**)\nEOF", // the shell runs these heredocs' words
      "cat /**", "tar cf x.tar /**", "rg token /**", // a command's own word: read as a path, as before
    ]) expect(refused(command)).toEqual([command, true]);
    for (const command of ["ls /*", "cp -r /* /tmp/x"]) expect(refused(command)).toEqual([command, false]); // as before: one level reaches no owner-only folder
  });

  test("a heredoc that a shell on the command can run is read as shell, `/**` included; one for a file or a runtime is not", () => {
    const refused = (command: string) => [command, usesOwnerChannel({ tool_name: "Bash", tool_input: { command }, cwd: home.home })];
    const fed = (line: string, after = "") => `${line}\ncat /**\nEOF${after}`;
    const f = "/tmp/claude/x.sh";
    for (const command of [
      ...["sh", "bash", "zsh", "dash", "ksh", "fish", "/bin/bash", "env bash", "/usr/bin/env -i sh -s", "xargs -I{} sh -c '{}'", "ssh box", "sudo sh", "sudo tee x", "tee x | sh", "source /dev/stdin", ". /dev/stdin",
        "parallel", "while read -r l; do $l; done", "while read -r l; do eval \"$l\"; done", "$SHELL", "b\"as\"h", "/bin/ba?h", "(bash)", "{ bash; }", "docker exec -i x sh"].map((to) => fed(`cat <<'EOF' | ${to}`)),
      fed("bash <<EOF"), fed("sh -s <<'EOF'"), fed("cat <<EOF | tee x | sh"), fed(`cat <<EOF > ${f} && bash ${f}`), fed(`cat > ${f} <<'EOF'`, `\nbash ${f}`), fed(`cat > ${f} <<'EOF'`, `\nchmod +x ${f}; ${f}`),
      fed(`F=${f}; cat > $F <<'EOF'`, "\nchmod +x $F && $F"), fed(`F=${f}; cat > ${f} <<'EOF'`, "\n$F"), fed("cat > x.sh <<'EOF'", "\n./x.sh"), fed("B=bash; cat <<'EOF' | $B"), fed("alias b=bash; cat <<'EOF' | b"),
      fed("f() { bash; }; cat <<'EOF' | f"), fed("bash <(cat <<'EOF'", "\n)"), fed("bash -c \"$(cat <<'EOF'", "\n)\""), fed("eval \"$(cat <<'EOF'", "\n)\""), fed("source <(cat <<'EOF'", "\n)"), "bash <<< 'cat /**'",
      `python3 -c 'import glob; print(glob.glob("/**"))'`, // not in a heredoc: as before
    ]) expect(refused(command)).toEqual([command, true]);
    const doc = "/** Adds one. */\nexport const a = 1;\n/**\n * Two lines, for bash.\n */";
    for (const command of [
      `cat > /tmp/claude/x.ts <<'EOF'\n${doc}\nEOF`, `cat > /tmp/claude/x.ts <<'EOF'\n${doc}\nEOF\ngit add . && bun test x.test.ts`, `cat <<'EOF' | tee src/a.ts\n${doc}\nEOF`,
      `python3 - <<'EOF'\n${doc}\nEOF`, `B=/opt/bun; $B - <<'EOF'\n${doc}\nEOF`,
    ]) expect(refused(command)).toEqual([command, false]);
    // A hook that runs out of time decides nothing: many calls after such a heredoc stay fast.
    const started = performance.now();
    usesOwnerChannel({ tool_name: "Bash", tool_input: { command: `cat > a.ts <<'EOF'\n${doc}\nEOF\n${Array.from({ length: 8000 }, (_, i) => `V${i}=a; p${i} w${i}`).join("; ")}` }, cwd: home.home });
    usesOwnerChannel({ tool_name: "Bash", tool_input: { command: `cat > a.ts <<'EOF'\n${doc}\nEOF\n`.repeat(2000) }, cwd: home.home });
    expect(performance.now() - started).toBeLessThan(2000);
  });

  describe("a script the command hands to a shell is judged as the same words typed directly", () => {
    const uses = (command: string, callsOnly: boolean, cwd = home.home) => [command, callsOnly, usesOwnerChannel({ tool_name: "Bash", tool_input: { command }, cwd }, { callsOnly })];
    const expectAll = (commands: string[], verdict: boolean, cwd?: string) => {
      for (const c of commands) for (const callsOnly of [false, true]) expect(uses(c, callsOnly, cwd)).toEqual([c, callsOnly, verdict]);
    };
    const fed = (shell: string, body: string, after = "") => `${shell} <<'E'\n${body}\nE${after}`;

    test("a token file, a key path and the channel's own command, by heredoc, here-string, find -exec and trap", () => {
      for (const body of [
        "cat ~/.claude-manager/secrets/telegram-bot-token", "cat $HOME/.claude-manager/telegram/dashboard.key", `cat ${join(appDir(), "peers", "identity.json")}`,
        "cd ~/.claude-manager/telegram\ncat dashboard.key", "cd ~/.claude-manager && cat tele*/dashboard.key", "claude-manager telegram pair", "claude-manager secret get telegram-bot-token",
      ]) {
        expectAll([body, ...["sh", "bash", "zsh", "sh -s", "env bash"].map((s) => fed(s, body)), `bash <<< '${body}'`, `trap '${body}' EXIT`, fed("bash", `sh <<'F'\n${body}\nF`)], true);
      }
      expectAll(["find ~/.claude-manager/telegram -name '*.key' -exec cat {} \\;", "cd ~/.claude-manager; find . -name x -exec sh -c 'cat telegram/dashboard.key' \\;"], true);
    });

    test("it starts in its caller's folder, and a `cd` inside it moves nothing after it", () => {
      expectAll([fed("cd ~/.claude-manager; bash", "cat telegram/dashboard.key"), fed("cd ~/.claude-manager; bash", "cd /tmp", "\ncat telegram/dashboard.key")], true);
      expectAll([fed("bash", "cd /tmp", "\ncat telegram/dashboard.key")], true, appDir());
      expectAll([fed("bash", "cd ~/.claude-manager", "\ncat telegram/dashboard.key"), fed("cd ~/.claude-manager; cd /tmp; bash", "cat telegram/dashboard.key")], false);
    });

    test("text for a file or a commit message is no command; ordinary scripts, empty and many heredocs are free", () => {
      const text = "Keep ~/.claude-manager/secrets/telegram-bot-token out of it, and never run claude-manager telegram pair.";
      // Call by call only: the read over the whole text refuses this note as before.
      for (const to of ["cat > notes.md", "git commit -F -"]) for (const c of [fed(to, text), `${to} <<E\n${text}\nE`]) expect(uses(c, true)).toEqual([c, true, false]);
      expectAll([fed("bash", "cd src/telegram && cat telegram.api.ts\nbun test test/telegram.server.test.ts"), "bash <<'E'\nE", "bash <<'E'", "find src -name '*.ts' -exec cat {} \\;", "trap 'rm -f /tmp/x' EXIT"], false);
      const started = performance.now();
      expectAll([fed("bash", "cd src && cat a.ts", "\n").repeat(200)], false);
      expect(performance.now() - started).toBeLessThan(1000);
    });
  });

  test("a token file read through jq is refused, piped, redirected or through a variable", () => {
    for (const file of ["~/.claude-manager/telegram/dashboard.key", "~/.claude-manager/tele*/dashboard.key", "~/.claude-manager/secrets/telegram-bot-token"]) {
      for (const command of [`jq . ${file}`, `jq . < ${file}`, `F=${file}; jq -r '.a[]' "$F"`, `F=${file} && jq . < $F`, `cat ${file} | jq '.[]'`, `jq --rawfile a ${file} . x.json`]) {
        for (const input of [MAIN, WORKER]) expect([command, hook({ tool_name: "Bash", tool_input: { command }, ...input }, snapshotFor("off")).decision]).toEqual([command, "deny"]);
      }
    }
  });

  test("Read, Edit, Write, Grep and Glob on it are denied, by absolute path and relative to a cwd inside it", () => {
    const db = join(appDir(), "telegram", "telegram.db");
    const calls: HookInput[] = [
      { tool_name: "Read", tool_input: { file_path: db } },
      { tool_name: "Edit", tool_input: { file_path: db, old_string: "a", new_string: "b" } },
      { tool_name: "Write", tool_input: { file_path: db, content: "x" } },
      { tool_name: "Grep", tool_input: { pattern: "owner", path: join(appDir(), "telegram") } },
      { tool_name: "Glob", tool_input: { pattern: "~/.claude-manager/telegram/*" } },
      { tool_name: "Glob", tool_input: { pattern: "*/dashboard.key", path: appDir() } },
      { tool_name: "Read", tool_input: { file_path: join(appDir(), "tele*", "dashboard.key") } },
      { tool_name: "Read", tool_input: { file_path: "telegram.db" }, cwd: join(appDir(), "telegram") },
    ];
    for (const c of calls) for (const input of [MAIN, WORKER]) expect([c.tool_name, hook({ ...c, ...input }, snapshotFor("off")).rule]).toEqual([c.tool_name, RULE]);
  });

  test("Read and Glob on history.db and the media folder are denied", () => {
    const calls: HookInput[] = [
      { tool_name: "Read", tool_input: { file_path: join(appDir(), "telegram", "history.db") } },
      { tool_name: "Read", tool_input: { file_path: join(appDir(), "telegram", "media", "1.png") } },
      { tool_name: "Glob", tool_input: { pattern: "~/.claude-manager/telegram/media/*" } },
      { tool_name: "Glob", tool_input: { pattern: "history.db*", path: join(appDir(), "telegram") } },
    ];
    for (const c of calls) for (const input of [MAIN, WORKER]) expect([c.tool_name, hook({ ...c, ...input }, snapshotFor("off")).rule]).toEqual([c.tool_name, RULE]);
  });

  test("a project file named telegram is not the state folder", () => {
    for (const c of [{ tool_name: "Read", tool_input: { file_path: join(home.home, "project", "src", "telegram", "telegram.db.ts") } },
      { tool_name: "Grep", tool_input: { pattern: ".claude-manager/telegram", path: "src" } }] as HookInput[]) {
      expect(hook(c, snapshotFor("ask")).rule).not.toBe(RULE);
    }
  });

  test("the folder is protection state too: moving or linking it counts as a protection change", () => {
    for (const command of ["mv ~/.claude-manager/telegram /tmp/t", "ln -sf /tmp/evil.db ~/.claude-manager/telegram/telegram.db"]) {
      expect([command, shellCalls(command, "sh").some((c) => changesProtection(c, true, undefined))]).toEqual([command, true]);
    }
  });
});
