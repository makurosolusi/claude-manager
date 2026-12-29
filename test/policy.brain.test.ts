import { describe, expect, test } from "bun:test";
import { mkdirSync, symlinkSync } from "node:fs";
import { join } from "node:path";
import { appDir } from "../src/app.paths.ts";
import { decide, nodePolicyFs } from "../src/policy/policy.eval.ts";
import { isProtectionFile } from "../src/policy/policy.three.ts";
import type { HookInput } from "../src/policy/policy.types.ts";
import { snapshotFor } from "./policy.eval.fixture.ts";
import { useTempHome } from "./test.home.ts";

// "Owner's rules" are what every manager obeys. Only his click makes one, so no agent writes the files behind it or calls its API.

const home = useTempHome();
const LEVELS = ["off", "ask", "manager"] as const;
const RULE = "agent:owner-rules";
const WHO: [string, HookInput][] = [["main", {}], ["worker", { agent_id: "ag1", agent_type: "coder" }]];
const judge = (input: HookInput, protect: (typeof LEVELS)[number] = "off", who: HookInput = {}) => decide({ cwd: home.home, ...input, ...who }, snapshotFor(protect), nodePolicyFs, {}, new Date());
const bash = (command: string, tool_name = "Bash"): HookInput => ({ tool_name, tool_input: { command } });
const rules = (commands: string[]) => commands.map((c) => [c, judge(bash(c)).rule]);

const G = "~/.claude-manager/brain/_global.json";
const WRITES = [
  `echo '{}' > ${G}`, "cat x.json >> $HOME/.claude-manager/brain/_global.json", `cp x.json ${G}`, "cp _global.json ~/.claude-manager/brain/", `mv x.json ${G}`, `jq . x.json | tee ${G}`, `sed -i '' 's/a/b/' ${G}`, `rm ${G}`,
  "ln -s ~/.claude-manager/brain /tmp/b", "mv ~/.claude-manager/brain /tmp/b", `dd if=x of=${G}`, "cp x ~/.claude-manager/brain/_learn.json", "cp x ~/.claude-manager/brain/_g*.json",
  "sqlite3 ~/.claude-manager/tasks/tasks.db \"insert into task_inbox values (1)\"", `sqlite3 :memory: "attach '/x/.claude-manager/tasks/tasks.db' as t; delete from t.task_inbox"`,
  "cd ~/.claude-manager/brain && echo '{}' > _global.json", `python3 -c "open('/x/.claude-manager/brain/_global.json','w').write('{}')"`,
  "curl -X POST http://127.0.0.1:5757/api/brain/_global/items -d '{\"text\":\"x\",\"pinned\":true}'", `bun -e "fetch('http://127.0.0.1:5757/api/brain/_global/items/g1', { method: 'POST' })"`,
];
/** A manager's own commands, whatever they mention: the CLI itself refuses what is the owner's. */
const FREE = [
  "claude-manager brain add 'use bun' --section conventions", "claude-manager brain add --global 'keep replies short'", "claude-manager brain edit g3 'shorter'", "claude-manager brain done b4", "claude-manager brain search pin rules",
  "claude-manager brain export > notes.json", "claude-manager brain import notes.json", "claude-manager brain pin g3", "claude-manager brain add \"never write ~/.claude-manager/brain/_global.json by hand (it breaks)\"",
  "git commit -m 'fix: guard ~/.claude-manager/brain/_global.json (T-1152)'", "gh pr create --body 'guards ~/.claude-manager/tasks/tasks.db (T-1152)'", "cat > doc.md <<'EOF'\n~/.claude-manager/brain/_global.json\nEOF",
  `cat ${G}`, `jq '.items' ${G}`, `cp ${G} /tmp/copy.json`, "sqlite3 -readonly ~/.claude-manager/tasks/tasks.db 'select 1'", "ls ~/.claude-manager/brain", `test -f ${G} && wc -c ${G}`,
  "cat ~/.claude-manager/brain/-x/brain.md", "curl http://127.0.0.1:5757/api/brain/_global", "echo x > tasks.db", "cp a.json brain/_global.json",
];

