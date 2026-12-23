import { chmodSync, existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { appDir, assertTestWriteSafe } from "../app.paths.ts";
import { machineName } from "../host/manager.label.ts";
import { stripInvisible } from "../nodes/nodes.text.ts";
import { deviceIdOf, generateKeys, importBoxKey, importSignKey } from "./peers.crypto.ts";
import { DEVICE_NAME_MAX, IDENTITY_FILE, IDENTITY_VERSION, PEERS_DIR, type Identity, type IdentityFile } from "./peers.types.ts";

// This device's identity: two key pairs made once and kept in <app dir>/peers/identity.json (file 0600, folder 0700).
// The device id comes from the signing key, so renaming the device never changes who it is.

export const peersDir = (dir = appDir()): string => join(dir, PEERS_DIR);
const identityPath = (dir: string): string => join(peersDir(dir), IDENTITY_FILE);

/** A device name as one short line, or "" when nothing is left. Characters nobody sees go too: a direction mark can make one name read as another. */
export const cleanDeviceName = (s: unknown): string => stripInvisible(String(s ?? "")).replace(/[\x00-\x1f\x7f-\x9f]/g, " ").replace(/\s+/g, " ").trim().slice(0, DEVICE_NAME_MAX).trim();

/** Creates the peers folder (0700) and returns it. */
export function ensurePeersDir(dir = appDir()): string {
  const p = peersDir(dir);
  assertTestWriteSafe(p);
  mkdirSync(p, { recursive: true, mode: 0o700 });
  chmodSync(p, 0o700);
  return p;
}

function writeIdentityFile(dir: string, f: IdentityFile): void {
  const path = identityPath(dir);
  assertTestWriteSafe(path);
  const tmp = `${path}.${process.pid}.tmp`;
  writeFileSync(tmp, JSON.stringify(f, null, 2), { mode: 0o600 });
  chmodSync(tmp, 0o600);
  renameSync(tmp, path);
}

async function toIdentity(f: IdentityFile): Promise<Identity> {
  if ((await deviceIdOf(f.sign.pub)) !== f.deviceId) throw new Error(`peers identity ${f.deviceId}: device id does not match the signing key (file edited or damaged)`);
  return { deviceId: f.deviceId, name: f.name, signPub: f.sign.pub, boxPub: f.box.pub, hiddenProjects: f.hiddenProjects ?? [], signKey: await importSignKey(f.sign.priv), boxKey: await importBoxKey(f.box.priv) };
}

function readIdentityFile(dir: string): IdentityFile {
  const path = identityPath(dir);
  let f: IdentityFile;
  try {
    f = JSON.parse(readFileSync(path, "utf8")) as IdentityFile;
  } catch (e) {
    throw new Error(`cannot read peers identity ${path}: ${(e as Error).message}`);
  }
  if (f.v !== IDENTITY_VERSION) throw new Error(`peers identity ${path}: unsupported version ${f.v}`);
  return f;
}

/** The identity of this device: loaded from disk, or made and saved on first use. Same device id on every later call. */
export async function ensureIdentity(dir = appDir()): Promise<Identity> {
  if (existsSync(identityPath(dir))) return toIdentity(readIdentityFile(dir));
  ensurePeersDir(dir);
  const k = await generateKeys();
  const file: IdentityFile = {
    v: IDENTITY_VERSION,
    deviceId: await deviceIdOf(k.signPub),
    name: cleanDeviceName(machineName()) || "this-machine",
    createdAt: new Date().toISOString(),
    sign: { pub: k.signPub, priv: k.signPriv },
    box: { pub: k.boxPub, priv: k.boxPriv },
    hiddenProjects: [],
  };
  writeIdentityFile(dir, file);
  return toIdentity(file);
}

/** Changes the device's display name; the device id and keys stay. Throws when the name is empty. */
export async function renameDevice(name: string, dir = appDir()): Promise<Identity> {
  const clean = cleanDeviceName(name);
  if (!clean) throw new Error("device name is empty");
  await ensureIdentity(dir);
  const f = readIdentityFile(dir);
  writeIdentityFile(dir, { ...f, name: clean });
  return toIdentity({ ...f, name: clean });
}

/** Sets which projects linked devices must not see (default none hidden). */
export async function setHiddenProjects(projects: readonly string[], dir = appDir()): Promise<Identity> {
  await ensureIdentity(dir);
  const f = { ...readIdentityFile(dir), hiddenProjects: [...new Set(projects.map((p) => p.trim()).filter(Boolean))] };
  writeIdentityFile(dir, f);
  return toIdentity(f);
}
