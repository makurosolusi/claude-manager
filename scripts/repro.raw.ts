// TEMPORARY repro (fix/bun-arm64-crash): the host pipe's traffic in plain node:net, with knobs, to find the pattern
// that crashes Bun on Windows arm64.
//   bun scripts/repro.raw.ts <iterations> <pause|nopause> <end|destroy> [split]
// One round per iteration: a 3-line handshake, one request the server never answers, then the client hangs up after
// 100 ms. `split` runs the server in a child process, so a crash names its side ("SIDE server" / "SIDE client").
import { connect, createServer, type Socket } from "node:net";

const [nArg, pauseArg = "pause", hangup = "end", mode = "same", serverPath] = process.argv.slice(2);
const n = Number(nArg ?? 25);
const pause = pauseArg === "pause";
const pipeName = (tag: string) =>
  process.platform === "win32" ? `\\\\.\\pipe\\repro-raw-${process.pid}-${tag}` : `/tmp/repro-raw-${process.pid}-${tag}.sock`;

/** One line from `sock`; with `pause`, like host.pipe.ts readLine: resume to read, pause again once the line is in. */
function readLine(sock: Socket): Promise<string> {
  return new Promise((resolve, reject) => {
    let buf = "";
    const onData = (c: Buffer) => {
      buf += c.toString("latin1");
      const i = buf.indexOf("\n");
      if (i < 0) return;
      if (pause) sock.pause();
      sock.off("data", onData).off("close", onClose);
      resolve(buf.slice(0, i));
    };
    const onClose = () => reject(new Error("closed during handshake"));
    sock.on("data", onData).on("close", onClose);
    if (pause) sock.resume();
  });
}

let closes = 0;
function serve(path: string, onClose: () => void) {
  const server = createServer(async (sock) => {
    sock.on("error", () => {});
    sock.on("close", () => (closes++, onClose()));
    await readLine(sock).catch(() => undefined);
    sock.write("server hello\n");
    await readLine(sock).catch(() => undefined);
    sock.on("data", () => {}); // the request: never answered
    if (pause) sock.resume();
  });
  return new Promise<typeof server>((r) => server.listen(path, () => r(server)));
}

async function clientRound(path: string) {
  const sock = connect(path);
  sock.on("error", () => {});
  await new Promise<void>((r) => sock.once("connect", r));
  sock.write("client hello\n");
  await readLine(sock);
  sock.write("client answer\n");
  sock.on("data", () => {});
  if (pause) sock.resume();
  sock.write('{"id":"1","verb":"approval.request"}\n');
  await Bun.sleep(100);
  if (hangup === "destroy") sock.destroy();
  else sock.end();
  await new Promise<void>((r) => (sock.closed ? r() : sock.once("close", () => r())));
}

if (mode === "server") {
  await serve(serverPath!, () => {});
  console.log("READY");
} else if (mode === "split") {
  const path = pipeName("split");
  const child = Bun.spawn(["bun", import.meta.path, String(n), pauseArg, hangup, "server", path], { stdout: "pipe", stderr: "inherit" });
  const reader = child.stdout.getReader();
  for (let got = ""; !got.includes("READY"); ) got += new TextDecoder().decode((await reader.read()).value);
  for (let i = 0; i < n; i++) await clientRound(path).catch((err) => console.log(`SIDE client round ${i}: ${err.message}`));
  await Bun.sleep(300);
  child.kill();
  const code = await child.exited;
  console.log(`repro raw split pause=${pause} hangup=${hangup}: ${n} rounds; server exit ${code} ${child.signalCode ?? ""}`);
} else {
  for (let i = 0; i < n; i++) {
    const path = pipeName(String(i));
    let closed = false;
    const server = await serve(path, () => (closed = true));
    await clientRound(path);
    for (const end = Date.now() + 2000; !closed && Date.now() < end; ) await Bun.sleep(5);
    await new Promise<void>((r) => server.close(() => r()));
  }
  console.log(`repro raw pause=${pause} hangup=${hangup}: ${n} iterations, ${closes} closes seen by the server`);
}