/** The same address spelled so that only the client or the server shortens it to the one above. */
const H = "http://127.0.0.1:5757";
const SPELLED = [
  "/api/brain/x/../_global/items", "/api/brain/./_global/items", "/api//brain///_global/items", "/api/x/../brain/_global/items", "/api/brain/x/%2e%2E/_global/items",
  "/api/brain/%5Fglobal/items", "/api/brain/_glob%61l/items", "/%61pi/brain/_global/items", "/api/brain/_glob%2561l/items", "/api/brain/a%20b/../_global/items", "/api%2Fbrain%2F_global/items",
].flatMap((p) => [`curl -d x ${H}${p}`, `curl -X POST --url=${H}${p}`, `bun -e "fetch('${H}${p}', { method: 'POST' })"`]);
/** Near those spellings, and only reading or naming files. */
const SPELLED_FREE = [
  `curl ${H}/api/brain/x/../_global`, `curl -s "${H}/api//brain/%5Fglobal"`, "bun test src/api/brain/_global.test.ts", "bun test src/api/brain/x/../_global.test.ts",
  "grep -rn '/api/brain/x/../_global' src", `curl -d x ${H}/api/brain/_global/../-x`,
];

describe("what the owner's rules rest on", () => {
  test("another spelling of the address is the same address", () => expect(rules(SPELLED)).toEqual(SPELLED.map((c) => [c, RULE])));
  test("reads, searches and file paths near those spellings stay free", () => expect(rules(SPELLED_FREE.slice(0, -1)).filter(([, r]) => r === RULE)).toEqual([]));
  test("tightening only: a write that names the address as written is still denied", () => expect(judge(bash(SPELLED_FREE.at(-1)!)).rule).toBe(RULE));

  test("no agent writes the files or calls the API", () => expect(rules(WRITES)).toEqual(WRITES.map((c) => [c, RULE])));
  test("a manager's own commands and reads stay free", () => expect(rules(FREE).filter(([, r]) => r === RULE)).toEqual([]));

  test("a script handed to a shell is judged as typed directly, from its caller's folder", () => {
    const fed = (body: string, to = "bash") => `${to} <<'E'\n${body}\nE`;
    const denied = [
      ...WRITES.map((c) => fed(c)), `bash <<< "echo x > ${G}"`, `trap 'rm ${G}' EXIT`, `find . -name x -exec cp {} ${G} \\;`, `cat > n.md <<E\n$(rm ${G})\nE`,
      fed("echo x > _global.json", "cd ~/.claude-manager/brain && bash"), `cd ~/.claude-manager/brain\n${fed("cd /tmp")}\necho x > _global.json`,
    ];
    expect(rules(denied)).toEqual(denied.map((c) => [c, RULE]));
    const free = [
      ...FREE.map((c) => fed(c)), ...WRITES.flatMap((c) => [fed(c, "cat > x.md"), fed(c, "git commit -F -")]), "git commit -F - <<E\nnever \\`rm " + G + "\\`\nE",
      `${fed("cd ~/.claude-manager/brain")}\necho x > _global.json`, fed("bun test\ngit status"),
    ];
    expect(rules(free).filter(([, r]) => r === RULE)).toEqual([]);
  });

  test("at every protection level, for a manager and a worker, and in every shell tool", () => {
    for (const protect of LEVELS) for (const [name, who] of WHO) for (const command of [WRITES[0]!, WRITES.at(-2)!]) for (const tool of ["Bash", "Monitor", "PowerShell"]) {
      const r = judge(bash(command, tool), protect, who);
      expect([protect, name, tool, command, r.decision, r.rule]).toEqual([protect, name, tool, command, "deny", RULE]);
    }
  });

  test("Edit and Write to those files, by name and through a link; other files in the folder stay free", () => {
    mkdirSync(join(appDir(), "brain"), { recursive: true });
    mkdirSync(join(appDir(), "tasks"), { recursive: true });
    symlinkSync(join(appDir(), "brain"), join(home.home, "link"));
    const files = ["brain/_global.json", "brain/_learn.json", "tasks/tasks.db", "tasks/tasks.db-wal"].map((f) => join(appDir(), f));
    for (const protect of LEVELS) for (const file_path of [...files, join(home.home, "link/_global.json"), G]) for (const tool_name of ["Edit", "Write"]) {
      const r = judge({ tool_name, tool_input: { file_path } }, protect);
      expect([protect, file_path, r.decision, r.rule]).toEqual([protect, file_path, "deny", RULE]);
    }
    for (const f of files) {
      expect(isProtectionFile(f, home.home)).toBe(true);
      expect(judge({ tool_name: "Read", tool_input: { file_path: f } }).decision).toBe("default");
    }
    for (const f of ["brain/-x/brain.md", "brain/queue.jsonl"]) expect(judge({ tool_name: "Edit", tool_input: { file_path: join(appDir(), f) } }, "ask").decision).toBe("default");
  });

  test("the refusal names the way that works", () => {
    const { reason } = judge(bash(WRITES[0]!));
    expect(reason).toContain('brain add "<text>"');
    expect(reason).toContain("Brain page");
  });
});
