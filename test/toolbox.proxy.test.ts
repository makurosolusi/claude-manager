import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { mkdir, mkdtemp, realpath, rm } from "node:fs/promises";
import { connect } from "node:net";
import { networkInterfaces, tmpdir } from "node:os";
import { join } from "node:path";
import { isPublic, startProxy, type ProxyNet } from "../src/toolbox/toolbox.proxy";
import { runTool } from "../src/toolbox/toolbox.run";
import { toolboxDeps } from "../src/toolbox/toolbox.spawn";

const PUBLIC = "93.184.216.34";
let server: ReturnType<typeof Bun.serve>;
const dialled: string[] = [];

beforeAll(() => {
  server = Bun.serve({ port: 0, hostname: "0.0.0.0", fetch: (req) => new Response(`${new URL(req.url).pathname} ${req.headers.get("host")}`) });
});
afterAll(() => {
  server.stop(true);
});

/** Made-up names and addresses; every accepted connection really goes to the local listener. */
const fake = (answers: Record<string, string[]> = {}, own: string[] = []): ProxyNet => ({
  resolve: async (host) => answers[host] ?? [PUBLIC],
  ownAddresses: () => own,
  connect: (address) => {
    dialled.push(address);
    return connect({ host: "127.0.0.1", port: server.port! });
  },
});

async function ask(url: string, head: string[], auth = true): Promise<string> {
  const at = new URL(url);
  const secret = `Proxy-Authorization: Basic ${Buffer.from(`${at.username}:${at.password}`).toString("base64")}`;
  return new Promise((done, fail) => {
    let got = "";
    const socket = connect({ host: "127.0.0.1", port: Number(at.port) }, () => socket.write([...head, ...(auth ? [secret] : []), "", ""].join("\r\n")));
    socket.on("data", (d) => {
      got += d.toString();
      if (got.startsWith("HTTP/1.1 200 Connection Established")) socket.end();
    });
    socket.on("close", () => done(got));
    socket.on("error", fail);
  });
}
const status = async (answer: Promise<string>) => (await answer).split(" ")[1];

test("only public addresses that are not this computer's", () => {
  for (const a of [PUBLIC, "8.8.8.8", "2606:4700::1111"]) expect([a, isPublic(a, [])]).toEqual([a, true]);
  for (const a of ["127.0.0.1", "10.1.2.3", "172.31.0.1", "192.168.1.1", "100.64.0.1", "169.254.1.1", "0.0.0.0", "224.0.0.1", "255.255.255.255",
    "::", "::1", "fe80::1", "fd00::1", "ff02::1", "::ffff:127.0.0.1", "::ffff:93.184.216.34", "::127.0.0.1", "64:ff9b::7f00:1", "2002:7f00:1::", "2001:0:1::1", "name"])
    expect([a, isPublic(a, [])]).toEqual([a, false]);
  expect(isPublic(PUBLIC, [PUBLIC])).toBe(false);
  expect(isPublic("2606:4700::1111", ["2606:4700::1111%en0"])).toBe(false);
  // A neighbour on the same network as one of the interfaces.
  expect(isPublic("2606:4700:1:2::9", ["2606:4700:1:2:aaaa::1/64"])).toBe(false);
  expect(isPublic("93.184.216.99", ["93.184.216.34/24"])).toBe(false);
  expect(isPublic("2606:4700:1:3::9", ["2606:4700:1:2:aaaa::1/64"])).toBe(true);
  // A single address (VPN) stays single; a prefix of 0 does not swallow the internet.
  for (const own of ["2606:4700::1/128", "2606:4700::1/0"]) {
    expect(isPublic("2606:4700::1", [own])).toBe(false);
    expect(isPublic("2606:4700::2", [own])).toBe(true);
  }
  expect(isPublic("8.8.8.8", ["93.184.216.34/32", "93.184.216.34/0"])).toBe(true);
});

