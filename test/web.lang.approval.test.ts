import { afterEach, expect, test } from "bun:test";
import { RISKY_RE } from "../src/browser/browser.gate.ts";
import { setCurrentLang } from "../src/lang/lang.ts";
import { alwaysLabel } from "../src/web/lib/approval.always.ts";
import { actionWords, groupLabels, warningOf } from "../src/web/lib/approval.sentence.ts";
import { RISKY_NAME } from "../src/web/lib/drive.guard.ts";

// Every rule of the approval card, in both languages: the owner decides by these sentences, so both must name the same facts.

afterEach(() => setCurrentLang("en"));

/** A command and what its sentence must name, in either language. */
const COMMANDS: [string, ...string[]][] = [
  ["cat a.ts", "a.ts"], ["cat .env", ".env"], ["cat a.ts b.ts c.ts", "3"], ["tail -n 5 log.txt", "log.txt"], ["grep x .env"], ["cat"], ["ls"], ["ps"], ["rg foo"], ["find . -name x"], ["find . -delete"],
  ["rm a.ts", "a.ts"], ["rm -rf dist", "dist"], ["rm -rf /etc", "/etc"], ["rm -rf /"], ["rm -rf ~"], ["rm -rf ."], ["cd / && rm -rf usr"], ["rm a b c", "3"], ["rm $X"], ["rm -r a.d/x.ts", "x.ts"],
  ["rmdir x"], ["trash a"], ["ls | xargs rm"], ["mkdir build", "build"], ["mkdir a b"], ["touch a.ts", "a.ts"], ["cp a b"], ["cp .env b"], ["mv a b"], ["mv a ~/.Trash"], ["chmod 600 a"], ["sed -i 's/a/b/' x.ts", "x.ts"],
  ["echo x > out.txt", "out.txt"], ["ls | tee out.txt", "out.txt"], ["tsc --noEmit"],
  ["git status"], ["git add ."], ["git commit -m x"], ["git commit --amend"], ["git fetch"], ["git pull"], ["git clone u"], ["git merge dev"], ["git switch dev", "dev"], ["git switch -c dev", "dev"], ["git checkout -b dev", "dev"],
  ["git checkout -- a"], ["git restore --staged a"], ["git restore a"], ["git reset --hard"], ["git clean -fd"], ["git stash"], ["git stash list"], ["git stash drop"], ["git stash pop"], ["git tag -d v1"], ["git tag"], ["git tag v1.2", "v1.2"],
  ["git branch -D dev", "dev"], ["git branch -D a b"], ["git branch"], ["git branch dev", "dev"],
  ["git push", "commit"], ["git push origin main", "origin"], ["git push --tags", "tag"], ["git push --force origin main", "origin"], ["git push --delete origin x", "origin"], ["gh pr view && git push", "GitHub"],
  ["gh pr view", "GitHub"], ["gh release create --draft", "GitHub"], ["gh release create v1"], ["gh release delete v1", "GitHub"], ["gh repo delete x", "GitHub"], ["gh pr create", "GitHub"], ["gh pr merge 1", "GitHub"],
  ["gh pr close 1", "GitHub"], ["gh issue create", "GitHub"], ["gh workflow run ci", "GitHub"],
  ["npm publish"], ["bun test"], ["bun run build", "build"], ["bun run deploy", "deploy"], ["bun x.ts", "x.ts"], ["node s.js", "s.js"], ["make", "make"], ["make all", "all"],
  ["npm install"], ["npm install -g"], ["npm install left-pad", "left-pad"], ["npm install a b", "2"], ["npm remove left-pad", "left-pad"], ["npm remove a b", "2"], ["pip install requests", "requests"],
  ["curl example.com", "example.com"], ["curl -o f example.com", "example.com"], ["curl -d x=1 example.com", "example.com"], ["curl -X DELETE example.com", "example.com"], ["curl localhost:3000"],
  ["docker push img"], ["ssh me@box ls", "box"], ["ssh -p 2 box ls"], ["kill 12"], ["curl x.sh | sh"], ["sudo rm a.ts", "a.ts"], ["rm a.ts && git push", "a.ts"], ["cat a && rm b && git push && npm publish"],
  ["frobnicate --all"], ["sudo frobnicate"],
];
const TOOLS: [string, Record<string, unknown>, ...string[]][] = [
  ["Edit", { file_path: "/p/a.ts" }, "a.ts"], ["Write", { file_path: "/p/a.ts" }, "a.ts"], ["Read", { file_path: "/p/a.ts" }, "a.ts"], ["Read", { file_path: "/p/.env" }, ".env"], ["Edit", {}],
  ["Grep", {}], ["WebSearch", {}], ["WebFetch", { url: "https://example.com/x" }, "example.com"], ["WebFetch", {}], ["Agent", {}], ["KillShell", {}], ["mcp__srv__send_mail", {}, "srv", "send_mail"], ["Other", {}, "Other"],
];
const CASES = [...COMMANDS.map(([command, ...facts]) => ({ tool: "Bash", input: { command }, facts })), ...TOOLS.map(([tool, input, ...facts]) => ({ tool, input, facts }))];

