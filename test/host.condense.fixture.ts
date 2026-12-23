import type { Database } from "bun:sqlite";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { goOnInNew } from "../src/host/chat.next.ts";
import { ConnectionFailover } from "../src/host/connection.failover.ts";
import { Condenser } from "../src/host/host.condenser.ts";
import type { HostState, ManagerRecord } from "../src/host/host.types.ts";
import { openTasksDb } from "../src/tasks/tasks.db.ts";
import { createRelay } from "../src/telegram/telegram.relay.ts";
import { MD_MARK } from "../src/telegram/telegram.text.ts";
import { memPort } from "./connection.port.fixture.ts";
import { MIN, projectIn, setup } from "./manager.registry.fixture.ts";

// test-only: a host whose chats keep their memory in shape (host.condense.ts), over a stand-in claude that does what each message says.

const BIN = join(import.meta.dir, "fixtures", "fake-claude-condense.ts");
/** Databases to close; each test file drains this from its own `afterEach`. */
export const dbs: Database[] = [];

export interface Opts {
  home: string; compact?: string; workspace?: boolean; paused?: () => boolean; next?: (id: string) => Promise<ManagerRecord>;
  /** What the host before this one left (`restart`). */
  state?: HostState; db?: Database; file?: string; at?: number;
}

/** One host, wired as host.timers.ts and telegram.host.ts do. */
function host(o: Opts) {
  const saved: { state?: HostState } = {};
  const s = setup({ bin: BIN, save: (x) => void (saved.state = x), ...(o.state ? { state: o.state } : {}) });
  if (o.at) s.clock.t = o.at;
  const file = o.file ?? join(o.home, `${crypto.randomUUID()}.log`), gate = `${file}.gate`;
  if (!o.file) writeFileSync(file, "");
  Object.assign(s.env, { FAKE_LOG: file, FAKE_GATE: gate, FAKE_COMPACT: o.compact ?? "ok", CLAUDE_MANAGER_TEST_PID: String(process.pid) });
  const db = o.db ?? openTasksDb(join(o.home, `${crypto.randomUUID()}.db`));
  if (!o.db) dbs.push(db);
  const log: string[] = [];
  const condenser = new Condenser({ reg: s.reg, paused: o.paused ?? (() => false), log: (l) => log.push(l), env: {}, now: () => s.clock.t });
  s.reg.useDesk({ db, next: o.next ?? ((id) => goOnInNew({ reg: s.reg, db, takeover: () => "[claude-manager] You are taking over.", changed: () => undefined, log: (l) => log.push(l) }, id)) });
  // How each turn ended reaches the record (connection.turns.ts), and Telegram follows the messages it brought.
  const turns = new ConnectionFailover({ registry: s.reg, port: memPort([]), log: (l) => log.push(l), notify: () => undefined });
  const phone: string[] = [];
  const relay = createRelay({ push: (i) => void phone.push(i.text.replace(MD_MARK, "")), nameOf: () => "chat", language: () => "Indonesian", setTimer: () => 0, clearTimer: () => undefined });
  const push = s.events.push.bind(s.events);
  s.events.push = (...e) => (e.forEach((x) => (turns.onEvent(x), relay.onEvent(x))), push(...e));
  const lines = () => readFileSync(file, "utf8").split("\n").filter(Boolean).map((l) => l.replace(/^user /, ""));
  const compacts = () => lines().filter((l) => l === "/compact").length;
  /** `min` more minutes pass, then the minute tick runs; a condensing it began is waited for. */
  const later = async (min: number) => {
    s.clock.t += min * MIN;
    const before = compacts();
    const logged = log.length;
    await condenser.tick();
    if (log.slice(logged).some((l) => l.includes("; condensing its memory"))) await s.until(() => (compacts() > before ? true : undefined), "the condensing");
  };
  const logged = (text: string, n = 1) => s.until(() => (log.filter((l) => l.includes(text)).length >= n ? true : undefined), text);
  return { ...s, db, log, file, saved, phone, relay, lines, compacts, later, logged, tick: () => condenser.tick(), open: () => writeFileSync(gate, "") };
}

/** A host and what a test does with its chat `id`. */
export function verbs(s: ReturnType<typeof host>, id: string) {
  /** No turn runs any more, the host's own included. */
  const rest = () => s.until(() => (s.reg.quietChild(id) ? true : undefined), "a quiet chat");
  const say = async (text: string) => {
    const uuid = crypto.randomUUID();
    await s.reg.send(id, text, uuid, "owner");
    await s.turnEnd(uuid);
    await rest();
  };
  return { ...s, id, rest, say, rec: () => s.reg.list().find((m) => m.id === id)! };
}
export type Chat = ReturnType<typeof verbs>;

export async function chat(o: Opts): Promise<Chat> {
  const s = host(o);
  const { id } = await s.reg.start({ cwd: projectIn(o.home), ...(o.workspace ? { workspace: true } : {}) });
  return verbs(s, id);
}

/** The next host takes the chat over, as an install does in the middle of anything. */
export async function restart(old: Chat, o: Opts): Promise<Chat> {
  await old.reg.handoffAll();
  const s = host({ ...o, state: JSON.parse(JSON.stringify(old.saved.state)) as HostState, db: old.db, file: old.file, at: old.clock.t });
  await s.reg.reattachAll();
  return verbs(s, old.id);
}
