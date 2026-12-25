import type { Database } from "bun:sqlite";
import { readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { ConnEntry } from "../src/claude/connections.types.ts";
import { goOnInNew } from "../src/host/chat.next.ts";
import { ConnectionFailover } from "../src/host/connection.failover.ts";
import { Condenser } from "../src/host/host.condenser.ts";
import type { HostState } from "../src/host/host.types.ts";
import { openTasksDb } from "../src/tasks/tasks.db.ts";
import { createRelay } from "../src/telegram/telegram.relay.ts";
import { MD_MARK } from "../src/telegram/telegram.text.ts";
import { memPort } from "./connection.port.fixture.ts";
import { MIN, projectIn, setup } from "./manager.registry.fixture.ts";

// test-only: a host whose chats keep their memory in shape (host.condense.ts), over a stand-in claude that does what each message says.

const BIN = join(import.meta.dir, "fixtures", "fake-claude-condense.ts");
/** With this window the message below is too big to be taken for a false refusal (32,100 characters, about 8,000 tokens). */
export const ENDLESS_WINDOW = 16_000;
export const ENDLESS_BIG = `ENDLESS ${"word ".repeat(6_420)}`.trim();
/** Databases to close; each test file drains this from its own `afterEach`. */
export const dbs: Database[] = [];

export interface Opts {
  home: string; compact?: string; workspace?: boolean; paused?: () => boolean;
  /** What the host before this one left (`restart`). */
  state?: HostState; db?: Database; file?: string; at?: number;
  /** The owner's connections, wired to the failover as connection.wiring.ts does; its timers run by `fire`. */
  conns?: ConnEntry[];
  /** The check a 401/403 gets goes through: the chat is what has no access (connection.blocks.ts). */
  probeOk?: boolean;
  takeover?: string;
  /** The window learned for the chat's connection. */
  window?: number;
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
  s.reg.useDesk({ db });
  /** The owner's click: the chat goes on in a new one. */
  const goOn = (id: string) => goOnInNew({ reg: s.reg, db, takeover: () => o.takeover ?? "[claude-manager] You are taking over.", changed: () => undefined, log: (l) => log.push(l) }, id);
  // How each turn ended reaches the record (connection.turns.ts), and Telegram follows the messages it brought.
  const port = memPort(o.conns ?? []);
  const timers: (() => void)[] = [];
  const manual = { set: (fn: () => void) => (timers.push(fn), fn), clear: (h: unknown) => void (timers.includes(h as () => void) && timers.splice(timers.indexOf(h as () => void), 1)) };
  const notices: string[] = [];
  const turns = new ConnectionFailover({ registry: s.reg, port, chats: s.reg, ...(o.probeOk ? { probe: async () => ({ ok: true }) as never } : {}), log:(l) => log.push(l), notify: () => undefined, announce: (e) => void notices.push(e.kind), now: () => s.clock.t, random: () => 0, ...(o.conns ? { timers: manual } : {}) });
  if (o.conns) {
    s.reg.useConnections(port);
    turns.useKept({ keeps: (id) => s.reg.keepsRefused(id), send: async (id) => (await s.reg.resume(id), s.reg.resendRefused(id)) });
    s.reg.useRefusalRoute({ refused: (id) => turns.refusedTooLong(id), holds: (id) => turns.holds(id), window: () => o.window ?? null });
  } else if (o.window) s.reg.useRefusalRoute({ refused: () => false, holds: () => false, window: () => o.window! });
  /** Every pending timer of the failover comes due. */
  const fire = () => timers.splice(0).forEach((fn) => fn());
  /** The connection with `token` refuses a QUOTA message from now on, or takes it again. */
  const quota = (token: string, on = true) => (on ? writeFileSync(`${file}.quota-${token}`, "") : rmSync(`${file}.quota-${token}`));
  /** The connection with `token` answers every turn with a 403 from now on. */
  const deny = (token: string) => writeFileSync(`${file}.denied-${token}`, "");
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
  return { ...s, goOn, db, log, file, saved, phone, relay, port, notices, failover: turns, fire, quota, deny, lines,compacts, later, logged, tick: () => condenser.tick(), open: () => writeFileSync(gate, "") };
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
  if (o.conns) s.failover.boot();
  return verbs(s, old.id);
}