test("password, declared hosts only, checked addresses only, bounded headers", async () => {
  const proxy = await startProxy(
    ["Declared.Test.", "plain.test:80", "mixed.test:80", "mine.test:80"],
    fake({ "mixed.test": [PUBLIC, "10.0.0.1"], "mine.test": ["8.8.8.8"] }, ["8.8.8.8"]),
  );
  try {
    const get = (url: string) => ask(proxy.url, [`GET ${url} HTTP/1.1`, "Host: elsewhere"]);
    expect(await status(ask(proxy.url, ["CONNECT declared.test:443 HTTP/1.1"], false))).toBe("407");
    expect(await status(ask(proxy.url, ["CONNECT DECLARED.test.:443 HTTP/1.1"]))).toBe("200");
    expect(await get("http://plain.test/a?b=1")).toEndWith("/a plain.test");
    expect(dialled).toEqual([PUBLIC, PUBLIC]);
    for (const target of ["other.test:443", "declared.test:80", "127.0.0.1:443", "[::1]:443", "[::ffff:127.0.0.1]:443", "declared.test"])
      expect([target, await status(ask(proxy.url, [`CONNECT ${target} HTTP/1.1`]))]).toEqual([target, "403"]);
    for (const url of ["http://mixed.test/", "http://mine.test/", "http://declared.test/", "http://[::ffff:127.0.0.1]/"])
      expect([url, await status(get(url))]).toEqual([url, "403"]);
    expect(dialled.length).toBe(2);
    expect(await status(ask(proxy.url, ["CONNECT declared.test:443 HTTP/1.1", `X: ${"x".repeat(20_000)}`]))).toBe("431");
  } finally {
    proxy.close();
  }
});

const lan = Object.values(networkInterfaces()).flat().find((i) => i?.family === "IPv4" && !i.internal)?.address;

describe.skipIf(process.platform !== "darwin")("a confined tool with network", () => {
  test("reaches the declared host through the proxy and nothing else, by proxy or directly", async () => {
    const root = await realpath(await mkdtemp(join(tmpdir(), "toolbox-net-")));
    try {
      const [toolDir, workDir] = ["tool", "work"].map((n) => join(root, n)) as [string, string];
      for (const dir of [toolDir, workDir]) await mkdir(dir);
      const port = server.port!;
      const targets = { loop: "127.0.0.1", mapped: "[::ffff:127.0.0.1]", ...(lan ? { lan } : {}) };
      const lines = [
        `ask() { name=$1; shift; echo "$name $(/usr/bin/curl -g -s -m 3 -o /dev/null -w '%{http_code}' "$@")"; }`,
        `ask declared http://declared.test:${port}/`,
        `ask tunnel -p http://declared.test:${port}/`,
        `ask undeclared http://other.test:${port}/`,
        ...["cert.pem", "openssl.cnf", "x509v3.cnf"].map((f) => `/bin/cat /private/etc/ssl/${f} >/dev/null 2>&1 && echo "${f} read" || echo "${f} refused"`),
        ...Object.entries(targets).flatMap(([name, host]) => [
          `ask ${name} --noproxy '' 'http://${host}:${port}/'`,
          `ask direct-${name} --noproxy '*' 'http://${host}:${port}/'`,
        ]),
      ];
      await Bun.write(join(toolDir, "net.sh"), `${lines.join("\n")}\n`);
      // The control: the listener does answer on every one of these addresses.
      for (const host of Object.values(targets)) expect((await fetch(`http://${host}:${port}/`)).status).toBe(200);

      const r = await runTool(
        { entry: join(toolDir, "net.sh"), toolDir, workDir, args: [], grant: { project: "none", network: true, hosts: [`declared.test:${port}`] }, timeoutMs: 20_000, maxOutput: 4_000 },
        { ...toolboxDeps, net: fake() },
      );
      if (r.kind !== "ran") throw new Error(JSON.stringify(r));      const got = Object.fromEntries(r.stdout.trim().split("\n").map((l) => l.split(" ")));
      const refused = Object.keys(targets).flatMap((name) => [[name, "403"], [`direct-${name}`, "000"]]);
      expect(got).toEqual({ declared: "200", tunnel: "200", undeclared: "403", "cert.pem": "read", "openssl.cnf": "read", "x509v3.cnf": "refused", ...Object.fromEntries(refused) });
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  }, 30_000);
});
