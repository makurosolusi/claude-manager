import { mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { hostname } from "node:os";
import { dirname, join } from "node:path";
import { assertTestWriteSafe } from "../app.paths.ts";
import { isUnattended } from "../nodes/nodes.role.ts";
import { areaOf } from "../storage/path.areas.ts";
import type { UnavailableEvent } from "./fs.safe.ts";
import { hostDir } from "./host.paths.ts";

// The one Telegram alert when a folder stops answering (fs.safe timed out: almost always a macOS privacy prompt nobody has
// clicked). Once per folder (its protected area when it has one) for FS_ALERT_DEDUPE_MS, remembered in a file so a host
// restart does not repeat it. Wire it with `onUnavailable(fsAlertListener(...))`.

/** How long a sent alert for one folder is not repeated. */
export const FS_ALERT_DEDUPE_MS = 6 * 3_600_000;

/** When each folder was last alerted (ms epoch), by key. */
export type FsAlertState = Record<string, number>;
export interface FsAlertStore { load(): FsAlertState; save(s: FsAlertState): void }

/** The state in `<hostDir>/fs.alerts.json`; a missing file is empty, an unreadable one throws with its path. */
export function fileFsAlertStore(path: string = join(hostDir(), "fs.alerts.json")): FsAlertStore {
  return {
    load() {
      let text: string;
      try {
        text = readFileSync(path, "utf8");
      } catch (err) {
        if ((err as NodeJS.ErrnoException).code === "ENOENT") return {};
        throw new Error(`read folder alert state ${path}: ${(err as Error).message}`, { cause: err });
      }
      try {
        const j = JSON.parse(text) as unknown;
        return j && typeof j === "object" ? (j as FsAlertState) : {};
      } catch (err) {
        throw new Error(`parse folder alert state ${path}: ${(err as Error).message}`, { cause: err });
      }
    },
    save(s) {
      assertTestWriteSafe(path);
      mkdirSync(dirname(path), { recursive: true });
      const tmp = `${path}.${process.pid}.tmp`;
      writeFileSync(tmp, JSON.stringify(s), { mode: 0o600 });
      renameSync(tmp, path);
    },
  };
}

export interface FsAlertDeps {
  /** The owner's Telegram; "refused" means it was not sent (and is tried again at the next timeout). */
  send: (title: string, body: string) => unknown;
  store?: FsAlertStore;
  /** True on a node nobody sits at (default `isUnattended`). */
  unattended?: () => boolean;
  hostname?: () => string;
  now?: () => number;
  log: (line: string) => void;
}

/** The alert text: what is stuck and the one thing to click; on an unattended node, whose screen to click it on. */
export function fsAlertText(path: string, unattended: boolean, host: string): string {
  const head = `Folder ${path} isn't answering; macOS is probably asking for permission.`;
  return unattended ? `${head} klik Allow di layar ${host}.` : `${head} Click Allow on this Mac.`;
}

/** The `onUnavailable` listener: alerts once per folder per 6 h; a failing send or store is logged and never thrown. */
export function fsAlertListener(d: FsAlertDeps): (e: UnavailableEvent) => void {
  const store = d.store ?? fileFsAlertStore();
  const now = d.now ?? Date.now;
  let cached: FsAlertState | null = null;
  const state = (): FsAlertState => {
    if (cached) return cached;
    try {
      cached = store.load();
    } catch (err) {
      d.log(`folder alerts: state unreadable, starting empty: ${(err as Error).message}`);
      cached = {};
    }
    return cached;
  };
  return (e) => {
    const key = areaOf(e.path) ?? e.path;
    const last = state()[key];
    if (last !== undefined && now() - last < FS_ALERT_DEDUPE_MS) return;
    const text = fsAlertText(e.path, (d.unattended ?? isUnattended)(), (d.hostname ?? hostname)());
    try {
      if (d.send("Folder tidak menjawab", text) === "refused") throw new Error("the Telegram outbox refused it");
    } catch (err) {
      d.log(`folder alert for ${key}: sending failed, will retry at the next timeout: ${(err as Error).message}`);
      return;
    }
    cached = { ...state(), [key]: now() };
    try {
      store.save(cached);
    } catch (err) {
      d.log(`folder alerts: state not saved, a restart may repeat the alert: ${(err as Error).message}`);
    }
    d.log(`folder alert sent for ${key}`);
  };
}
