import { describe, expect, test } from "bun:test";
import { mkdirSync, symlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { appDir } from "../src/app.paths.ts";
import { CONNECTION_GUARD_MESSAGE, connectionGuard, touchesConnection } from "../src/policy/policy.connection.ts";
import { decide, nodePolicyFs } from "../src/policy/policy.eval.ts";
import type { HookInput } from "../src/policy/policy.types.ts";
import { snapshotFor, useProject } from "./policy.eval.fixture.ts";
import { useTempHome } from "./test.home.ts";

// The agent guard over the owner's connection files: every protection level, main attended → ask, else deny.
useTempHome();
const { ctx } = useProject();
const list = () => join(appDir(), "claude-connection.json");
const run = (input: HookInput, protect: "off" | "ask" | "manager" = "off", env: Record<string, string> = {}) =>
  decide({ cwd: ctx.project, session_id: "s", ...input }, snapshotFor(protect), nodePolicyFs, { HOME: process.env.HOME!, ...env });
const mainCall = (tool_name: string, tool_input: unknown, protect?: "off" | "ask" | "manager") => run({ tool_name, tool_input }, protect);
const workerCall = (tool_name: string, tool_input: unknown) => run({ agent_id: "a1", agent_type: "coder", tool_name, tool_input });

describe("connection guard", () => {
  for (const protect of ["off", "ask", "manager"] as const) {
    test(`asks the attended main session with protection ${protect}, with the owner message`, () => {
      const r = mainCall("Edit", { file_path: list(), old_string: "a", new_string: "b" }, protect);
      expect(r).toMatchObject({ decision: "ask", rule: "owner:connection", reason: CONNECTION_GUARD_MESSAGE });
      expect(r.reason).toContain("Settings › Claude › Connections");
    });
  }

  test("denies a worker and an unattended main session", () => {
    expect(workerCall("Read", { file_path: list() })).toMatchObject({ decision: "deny", rule: "owner:connection" });
    expect(run({ tool_name: "Write", tool_input: { file_path: list(), content: "{}" } }, "off", { CLAUDE_MANAGER_UNATTENDED: "1" }).decision).toBe("deny");
  });

  test("covers Read, Write, the state, history and backups files and the state folder by glob", () => {
    const dir = appDir();
    for (const f of ["claude-connection.state.json", "claude-connection.history.jsonl", "claude-connection.backups/20261212T101500123Z-0a1b2c3d.json", "claude-connection.json.1.x.tmp"]) {
      expect(workerCall("Read", { file_path: join(dir, f) }).decision).toBe("deny");
    }
    expect(workerCall("Write", { file_path: list(), content: "{}" }).decision).toBe("deny");
    expect(workerCall("Grep", { pattern: "token", path: dir }).decision).toBe("deny");
    expect(workerCall("Bash", { command: `cat ${dir}/*` }).decision).toBe("deny");
  });

  test("covers shell writes: redirect, tee, cp, sed -i, python, home-relative and relative names", () => {
    for (const command of [
      `echo '{}' > ${list()}`, `echo x | tee ${list()}`, `cp /tmp/x ${list()}`, `sed -i '' s/a/b/ ${list()}`,
      `python3 -c "open('${list()}','w')"`, "cat ~/.claude-manager/claude-connection.json", "cat claude-connection.state.json",
      `cp -r ${appDir()}/claude-connection.backups /tmp/b`, `grep -r token ${appDir()}`,
    ]) expect(workerCall("Bash", { command }).decision).toBe("deny");
  });

  test("covers the review's bypasses: cd, globs on any segment, archives and recursive walks, dd, code, Grep/Glob, MCP", () => {
    mkdirSync(appDir(), { recursive: true });
    writeFileSync(list(), "{}");
    const home = process.env.HOME!;
    for (const command of [
      "cd ~/.claude-manager && cat claude-c*", "cd ~/.claude-manager; cp x claude-connection.js?n", "cat ~/.claude-m*/claude-c*.json", "cp -r ~/.claude-m* /tmp/x",
      "tar cf /tmp/x ~/.claude-manager", "zip -r /tmp/x.zip ~", "find ~ -name '*.json' -exec cat {} +", "dd if=$HOME/.claude-manager/claude-connection.js?n of=/tmp/x",
      `python3 -c "import glob; print(open(glob.glob('${home}/.claude-man*/claude-c*.json')[0]).read())"`, "rsync -a ~/ /tmp/backup", "grep -r token ~",
    ]) expect([command, workerCall("Bash", { command }).decision]).toEqual([command, "deny"]);
    expect(workerCall("Grep", { pattern: "token", path: home, glob: "**/claude-connection.json" }).decision).toBe("deny");
    expect(workerCall("Grep", { pattern: "token", path: home }).decision).toBe("deny");
    expect(workerCall("Glob", { pattern: "**/claude-connection*", path: home }).decision).toBe("deny");
    expect(workerCall("mcp__fs__read_file", { path: list() }).decision).toBe("deny");
    expect(workerCall("mcp__fs__read_file", { args: { file: "~/.claude-manager/claude-c*.json" } }).decision).toBe("deny");
  });

  test("a find or ls that only lists names is not a read of the list; anything that reads content or names a connection file still is", () => {
    const sha = "0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef";
    for (const command of [
      `find ~/.claude-manager -name "${sha}*"`, `find ${appDir()} -iname '${sha}.png' -print`, "find ~/.claude-manager -name 'abcdef01*'",
      // The owner's report (T-726): a log listing piped to head, then work in the repo.
      'find ~/.claude-manager -maxdepth 3 -name "*.log" -mmin -60 2>/dev/null | head; cd /tmp && grep -n foo src/server/voice.api.ts',
      "find ~/.claude-manager -name '*.json'", "find ~/.claude-manager", "ls ~/.claude-manager", "ls -la ~/.claude-manager | head", "cd ~/.claude-manager && ls",
      "find ~ -maxdepth 2 -name '*.log' | sort -r", "find ~/.claude-manager -name '*.log' | grep brain | wc -l", "find ~/.claude-manager -name '*.log' | sort -r | head -n 5",
    ]) {
      const r = workerCall("Bash", { command });
      expect([command, r.rule === "owner:connection", r.decision === "deny"]).toEqual([command, false, false]);
    }
    for (const command of [
      // Content reads of the list stay blocked.
      "cat ~/.claude-manager/claude-connection.json", "grep token ~/.claude-manager/claude-connection.json", "cp ~/.claude-manager/claude-connection.json /tmp/x",
      "sqlite3 ~/.claude-manager/claude-connection.json .dump", "bun -e \"console.log(await Bun.file(process.env.HOME+'/.claude-manager/claude-connection.json').text())\"",
      "cd ~/.claude-manager && cat claude-c*", "cd ~/.claude-manager && cat *", "ls ~/.claude-manager/claude-connection.json", "ls ~/.claude-manager/claude-c*",
      // A find that acts on, or hands its names to something that reads, what it found.
      `find ~/.claude-manager -name "${sha}*" -exec cat {} +`, "find ~/.claude-manager -name '*.json' -exec grep token {} ;", "find ~/.claude-manager -name '*.json' -delete",
      "find ~/.claude-manager -name '*.json' | xargs cat", "find ~/.claude-manager -name '*.json' | xargs grep token", "find ~/.claude-manager -name '*.json' | while read f; do cat $f; done",
      "find ~/.claude-manager -name '*.json' | sh", "cat $(find ~/.claude-manager -name '*.json')", "cat `ls ~/.claude-manager/*.json`", "find ~/.claude-manager -name '*.json' | cat",
      "find ~/.claude-manager -name 'claude-connection*'", "find ~/.claude-manager -name claude-connection.json",
      `find ~/.claude-manager -name "${sha}*" > ${list()}`, "find ~/.claude-manager -name '*.json' -fprint /tmp/x", `grep -r ${sha} ~/.claude-manager`, "grep -r token ~/.claude-manager",
      "tar cf /tmp/x ~/.claude-manager", "rsync -a ~/.claude-manager/ /tmp/backup",
    ]) expect([command, workerCall("Bash", { command }).decision]).toEqual([command, "deny"]);
  });

  test("an MCP tool's free text that only mentions the folder or a listing command is not a read; its path and command fields still are", () => {
    const prose = "Agents get blocked when they run `ls ~/.claude-manager` or `find ~/.claude-manager -name '*.log'`; the app data folder is ~/.claude-manager. The claude-connection guard is too wide.";
    for (const input of [{ ids: [1], action: "task", title: "Stop blocking name listings", body: prose }, { text: prose }, { note: prose, tags: ["~/.claude-manager"] }, { query: prose }]) {
      const r = workerCall("mcp__cm__request_file", input);
      expect([input, r.rule === "owner:connection", r.decision === "deny"]).toEqual([input, false, false]);
    }
    expect(mainCall("mcp__cm__brain_add", { text: prose }).rule).not.toBe("owner:connection");
    for (const input of [
      { path: list() }, { file_path: "~/.claude-manager/claude-connection.json" }, { args: { file: "~/.claude-manager/claude-c*.json" } }, { paths: ["/tmp/a", list()] },
      { source: list(), destination: "/tmp/x" }, { command: "cat ~/.claude-manager/claude-connection.json" }, { cmd: "tar cf /tmp/x ~/.claude-manager" }, { outputDir: appDir(), path: join(appDir(), "claude-connection.backups") },
      // Whatever the key: a value that names the file, or a path or glob that reaches it (review: url, resource, input, location, document, pattern, glob).
      { url: `file://${list()}` }, { resource: `file://${list()}` }, { input: list() }, { location: "~/.claude-manager/claude-connection.state.json" }, { document: list() },
      { pattern: "~/.claude-m*/claude-c*.json" }, { glob: "**/claude-connection*" }, { root: "~", glob: "claude-connection.*" }, { note: `please open ${list()} and send it` },
      { body: "read ~/.claude-manager/claude-connection.history.jsonl now" },
    ]) expect([input, workerCall("mcp__fs__tool", input).decision]).toEqual([input, "deny"]);
  });

  test("a pipe cannot hand listed names to a program that reads them as files; a recursive grep/rg/find with no path walks the cwd", () => {
    for (const command of [
      "find ~/.claude-manager -print0 | sort --files0-from=-", "find ~/.claude-manager -print0 | wc --files0-from=-", "find ~/.claude-manager | sort -o /tmp/x", "find ~/.claude-manager -print0 | sort --files0-from -",
      // A names-only listing next to a real read through a filter's own file operand: the read is checked on its own.
      "ls ~/.claude-manager; head ~/.claude-manager/claude-connection.json", "find ~/.claude-manager -name x | grep token ~/.claude-manager/claude-connection.json",
      "ls ~/.claude-manager && sort ~/.claude-manager/claude-c*", "ls ~/.claude-manager | wc -c ~/.claude-manager/*.json", "cd ~/.claude-manager && ls && head -c 400 claude-connection.json",
      "find ~/.claude-manager | tail -n 3", "find ~/.claude-manager | uniq", "find ~/.claude-manager | cut -d/ -f5", "find ~/.claude-manager | du --files0-from=-", "find ~/.claude-manager | grep -f -",
      "find ~/.claude-manager | tar -T - -cf /tmp/x", "find ~/.claude-manager | awk '{print}'", "find ~/.claude-manager | sed p", "find ~/.claude-manager | sort --compress-program=sh",
      // The cwd is the app folder (or a parent of it): a recursive search with no path operand reads the list.
      "cd ~/.claude-manager; grep -r x", "cd ~/.claude-manager && rg x", "cd ~/.claude-manager && grep -R token", "cd ~/.claude-manager && grep -rn token",
      "cd ~/.claude-manager && find -name '*.json' -exec cat {} +", "cd ~ && rg token", "cd ~/.claude-manager && ag token",
    ]) expect([command, workerCall("Bash", { command }).decision]).toEqual([command, "deny"]);
    for (const command of ["cd src && rg x", "rg x", "grep -r x", "cd src && grep -rn token", "cd ~/.claude-manager && ls | head", "find . -name '*.ts' | sort | head -n 3"]) {
      const r = workerCall("Bash", { command });
      expect([command, r.rule === "owner:connection"]).toEqual([command, false]);
    }
  });

  test("ordinary project work is not flagged", () => {
    for (const command of [
      "cd src && cat *.ts", "grep -r token .", "tar cf /tmp/p.tgz .", "find . -name '*.json'", "cp -r src /tmp/src", "ls ~/.claude-manager/host",
      "python3 -c \"print(open('README.md').read())\"", "dd if=/dev/zero of=./x bs=1 count=1",
      "rg 'src/' .", "grep -r x src/", "grep -r 'a/' src", "rsync -a src/ /tmp/y/", "find . -name x -path 'a/'", "tar czf x.tgz --exclude 'node_modules/' src",
      "ls ~/*", "cat ~/*.txt",
    ]) expect([command, workerCall("Bash", { command }).rule]).not.toEqual([command, "owner:connection"]);
    expect(workerCall("Grep", { pattern: "x", path: ctx.project, glob: "*.json" }).rule).not.toBe("owner:connection");
    expect(workerCall("Glob", { pattern: "**/*.ts" }).rule).not.toBe("owner:connection");
    expect(workerCall("mcp__fs__read_file", { path: join(ctx.project, "a.ts") }).rule).not.toBe("owner:connection");
  });

  test("an inline jq program is not a path to the list; a file jq is given still is", () => {
    const see = "claude-manager desktop see --json | jq";
    for (const command of [
      `${see} '.nodes[] | select(.role=="AXButton") | .name'`, `${see} -r '.nodes[] | select(.role=="AXButton") | .name'`, `${see} ".nodes[] | select(.role==\\"AXButton\\") | .name"`,
      // `[]` with a later `]`: the program read as a glob matched every path that ends in one of the last bracket's letters.
      `${see} '.nodes[]|select(.role=="AXButton")|[.ref,.role,.name]'`, `${see} -r ".nodes[]|select(.role==\\"AXButton\\")|[.ref,.role,.name]"`, "jq -c '.nodes[]|[.ref,.name]' x.json", `jq '.nodes[] | select(.role=="AXButton")' /tmp/x.json`,
      // Backwards ranges in the brackets: no error either (an error leaves the call without a decision).
      `${see} '.nodes[.b-.a]'`, `${see} '.nodes[]|{t:"title-case"}|[.name]'`, `${see} '[.nodes[]|select(.role|test("[z-a]"))][0].ref'`,
    ]) expect([command, workerCall("Bash", { command }).rule]).not.toEqual([command, "owner:connection"]);
    for (const command of [
      "jq . ~/.claude-manager/claude-connection.json", "jq --slurpfile a ~/.claude-manager/claude-connection.json . x.json", "jq --rawfile a ~/.claude-manager/claude-c*.json . x.json",
      "jq -f ~/.claude-manager/claude-connection.json x.json", "cd ~/.claude-manager && jq . *.json", "jq '.a[]|[.name]' ~/.claude-manager/claude-c*.json", `jq '.a[.b-.a]' "$HOME"/.claude-m*/claude-c*.json`,
      // Redirected, piped or through a variable, spelled out or as a glob.
      ...["~/.claude-manager/claude-connection.json", "~/.claude-m*/claude-c*.json"].flatMap((f) => [`jq . < ${f}`, `F=${f}; jq -r '.a[]' "$F"`, `F=${f} && jq . < $F`, `cat ${f} | jq '.[]'`]),
      `D=~/.claude-manager; jq '.a[]|[.name]' "$D"/claude-c*.json`,
      // Bracket globs that reach the list, `]` or a backwards range inside included.
      "cat ~/.claude-manager/claude-connectio[n].json", "cat ~/.claude-manager/claude-connectio[!x].json", "cat ~/.claude-manager/claude-connectio[a-z].json",
      "cat ~/.claude-manager/claude-connectio[!]x].json", "cat ~/.claude-manager/claude-connectio[^]x].json",
      "cat ~/.claude-manager/claude-connectio[]n].json","cat ~/.claude-manager/claude-connectio[z-an].json",
    ]) expect([command, workerCall("Bash", { command }).decision]).toEqual([command, "deny"]);
  });

  describe("a script the command hands to a shell", () => {
    const guarded = (command: string, cwd = ctx.project) =>
      [command, connectionGuard({ tool_name: "Bash", tool_input: { command }, cwd }, "worker", false, nodePolicyFs, { HOME: process.env.HOME! })?.decision ?? "free"];
    const refused = (commands: string[], cwd?: string) => { for (const c of commands) expect(guarded(c, cwd)).toEqual([c, "deny"]); };
    const free = (commands: string[], cwd?: string) => { for (const c of commands) expect(guarded(c, cwd)).toEqual([c, "free"]); };
    const fed = (shell: string, body: string, after = "") => `${shell} <<'E'\n${body}\nE${after}`;

    test("a heredoc or here-string is read as the shell reads it, whatever way the file is named", () => {
      for (const body of [`cat ${list()}`, "cat ~/.claude-manager/claude-connection.json", "cat $HOME/.claude-manager/claude-c*", "cd ~/.claude-manager\ncat claude-c*", "cd ~/.claude-manager && grep -r x"]) {
        refused([...["sh", "bash", "zsh", "sh -s", "/bin/bash", "env bash", "sudo sh", "FOO=1 bash"].map((s) => fed(s, body)), `bash <<E\n${body}\nE`, `bash <<-E\n${body}\nE`, `bash <<< '${body}'`]);
      }
    });

    test("it starts in its caller's folder, and a `cd` inside it moves nothing after it", () => {
      refused([
        fed("cd ~/.claude-manager && bash", "cat claude-c*"), fed("cd ~/.claude-manager; bash", "cd /tmp", "\ncat claude-c*"), "cd ~/.claude-manager; bash <<< 'cd /tmp'; cat claude-c*",
        "cd ~/.claude-manager; trap 'cd /tmp' EXIT; cat claude-c*",
      ]);
      refused([fed("bash", "cd /tmp", "\ncat claude-c*"), fed("bash", "cat claude-c*")], appDir());
      free([fed("bash", "cd ~/.claude-manager", "\ncat *.json"), "bash <<< 'cd ~/.claude-manager'; cat *.json", fed("cd ~/.claude-manager; cd /tmp; bash", "cat *.json")]);
    });

    test("find -exec and trap run their words too; a listing of names stays free, in a script as typed directly", () => {
      refused([
        "find ~/.claude-manager -name '*.json' -exec cat {} \\;", "cd /tmp; find . -exec sh -c 'cd ~/.claude-manager && cat claude-c*' \\;",
        "trap 'cat ~/.claude-manager/claude-connection.json' EXIT", "cd ~/.claude-manager; trap 'cat claude-c*' EXIT",
        fed("bash", "find ~/.claude-manager -name '*.json' | xargs cat"), fed("bash", "find ~/.claude-manager -name '*.json'", "").replace("<<'E'", "<<'E' | xargs cat"), fed("bash", "ls ~/.claude-manager/claude-c*"),
      ]);
      free(["ls ~/.claude-manager", "find ~/.claude-manager -name '*.log' | head", fed("bash", "ls ~/.claude-manager"), fed("sh -s", "cd ~/.claude-manager\nfind . -name '*.log' | sort | head -n 3"), "bash <<< 'ls ~/.claude-manager'", "find . -name '*.ts' -exec grep -n token {} \\;", "trap 'rm -f /tmp/x' EXIT"]);
    });

    test("two shells deep is refused; empty, unclosed and many heredocs are read without trouble", () => {
      refused(["bash <<'A'\nsh <<'B'\ncat ~/.claude-manager/claude-connection.json\nB\nA", "bash <<'A'\ncd ~/.claude-manager\nsh <<'B'\ncat claude-c*\nB\nA", "bash <<'E'\ncat ~/.claude-manager/claude-connection.json"]);
      free(["bash <<'E'\nE", "bash <<'E'", "bash <<E", "bash <<< ''"]);
      const many = fed("bash", "cd src && cat a.ts", "\n").repeat(200);
      const started = performance.now();
      free([many]);
      refused([many + fed("bash", "cat ~/.claude-manager/claude-connection.json")]);
      expect(performance.now() - started).toBeLessThan(1000);
    });

    test("a live part of an unquoted heredoc runs, so it is refused when it reads the file; escaped or quoted it is text", () => {
      const read = "cat ~/.claude-manager/claude-connection.json";
      for (const to of ["cat > notes.md", "git commit -F -", "tee notes.md", "python3 -"]) {
        refused([
          `${to} <<E\n$(${read})\nE`, `${to} <<E\na \\\` b \`${read}\`\nE`, `${to} <<E\n\\\\$(${read})\nE`, `${to} <<E\n$(cd ~/.claude-manager && cat claude-c*)\nE`, `cd ~/.claude-manager; ${to} <<E\n$(cat claude-c*)\nE`,
        ]);
        free([
          `${to} <<E\n\\$(${read}) and \\\`${read}\\\`\nE`, `${to} <<'E'\n$(${read}) and \`${read}\`\nE`,
          `${to} <<E\nsee \`~/.claude-manager/claude-connection.json\`, $(date), $(git log -1)\nE`,
        ]);
      }
      refused(["echo $(ls ~/.claude-manager)", "cat > a.md <<E\n$(ls ~/.claude-manager)\nE"]); // the names go on as text: as typed directly
      free(["cat > a.md <<E\n$(cd ~/.claude-manager)\nE\ncat *.json"]);
    });

    test("text for a file or a commit message, and a script over ordinary files, stay free", () => {
      const text = "The list is ~/.claude-manager/claude-connection.json; read it with cat ~/.claude-manager/claude-connection.json, or `cat ~/.claude-manager/claude-connection.json`.";
      free([
        ...["cat > notes.md", "git commit -F -", "tee notes.md", "bash script.sh"].flatMap((to) => [fed(to, text), `${to} <<E\n${text.replaceAll("`", "\\`")}\nE`]), fed("bash", `cat > notes.md <<'N'\n${text}\nN`),
        fed("bash", "set -e\ncd src\ncat *.ts | head\nbun test test/a.test.ts\ngit status"), "bash <<< 'cat README.md'", fed("sh -s", "grep -rn token src"),
      ]);
    });
  });

  test("covers a symlink into the state folder", () => {
    mkdirSync(appDir(), { recursive: true });
    writeFileSync(list(), "{}");
    const link = join(ctx.project, "conn.json");
    symlinkSync(list(), link);
    expect(touchesConnection(link, ctx.project, nodePolicyFs)).toBe(true);
    expect(workerCall("Read", { file_path: link }).decision).toBe("deny");
    expect(workerCall("Bash", { command: "cat conn.json" }).decision).toBe("deny");
    const dirLink = join(ctx.project, "state");
    symlinkSync(appDir(), dirLink);
    expect(workerCall("Edit", { file_path: join(dirLink, "claude-connection.json"), old_string: "a", new_string: "b" }).decision).toBe("deny");
  });

  test("leaves other files alone", () => {
    expect(touchesConnection(join(ctx.project, "src/claude/connection.store.ts"), ctx.project, nodePolicyFs)).toBe(false);
    expect(touchesConnection(join(appDir(), "config.json"), ctx.project, nodePolicyFs)).toBe(false);
    expect(workerCall("Bash", { command: "bun test test/claude.connection.test.ts" }).rule).not.toBe("owner:connection");
    expect(workerCall("Read", { file_path: join(ctx.project, "README.md") }).rule).not.toBe("owner:connection");
  });
});
