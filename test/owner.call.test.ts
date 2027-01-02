import { expect, test } from "bun:test";
import { ELSEWHERE, EXEMPT, OPS } from "../src/control/ops.catalog.ts";
import { isRead } from "../src/control/control.types.ts";
import { decide, nodePolicyFs, parseSnapshot } from "../src/policy/policy.eval.ts";
import { useTempHome } from "./test.home.ts";

// With protection on, a call that would pass as the owner (the dashboard's API, the host's socket) asks; off stays silent.

const ctx = useTempHome();
const API = "http://127.0.0.1:5757";
const decision = (command: string, protect: "off" | "ask") => {
  const snap = parseSnapshot(JSON.stringify({ version: 3, compiledBy: "t", configSha: "t", protect, matrix: { main: {} }, testCommands: ["bun test"], delegate: { caps: [], maxTtlMin: 60 } }));
  return decide({ tool_name: "Bash", tool_input: { command }, session_id: "s", cwd: ctx.home } as never, snap, nodePolicyFs);
};
const asks = (command: string) => decision(command, "ask").decision === "ask";

test("a write to every API route asks; off says nothing; reads stay free", () => {
  const writes = [...OPS.filter((o) => !isRead(o)), ...ELSEWHERE, ...EXEMPT];
  expect(writes.length).toBeGreaterThan(40);
  for (const { method, path } of writes) {
    for (const cmd of [`curl -s -X ${method} "$BASE${path}" -d '{}'`, `curl -sX${method} ${API}${path}`]) {
      // The Telegram owner channel, the chat between people, the feedback tokens and Claude Code's update on the remotes are denied to agents
      // outright, at every level (policy.telegram.ts, H3), and so are the toolbox's archive and restore (T-1434) and the notes
      // for every project (policy.brain.ts, T-1152), and the owner's answers to a browser's questions: a held action's yes or no, a site's
      // permission question and a profile's remembered answers (policy.telegram.ts, T-2043), and the owner's permission for Hands-free (T-2812)
      const want = /^\/api\/(?:telegram|people-chat|feedback|claude\/remotes|brain\/_global|tools\/toolbox\/act|desktop\/(?:choose|allow|answer)$|browser\/(?:sessions\/:id\/(?:gate|permission)|profiles\/:name\/permissions)$)/.test(path) ? ["deny", "deny"] : ["ask", "default"];
      expect([cmd, decision(cmd, "ask").decision, decision(cmd, "off").decision]).toEqual([cmd, ...want]);
    }
    expect([path, asks(`curl -s ${API}${path}`)]).toEqual([path, false]);
  }
});

test("other ways to send one", () => {
  const url = `${API}/api/managers/m1/messages`;
  const cmds = [
    `curl ${url} --data-raw '{}'`, `curl ${url} --json '{}'`, `curl ${url} -sd @x.json`, `wget --post-data='{}' ${url}`, `env -u CLAUDECODE curl -d x ${url}`,
    `http POST ${url} text=hi`, `http ${url} text=hi`, `bun -e "await fetch('${url}', { method: 'POST' })"`, `python3 -c "import requests; requests.post('${url}')"`,
    "curl --unix-socket ~/.claude-manager/host/host.sock http://x/api/policy", "nc -U ~/.claude-manager/host/host.sock", "echo x | socat - UNIX-CONNECT:/h/.claude-manager/host/host.sock",
    "claude-manager devices pair", "cd ~/.claude-manager/host && nc -U host.sock", `bun -e "Bun.connect({ unix: '/h/.claude-manager/host/host.sock' })"`,
  ];
  for (const c of cmds) expect([c, asks(c)]).toEqual([c, true]);
});

test("an odd spelling of an API address asks too", () => {
  const cmds = ["/x/../api/policy", "/%61pi/policy", "/api/./policy", "/api//managers/m1/messages", "/api/%6danagers/m1/messages"].map((p) => `curl -d x ${API}${p}`);
  for (const c of cmds) expect([c, asks(c)]).toEqual([c, true]);
});

test("ordinary work near those words stays free", () => {
  for (const c of [
    "curl -X POST https://example.com/api/v4/projects -d x", "curl -d x http://localhost:3000/api/login", "curl -d x http://localhost:3000/api/agents-list", "bun test src/api/agents/patch.test.ts", "rg 'POST /api/managers' src",
    "git commit -m 'feat: POST /api/managers over host/host.sock'", "ls ~/.claude-manager/host/host.sock", `curl -fsSL ${API}/api/managers`,
  ]) expect([c, asks(c)]).toEqual([c, false]);
});
