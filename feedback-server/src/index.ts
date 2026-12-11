import { createApp } from "./app.ts";
import { loadConfig } from "./config.ts";
import { openDb } from "./db.ts";

let cfg;
try {
  cfg = loadConfig();
} catch (e) {
  console.error(`config error: ${e instanceof Error ? e.message : "invalid"}`);
  process.exit(1);
}

const db = openDb(cfg.dataDir);
const app = createApp(cfg, db).listen({ port: cfg.port, hostname: cfg.host });
console.log(`feedback server listening on ${cfg.host}:${app.server?.port}`);

let stopping = false;
async function shutdown(signal: string) {
  if (stopping) return;
  stopping = true;
  console.log(`${signal} received, shutting down`);
  await app.stop();
  db.close();
  process.exit(0);
}
process.on("SIGTERM", () => void shutdown("SIGTERM"));
process.on("SIGINT", () => void shutdown("SIGINT"));
