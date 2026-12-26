import { lookup } from "node:dns/promises";
import { BlockList, connect, createServer, isIP, type Socket } from "node:net";
import { networkInterfaces } from "node:os";
import { parseHost } from "./toolbox.names";

/** The proxy a tool with network goes through: declared hosts only, and never an address of this computer or its LAN. */

export interface ProxyNet {
  resolve: (host: string) => Promise<string[]>;
  ownAddresses: () => string[];
  connect: (address: string, port: number) => Socket;
}

export const systemNet: ProxyNet = {
  resolve: async (host) => (await lookup(host, { all: true })).map((a) => a.address),
  // With the prefix where there is one: a neighbour on the same network has a global IPv6 address too.
  ownAddresses: () => Object.values(networkInterfaces()).flatMap((list) => list?.map((i) => i.cidr ?? i.address) ?? []),
  connect: (address, port) => connect({ host: address, port }),
};

const MAX_CONNECTIONS = 32;
const MAX_HEADER = 16_384;
const IDLE_MS = 30_000;

const special = new BlockList();
for (const [net, bits] of [["0.0.0.0", 8], ["10.0.0.0", 8], ["100.64.0.0", 10], ["127.0.0.0", 8], ["169.254.0.0", 16], ["172.16.0.0", 12],
  ["192.0.0.0", 24], ["192.168.0.0", 16], ["198.18.0.0", 15], ["224.0.0.0", 4], ["240.0.0.0", 4]] as const) special.addSubnet(net, bits, "ipv4");
// 2001::/32 (Teredo) and 2002::/16 (6to4) carry an IPv4 address inside.
special.addSubnet("2001::", 32, "ipv6");
special.addSubnet("2002::", 16, "ipv6");
/** Of IPv6 only global unicast passes: that leaves out ::, ::1, link-local, unique-local, multicast, mapped and NAT64. */
const global6 = new BlockList();
global6.addSubnet("2000::", 3, "ipv6");

export function isPublic(address: string, own: string[]): boolean {
  const version = isIP(address);
  if (!version) return false;
  const family = version === 4 ? "ipv4" : "ipv6";
  const mine = new BlockList();
  for (const entry of own) {
    const [scoped = "", bits] = entry.split("/");
    const ip = scoped.split("%")[0]!;
    const type = isIP(ip) === 4 ? "ipv4" : "ipv6";
    // A prefix of 0 would cover every address: only the interface's own one counts then.
    if (Number(bits) > 0) mine.addSubnet(ip, Number(bits), type);
    else mine.addAddress(ip, type);
  }
  return !special.check(address, family) && !mine.check(address, family) && (version === 4 || global6.check(address, "ipv6"));
}

interface Request { method: string; host: string; port: number; path: string; headers: string[] }

const reply = (socket: Socket, status: string, extra = "") => socket.end(`HTTP/1.1 ${status}\r\n${extra}Content-Length: 0\r\nConnection: close\r\n\r\n`);

