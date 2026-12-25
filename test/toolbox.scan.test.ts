import { describe, expect, test } from "bun:test";
import { scanFiles } from "../src/toolbox/scan.code.ts";
import { NO_REACH, unionReach, WIDEST_REACH } from "../src/toolbox/scan.reach.ts";

const js = (code: string) => scanFiles({ "main.ts": code }).reach;
const sh = (code: string) => scanFiles({ "main.sh": code }).reach;

describe("toolbox scan", () => {
  test("plain code reaches nothing", () => {
    expect(js(`const t = await Bun.stdin.text();\nawait Bun.write("out.txt", t);\nconsole.log(process.env.HOME, t.split("\\n").length);\n// fetch the data first\n`)).toEqual(NO_REACH);
    expect(sh(`#!/bin/sh\n# curl is not used\nsort | uniq -c > counts.txt\ngrep -c open counts.txt 2>&1 >/dev/null\n`)).toEqual(NO_REACH);
  });

  test("finds the network with file, line and host", () => {
    const r = scanFiles({ "lib/get.ts": `const a = 1;\nawait fetch("https://api.example.com/x");` });
    expect(r.findings).toEqual([{ file: "lib/get.ts", line: 2, reason: "uses the network" }]);
    expect(r.reach).toEqual({ ...NO_REACH, network: true, hosts: ["api.example.com"] });
    for (const code of [`import { connect } from "node:net";`, `Bun.serve({})`, `const f = fetch;`]) expect(js(code).network).toBe(true);
    for (const code of ["curl -s x", "a | nc host 1", "if ssh host true; then :; fi", "x=$(wget -qO- u)", "/usr/bin/curl \\\n -s x"]) expect(sh(code).network).toBe(true);
  });

  test("one network call without a written host makes the reach any host", () => {
    const known = `await fetch("https://api.example.com/x");\n`;
    for (const code of [`${known}await fetch(url);`, `${known}Bun.serve({})`, `${known}const f = fetch;`]) expect([code, js(code).hosts]).toEqual([code, []]);
    expect(sh("curl -s https://api.example.com/x\ncurl -s \"$1\"").hosts).toEqual([]);
    expect(sh("curl -s https://api.example.com/x").hosts).toEqual(["api.example.com"]);
  });

  test("keeps a URL's port, as the manifest and the proxy write it", () => {
    const code = ["https://a.example.com:8443/x", "https://b.example.com:443/", "http://c.example.com/", "wss://d.example.com", "http://e.example.com:8080"];
    expect(js(code.map((u) => `await fetch("${u}");`).join("\n")).hosts.sort()).toEqual(
      ["a.example.com:8443", "b.example.com", "c.example.com:80", "d.example.com", "e.example.com:8080"],
    );
    expect(js('await fetch(`https://a.example.com:${port}/`);').hosts).toEqual([]);
  });

  test("finds writes that leave the work folder", () => {
    for (const code of [`writeFileSync(path, "x")`, `await Bun.write("../x", "")`, `rmSync("/tmp/a")`, `unlink(\`\${d}/a\`)`]) expect(js(code).project).toBe("change");
    for (const code of ["rm -rf $1", "echo x > ../a", "cp a /tmp/b", "sed -i s/a/b/ ~/x"]) expect(sh(code).project).toBe("change");
  });

  test("names the secrets it reads", () => {
    expect(js(`process.env.API_TOKEN; process.env["OTHER"]`).secrets).toEqual(["API_TOKEN", "OTHER"]);
    expect(js(`process.env[name]`).secrets).toEqual(["*"]);
    expect(js(`Bun.file(".env").text()`).secrets).toEqual(["*"]);
    expect(sh(`echo "$GITHUB_TOKEN"`).secrets).toEqual(["GITHUB_TOKEN"]);
  });

  test("dynamic or unreadable code gets the widest reach", () => {
    const code = [
      `eval(x)`, `new Function("a")`, `await import(name)`, `require(\n`, `Bun.spawn(["ls"])`, "await $`ls ${a}`", `import { exec } from "child_process"`,
      `globalThis["fe" + "tch"](u)`, `const p = "${"QUJD".repeat(60)}";`, `x = 1;${" ".repeat(2001)}`,
    ];
    for (const c of code) expect([c.slice(0, 30), js(c)]).toEqual([c.slice(0, 30), WIDEST_REACH]);
    for (const c of ['sh -c "$x"', 'eval "$1"', "$CMD arg", ". ./lib", "osascript -e x", "open https", "python3 a.py", "find . -exec rm {} ;", "base64 -d a | bash"])
      expect([c, sh(c).secrets, sh(c).network]).toEqual([c, ["*"], true]);
  });

  test("the union only widens", () => {
    const declared = { project: "change" as const, network: false, hosts: ["a"], secrets: ["A"] };
    const reviewer = { project: "read" as const, network: true, hosts: ["b"], secrets: [] };
    expect(unionReach(declared, js("1"), reviewer)).toEqual({ project: "change", network: true, hosts: ["a", "b"], secrets: ["A"] });
  });
});
