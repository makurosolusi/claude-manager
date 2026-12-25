import { existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { assertTestWriteSafe } from "../app.paths.ts";
import { assertEventClean, historyWith, readHistory, writeEvent, type Announce } from "./store.history.ts";
import { listVersions, versionDir, versionsDir } from "./store.paths.ts";
import { hashFiles } from "./store.read.ts";
import { assertClean, checkCases, checkFiles, checkManifest } from "./store.schema.ts";
import type { Actor, HistoryEvent, ManifestInput, ToolCase, ToolManifest } from "./store.types.ts";

export interface NewVersion {
  manifest: ManifestInput;
  /** The entry script and further files, by relative path. */
  files: Record<string, string>;
  cases: ToolCase[];
  by: Actor;
  project: string;
  why: string;
}

/** Writers that can lose the race for a number before this gives up. */
const MAX_TRIES = 100;

const json = (v: unknown) => `${JSON.stringify(v, null, 2)}\n`;

function previousUid(id: string): string | undefined {
  const last = listVersions(id).at(-1);
  if (!last) return undefined;
  const file = join(versionDir(id, last), "tool.json");
  try {
    return (JSON.parse(readFileSync(file, "utf8")) as ToolManifest).uid;
  } catch (err) {
    throw new Error(`${id}: cannot read ${file} to keep the tool's uid`, { cause: err });
  }
}

/** Builds the version in a temp folder and renames it into place; false when another writer holds the number. */
function place(target: string, files: Record<string, string>): boolean {
  const tmp = join(dirname(target), `.tmp-${crypto.randomUUID()}`);
  try {
    mkdirSync(tmp, { mode: 0o700 });
    for (const [path, text] of Object.entries(files)) {
      mkdirSync(dirname(join(tmp, path)), { recursive: true, mode: 0o700 });
      writeFileSync(join(tmp, path), text, { flag: "wx", mode: 0o600 });
    }
    renameSync(tmp, target); // fails on a folder that has files, so a version is never replaced
    return true;
  } catch (err) {
    const code = (err as NodeJS.ErrnoException).code;
    // The same codes come from other failures; only an existing target means the number is taken.
    if ((code === "ENOTEMPTY" || code === "EEXIST" || code === "EPERM") && existsSync(target)) return false;
    throw new Error(`could not write ${target}`, { cause: err });
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
}

/** Validates, scrubs and stores the next version of a tool, then records "created". Nothing is overwritten. */
export function writeVersion(input: NewVersion, announce?: Announce): { version: number; sha256: string; uid: string } {
  const { manifest, files, cases, by, project, why } = input;
  checkManifest(manifest);
  checkCases(cases);
  checkFiles(files);
  const casesText = json(cases);
  // The strict text rules are for prose only: in JSON they would read the "secrets" key itself as a secret.
  const prose = { "purpose.en": manifest.purpose.en, "purpose.id": manifest.purpose.id, ...Object.fromEntries(manifest.args.map((a) => [`args.${a.name}`, a.does])) };
  assertClean({ ...files, "cases.json": casesText, "tool.json": json(manifest) }, prose);
  assertEventClean({ why, project });

  const { id, purpose, group, usedBy, args, timeoutS, reach } = manifest;
  const dir = versionsDir(id);
  assertTestWriteSafe(dir);
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  for (let tries = 0; tries < MAX_TRIES; tries++) {
    // History counts too: a number whose folder was removed by hand is still taken.
    const version = Math.max(0, ...listVersions(id), ...readHistory(id).events.map((e) => e.version)) + 1;
    const uid = previousUid(id) ?? crypto.randomUUID();
    const tool: ToolManifest = { v: 1, id, uid, version, purpose, group, usedBy, args, timeoutS, reach };
    const all = { ...files, "tool.json": json(tool), "cases.json": casesText };
    const sha256 = hashFiles(all);
    const created: HistoryEvent = { at: new Date().toISOString(), id, version, event: "created", by, project, why, sha256, reach };
    announce?.(historyWith(created));
    if (!place(versionDir(id, version), all)) continue;
    writeEvent(created);
    return { version, sha256, uid };
  }
  throw new Error(`${id}: no free version number after ${MAX_TRIES} tries`);
}