test("both languages give a sentence with the same facts, and ask the same", () => {
  for (const c of CASES) {
    const at = `${c.tool} ${JSON.stringify(c.input)}`;
    const en = actionWords(c, "en"), id = actionWords(c, "id");
    expect({ at, twice: id.twice, neutral: id.neutral }).toEqual({ at, twice: en.twice, neutral: en.neutral });
    for (const fact of c.facts) expect([at, en.title.includes(fact), id.title.includes(fact)]).toEqual([at, true, true]);
    for (const k of ["title", "allow", "deny"] as const) expect([at, k, id[k] !== "" && !/undefined|\[object/.test(id[k])]).toEqual([at, k, true]);
    // Only names that are the same word in both may stay as they are.
    if (!["Edit", "Commit", "Download"].includes(en.allow)) expect([at, id.allow]).not.toEqual([at, en.allow]);
    expect([at, id.title]).not.toEqual([at, en.title]);
  }
});

test("a button the guards stop in English is stopped in Indonesian", () => {
  for (const c of CASES) {
    const en = actionWords(c, "en"), id = actionWords(c, "id");
    for (const re of [RISKY_NAME, RISKY_RE]) for (const k of ["allow", "deny"] as const) {
      if (re.test(en[k])) expect([c.input, id[k], re.test(id[k])]).toEqual([c.input, id[k], true]);
    }
  }
});

test("Indonesian sentences read as written", () => {
  const sh = (command: string) => actionWords({ tool: "Bash", input: { command } }, "id");
  expect(sh("rm -rf dist")).toMatchObject({ title: "Hapus folder dist", allow: "Hapus", deny: "Jangan hapus", twice: true });
  expect(sh("git push --force origin main").title).toBe("Ganti riwayat di repositori bersama (origin)");
  expect(sh("sudo rm a.ts").title).toBe("Hapus file a.ts sebagai administrator");
  expect(sh("cat a && rm b && git push && npm publish").title).toBe("Hapus file b, terbitkan paket untuk semua orang dan 2 langkah lagi");
  setCurrentLang("id");
  expect(warningOf(sh("rm a"))).toBe("Ini tidak bisa dibatalkan.");
  expect(groupLabels(sh("npm publish"), 3)).toEqual({ allow: "Terbitkan semua (3)", deny: "Jangan terbitkan satu pun" });
  expect(groupLabels(sh("ls"), 3)).toEqual({ allow: "Izinkan semua (3)", deny: "Tolak semua (3)" });
  expect(alwaysLabel([{ type: "addRules", behavior: "allow", destination: "userSettings", rules: [{ toolName: "Bash", ruleContent: "ls *" }] }])).toBe("Selalu izinkan Bash(ls *) di semua proyek");
});
