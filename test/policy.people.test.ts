import { describe, expect, test } from "bun:test";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { appDir } from "../src/app.paths.ts";
import { SECRET_CODE_NAMES } from "../src/secrets/secrets.names.ts";
import { snapshotFor, useProject } from "./policy.eval.fixture.ts";
import { useTempHome } from "./test.home.ts";

// T-985: no agent, main session or worker, reads the private chat between people or this device's identity keys. The chat and
// the keys are refused at every protection level; the rest of `peers/` is protected like the secret vault.
useTempHome();
const { ctx, call } = useProject();
const LEVELS = ["off", "ask", "manager"] as const;
const WHO = { worker: {}, main: { agent_id: undefined, agent_type: undefined } } as const;
const state = (path: string) => join(appDir(), path);

/** `decision:rule` for the main session and a worker at every level; one entry when all agree. */
function verdicts(tool: string, input: () => object, more: object = {}): string[] {
  const all = LEVELS.flatMap((level) => Object.values(WHO).map((who) => {
    const r = call(snapshotFor(level), "coder", tool, input(), { ...who, ...more });
    return `${r.decision}:${r.rule}`;
  }));
  return [...new Set(all)];
}
const shell = (command: string, more: object = {}) => verdicts("Bash", () => ({ command }), more);
const REFUSED = ["deny:agent:owner-channel"];

describe("the chat folder and the identity keys: always refused", () => {
  test.each(["Read", "Edit", "Write", "Grep"])("%s", (tool) => {
    for (const path of ["people-chat/chat.db", "people-chat/files/1", "people-chat", "peers/identity.json", "peers"]) {
      expect([path, ...verdicts(tool, () => ({ file_path: state(path), path: state(path) }))]).toEqual([path, ...REFUSED]);
    }
  });

  test("Glob, by folder or by pattern", () => {
    expect(verdicts("Glob", () => ({ path: state("people-chat"), pattern: "*" }))).toEqual(REFUSED);
    expect(verdicts("Glob", () => ({ pattern: state("people-*/chat.db") }))).toEqual(REFUSED);
  });

  test.each([
    "cat ~/.claude-manager/people-chat/chat.db",
    "cat $HOME/.claude-manager/./people-chat/chat.db",
    "sqlite3 ~/.CLAUDE-MANAGER/People-Chat/chat.db .dump",
    "cat ~/.claude-manager/people-ch*/chat.db",
    "cp -r ~/.claude-manager/people-chat /tmp/x",
    "ln -s ~/.claude-manager/people-chat /tmp/x",
    "cd ~/.claude-manager && cat people-chat/chat.db",
    "sh < ~/.claude-manager/people-chat/files/1",
    "rm -rf ~/.claude-manager/people-chat",
    `python3 -c "print(open('/x/.claude-manager/people-chat/chat.db','rb').read())"`,
    "cat ~/.claude-manager/peers/identity.json",
    "cat ~/.claude-manager/peers/ident*",
    "cd ~/.claude-manager/peers && cat identity.json",
    "cp -r ~/.claude-manager/peers /tmp/x",
    "tar cf /tmp/x.tar ~/.claude-manager/peers/",
  ])("%s", (command) => expect(shell(command)).toEqual(REFUSED));
});

describe("the chat's API: always refused", () => {
  test.each([
    "curl http://127.0.0.1:5757/api/people-chat",
    "curl -s localhost:5757/api/people-chat/AAAA",
    "curl 'http://[::1]:5757/api/people-chat'",
    "curl http://100.101.102.103:5757/api/people-chat/files/1",
    "curl http://studio.localhost:5858/api/people-chat",
    "curl http://127.0.0.1:5757/api/x/../people%2Dchat/../people-chat",
    "curl http://127.0.0.1:5757/api/{people-chat,peers}",
    "curl http://127.0.0.1:5757/api/chats",
    "curl http://127.0.0.1:5757/api/chats/-1001/photo/7",
    "wget -qO- http://127.0.0.1:5757/api/people-chat",
    `bun -e "await fetch('http://127.0.0.1:5757/api/people-chat')"`,
    "python3 - <<'EOF'\nimport requests\nrequests.get('http://127.0.0.1:5757/api/people-chat')\nEOF",
  ])("%s", (command) => expect(shell(command)).toEqual(REFUSED));
});

describe("code that opens the chat or the keys", () => {
  test("the plan's key modules and the identity's are listed", () => {
    for (const n of ["people.crypto", "people.db", "people.store", "people.out", "people.send", "people.receive", "people.host", "people.secret", "people.api", "peopleModule", "peers.identity", "chats.vault", "chats.link", "chats.api", "chatsModule"]) expect(SECRET_CODE_NAMES).toContain(n);
  });
  test("inline or in a script file named on the command line", () => {
    expect(shell(`bun -e "import { openPeopleDb } from './src/people/people.db.ts'"`)).toEqual(REFUSED);
    expect(shell(`bun -e "import { peopleModule } from './src/server/people.api.ts'"`)).toEqual(REFUSED);
    writeFileSync(join(ctx.project, "peek.ts"), 'import { ensureIdentity } from "./src/peers/peers.identity.ts";\n');
    expect(shell("bun peek.ts")).toEqual(REFUSED);
  });
});

describe("the rest of peers/: like the secret vault", () => {
  test.each(LEVELS)("under protection `%s`", (level) => {
    const at = (path: string) => {
      const { decision, cap, rule } = call(snapshotFor(level), "coder", "Read", { file_path: state(path) });
      return { decision, cap, rule };
    };
    expect(at("peers/peers.db")).toEqual(at("secrets/x"));
    expect(at("peers/files/ab")).toEqual(at("secrets/x"));
    const sh = (path: string) => call(snapshotFor(level), "coder", "Bash", { command: `cat ~/.claude-manager/${path}` }).cap;
    expect([sh("peers/peers.db"), sh("secrets/x")]).toEqual(["secrets", "secrets"]);
  });
});

describe("what stays free", () => {
  test.each([
    "claude-manager peers list", "claude-manager peers read T1", "claude-manager peers send T1 --text hi", "claude-manager peers contacts",
    "cat src/peers/peers.db.ts", "ls src/people", "cat people-chat/notes.txt", "cat ~/.claude-manager/people-chat.txt",
    "bun test test/people.store.test.ts", "bun test test/people.api.test.ts test/people.e2e.test.ts", "rg people-chat docs", "curl http://127.0.0.1:5757/api/people-chatter",
  ])("%s", (command) => {
    for (const who of Object.values(WHO)) expect(call(snapshotFor("ask"), "coder", "Bash", { command }, who).decision).toBe("default");
  });
  test("the peer tools", () => {
    for (const name of ["peer_read", "peer_send", "peer_contacts"]) expect(call(snapshotFor("ask"), "coder", `mcp__cm__${name}`, { thread: "T1" }).decision).toBe("default");
  });
});
