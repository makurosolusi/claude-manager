// TEMP(win-ci): which unix-socket shutdown crashes Bun on Windows. Removed before merge.
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const mode = process.argv[2]!;
const path = join(mkdtempSync(join(tmpdir(), "sk-")), "s.sock");
let pushTimer: Timer | undefined;
const server = Bun.listen({
  unix: path,
  socket: {
    open(s) {
      if (mode.includes("push")) pushTimer = setInterval(() => s.write("x".repeat(100) + "\n"), 1);
    },
    data(s) { s.write("pong\n"); },
    close() { clearInterval(pushTimer); },
  },
});
let got = 0;
const client = await Bun.connect({ unix: path, socket: { data() { got++; }, close() {} } });
client.write("ping\n");
await Bun.sleep(100);
console.log(`[${mode}] connected, got ${got}`);
if (mode.includes("clientend")) { client.end(); await Bun.sleep(50); console.log(`[${mode}] client ended`); }
if (mode.includes("stopforce")) { server.stop(true); console.log(`[${mode}] server.stop(true)`); }
if (mode.includes("stopsoft")) { server.stop(false); console.log(`[${mode}] server.stop(false)`); }
await Bun.sleep(200);
if (mode.includes("relisten")) {
  const again = Bun.listen({ unix: path, socket: { data() {} } });
  again.stop(true);
  console.log(`[${mode}] relisten ok`);
}
console.log(`[${mode}] OK`);
process.exit(0);
