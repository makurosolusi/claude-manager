import { existsSync, statSync } from "node:fs";
import { join } from "node:path";
import { authStatus, sshKeychainLocked } from "../claude/claude.auth.ts";
import { loadConfigSync } from "../config/config.store.ts";
import { projectRootOf } from "../host/pins.ts";
import { telegramSettings } from "../telegram/telegram.config.ts";
import { openTelegramDb, telegramDir } from "../telegram/telegram.db.ts";
import { createStore } from "../telegram/telegram.store.ts";
import type { AskCheck, AskMissing, Job } from "./job.types.ts";

// What an ask job needs on this computer, looked up without a model call. The dashboard and the host both ask here.

export interface ReadyProbe {
  /** Claude can be used: signed in, or not known to be signed out. */
  claude: () => Promise<boolean>;
  /** The owner channel is switched on and paired on this computer. */
  telegram: () => boolean;
  folder: (path: string) => boolean;
}

async function claudeReady(): Promise<boolean> {
  const { state } = await authStatus();
  // A locked keychain (ssh) hides a login that exists, and `unknown` is no proof of a sign-out.
  return (state !== "signed-out" && state !== "missing") || sshKeychainLocked();
}

export function telegramPaired(): boolean {
  if (!telegramSettings(loadConfigSync()).enabled) return false;
  const path = join(telegramDir(), "telegram.db");
  if (!existsSync(path)) return false;
  const db = openTelegramDb(path);
  try {
    const store = createStore({ db, now: Date.now });
    return !!store.get("ownerUserId") && !!store.get("chatId");
  } finally {
    db.close();
  }
}

const isFolder = (path: string): boolean => !!path && existsSync(path) && statSync(path).isDirectory();

export const READY_PROBE: ReadyProbe = { claude: claudeReady, telegram: telegramPaired, folder: isFolder };

export type ReadyWant = Pick<Job, "deliver" | "needs" | "project">;

/** The last part of a path: the only form of it a check shows. */
export const folderName = (path: string): string => path.split(/[\\/]/).filter(Boolean).at(-1) ?? "";

/** Only the checks that apply to this job. */
export async function checksOf(want: ReadyWant, probe: ReadyProbe = READY_PROBE): Promise<AskCheck[]> {
  const claude = await probe.claude();
  const checks: AskCheck[] = [{ need: "claude", ok: claude }];
  if (want.needs?.includes("web")) checks.push({ need: "web", ok: claude });
  if (want.deliver === "telegram") checks.push({ need: "telegram", ok: probe.telegram() });
  if (want.project || want.needs?.includes("project")) {
    const path = want.project ? projectRootOf(want.project.trim()) : "";
    checks.push({ need: "project", ok: probe.folder(path), ...(path ? { name: folderName(path) } : {}) });
  }
  return checks;
}

/** What keeps the job from running; `web` comes with `claude`. */
export async function missingOf(job: ReadyWant, probe: ReadyProbe = READY_PROBE): Promise<AskMissing[]> {
  return (await checksOf(job, probe)).flatMap((c) => (c.ok || c.need === "web" ? [] : [c.need]));
}