/** The request, or the status that refuses it. */
function parse(head: string, auth: string, allowed: Set<string>): Request | string {
  const [first = "", ...headers] = head.split("\r\n");
  const given = headers.find((h) => /^proxy-authorization:/i.test(h))?.replace(/^[^:]*:\s*/, "");
  if (given !== auth) return "407 Proxy Authentication Required";
  const [method = "", target = ""] = first.split(" ");
  const tunnel = method === "CONNECT";
  const plain = /^http:\/\/([^/?#]+)([^#]*)/i.exec(target);
  if (!tunnel && !plain) return "400 Bad Request";
  const name = parseHost(tunnel ? target : plain![1]!);
  if (!name || (tunnel && name.port === undefined)) return "403 Forbidden";
  const port = name.port ?? 80;
  if (!allowed.has(`${name.host}:${port}`)) return "403 Forbidden";
  const path = plain?.[2] ?? "";
  return { method, host: name.host, port, path: path.startsWith("/") ? path : `/${path}`, headers };
}

function open(net: ProxyNet, address: string, port: number, track: (s: Socket) => void): Promise<Socket> {
  return new Promise((done, fail) => {
    const socket = net.connect(address, port);
    track(socket);
    socket.once("connect", () => done(socket));
    socket.once("error", fail);
  });
}

export async function startProxy(hosts: string[], net: ProxyNet = systemNet) {
  const allowed = new Set(hosts.flatMap((h) => {
    const p = parseHost(h);
    return p ? [`${p.host}:${p.port ?? 443}`] : [];
  }));
  const user = crypto.randomUUID();
  const password = crypto.randomUUID();
  const auth = `Basic ${Buffer.from(`${user}:${password}`).toString("base64")}`;
  const sockets = new Set<Socket>();
  let clients = 0;

  const track = (socket: Socket) => {
    sockets.add(socket);
    socket.setTimeout(IDLE_MS, () => socket.destroy());
    // A broken connection only ends itself; "close" follows and forgets it.
    socket.on("error", () => socket.destroy());
    socket.on("close", () => sockets.delete(socket));
  };

  async function serve(client: Socket, request: Request, rest: Buffer): Promise<void> {
    const addresses = await net.resolve(request.host);
    const own = net.ownAddresses();
    if (!addresses.length || !addresses.every((a) => isPublic(a, own))) return void reply(client, "403 Forbidden");
    let upstream: Socket | undefined;
    let failure: unknown;
    // The very addresses that were checked: the name is not looked up again.
    for (const address of addresses) {
      try {
        upstream = await open(net, address, request.port, track);
        break;
      } catch (err) {
        failure = err;
      }
    }
    if (!upstream) throw new Error(`cannot connect to ${request.host}:${request.port}`, { cause: failure });
    if (request.method === "CONNECT") client.write("HTTP/1.1 200 Connection Established\r\n\r\n");
    else {
      const kept = request.headers.filter((h) => !/^(proxy-|connection:|host:)/i.test(h));
      const host = request.port === 80 ? request.host : `${request.host}:${request.port}`;
      upstream.write([`${request.method} ${request.path} HTTP/1.1`, `Host: ${host}`, ...kept, "Connection: close", "", ""].join("\r\n"), "latin1");
    }
    // Accepted: a second request on a kept plain-HTTP connection is not parsed again; it reaches only this same address.
    if (rest.length) upstream.write(rest);
    client.pipe(upstream);
    upstream.pipe(client);
    client.on("close", () => upstream!.destroy());
    client.resume();
  }

  const server = createServer((client) => {
    if (clients >= MAX_CONNECTIONS) return void client.destroy();
    clients++;
    track(client);
    client.on("close", () => clients--);
    let head = Buffer.alloc(0);
    const onData = (chunk: Buffer) => {
      head = Buffer.concat([head, chunk]);
      const end = head.indexOf("\r\n\r\n");
      if (end > MAX_HEADER || (end < 0 && head.length > MAX_HEADER)) {
        client.off("data", onData);
        return void reply(client, "431 Request Header Fields Too Large");
      }
      if (end < 0) return;
      client.off("data", onData);
      client.pause();
      const request = parse(head.toString("latin1", 0, end), auth, allowed);
      if (typeof request === "string") {
        client.resume();
        return void reply(client, request, request.startsWith("407") ? 'Proxy-Authenticate: Basic realm="tool"\r\n' : "");
      }
      serve(client, request, head.subarray(end + 4)).catch((err) => {
        console.warn(`toolbox.proxy: ${request.host}:${request.port}: ${err instanceof Error ? err.message : String(err)}`);
        client.resume();
        reply(client, "502 Bad Gateway");
      });
    };
    client.on("data", onData);
  });

  await new Promise<void>((done, fail) => {
    server.once("error", fail);
    server.listen(0, "127.0.0.1", done);
  });
  const { port } = server.address() as { port: number };
  return {
    port,
    url: `http://${user}:${password}@127.0.0.1:${port}`,
    close: () => {
      for (const socket of sockets) socket.destroy();
      server.close();
    },
  };
}
