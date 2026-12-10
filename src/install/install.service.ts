import { basename, join } from "node:path";
import { rm } from "node:fs/promises";
import { CliError } from "../cli.error.ts";
import { planSkill } from "../guide/guide.skill.ts";
import { type Config, TIER_ENV, TIERS } from "../config/config.store.ts";
import { resolveRoles } from "../roles/roles.registry.ts";
import { renderRole } from "../roles/roles.render.ts";
import { policySnapshotPath } from "../policy/policy.paths.ts";
import { compileSnapshot } from "../policy/policy.compile.ts";
import { sha256, writeJson } from "../storage/json.file.ts";
import { backupPath, type InstallRecord, loadManifest, type Manifest, saveManifest } from "./install.manifest.ts";
import { canApplyHook, SOURCE_HOOK_ERROR } from "../policy/policy.hook.ts";
import { DEFAULT_DIVISION_ID, divisionAgentName } from "../config/config.divisions.ts";
import { defaultRoster } from "../divisions/divisions.service.ts";
import type { Role } from "../roles/roles.presets.ts";
import { builtinRole, divisionFiles } from "./install.divisions.ts";
import { lifecycleHooks } from "./lifecycle.hooks.ts";
import { soundHooks } from "./sound.hooks.ts";
import { planSlash } from "./install.slash.ts";
import { ownValue } from "../roles/roles.registry.ts";
import { planBundles } from "./install.bundles.ts";
import { writeSettingsAtomic } from "./settings.atomic.ts";
import { planExtraHooks } from "./settings.hooks.ts";
import { getKey, revertKey, setKey } from "./settings.merge.ts";
import { type FileOp, parseSettings, readText, type Target } from "./install.target.ts";

export interface InstallOptions {
  mainAgent?: string;
  force?: boolean;
  dryRun?: boolean;
  /** The binary the lifecycle hooks run (mapped to the live copy once one exists); defaults to this process. */
  execPath?: string;
}

/** Presets added after 2.3.x: an agent file of the owner's with the same name is left alone and the preset is not installed. */
const SKIPPABLE_PRESETS = ["releaser"];

const DEFAULT_MANAGER = divisionAgentName(DEFAULT_DIVISION_ID);

/** The `## Team` of `manager.md`: Default's roster entries that are enabled and installed, in pool order (byte-identical at migration), then its built-ins. */
function defaultTeam(config: Config, installable: Role[]): Role[] {
  const roster = defaultRoster(config);
  const builtins = roster.filter((n) => !installable.some((r) => r.name === n)).map(builtinRole).filter((r): r is Role => r !== undefined);
  return [...installable.filter((r) => roster.includes(r.name)), ...builtins];
}

/** One planned change: `run` touches disk (absent = nothing to write), `done` records it in the manifest once it succeeded. */
type Step = { run?: () => Promise<unknown>; done: (rec: InstallRecord) => void };

function desiredKeys(config: Config, mainAgent?: string): Record<string, unknown> {
  const keys: Record<string, unknown> = {};
  for (const tier of TIERS) keys[`env.${TIER_ENV[tier]}`] = config.tiers[tier];
  if (mainAgent) keys.agent = mainAgent;
  return keys;
}

/** Writes role files + tier env into the target; idempotent, tracked in the manifest. */
export async function install(target: Target, config: Config, opts: InstallOptions = {}): Promise<FileOp[]> {
  const manifest = await loadManifest();
  const prior = manifest.installs[target.settingsPath];
  const roles = resolveRoles(config);
  if (opts.mainAgent && !roles.some((r) => r.name === opts.mainAgent)) {
    throw new CliError(`--main-agent "${opts.mainAgent}" is not an enabled role`);
  }
  const record: InstallRecord = {
    scope: target.scope,
    agentsDir: target.agentsDir,
    settingsPath: target.settingsPath,
    mainAgent: opts.mainAgent,
    files: {},
    settings: { backup: prior?.settings.backup, keys: {} },
    installedAt: new Date().toISOString(),
  };
  const ops: FileOp[] = [];
  const steps: Step[] = [];

  // A preset shipped after the owner may have made an agent of that name: skip it (file and settings untouched) instead of stopping every install.
  const skipped: string[] = [];
  for (const role of roles) {
    const path = join(target.agentsDir, `${role.name}.md`);
    if (role.source !== "preset" || !SKIPPABLE_PRESETS.includes(role.name) || prior?.files[path]) continue;
    const onDisk = await readText(path);
    if (onDisk !== undefined && onDisk !== renderRole(role, roles)) {
      skipped.push(role.name);
      ops.push({ path, op: "skipped" });
    }
  }
  if (skipped.length) record.skipped = skipped;
  // A bundled agent's skill folder only exists at user scope: a project install leaves the agent out (and says so) rather than writing it without its skill.
  const bundled = target.scope === "project" ? roles.map((r) => r.name).filter((n) => ownValue(config.customRoles, n)?.origin?.files?.length) : [];
  if (bundled.length && !opts.dryRun) for (const n of bundled) process.stderr.write(`claude-manager: ${n} includes a skill; it's installed at user scope only\n`);
  const installable = roles.filter((r) => !skipped.includes(r.name) && !bundled.includes(r.name));

  const team = defaultTeam(config, installable);
  const files = [...installable.map((role) => ({ name: role.name, content: renderRole(role, role.name === DEFAULT_MANAGER ? team : installable) })), ...divisionFiles(config, installable)];
  for (const { name, content } of files) {
    const path = join(target.agentsDir, `${name}.md`);
    const owned = prior?.files[path];
    const onDisk = await readText(path);
    record.files[path] = { sha256: sha256(content), backup: owned?.backup };
    const done = (r: InstallRecord) => void (r.files[path] = record.files[path]!);
    if (onDisk === undefined) {
      ops.push({ path, op: "create" });
      steps.push({ run: () => Bun.write(path, content), done });
      continue;
    }
    if (!owned) {
      const conflict = onDisk !== content;
      if (conflict && !opts.force) {
        ops.push({ path, op: "conflict" });
        continue;
      }
      const backup = backupPath(basename(path));
      record.files[path]!.backup = backup;
      ops.push({ path, op: conflict ? "conflict" : "unchanged" });
      steps.push({
        run: async () => {
          await Bun.write(backup, onDisk);
          await Bun.write(path, content);
        },
        done,
      });
      continue;
    }
    if (onDisk === content) {
      ops.push({ path, op: "unchanged" });
      steps.push({ done });
      continue;
    }
    const edited = sha256(onDisk) !== owned.sha256;
    ops.push({ path, op: edited ? "conflict" : "update" });
    if (edited && !opts.force) continue;
    steps.push({
      run: async () => {
        // Safety copy of the user's edits; not restored on uninstall (the original backup is).
        if (edited) await Bun.write(backupPath(basename(path)), onDisk);
        await Bun.write(path, content);
      },
      done,
    });
  }

  const raw = await readText(target.settingsPath);
  const settings = parseSettings(raw, target.settingsPath);
  const desired = desiredKeys(config, opts.mainAgent);
  // A key the owner changed since we wrote it is a conflict like an edited agent file (uninstall's revertKey keeps it too).
  for (const [key, value] of Object.entries(desired)) {
    const rec = prior?.settings.keys[key];
    const current = getKey(settings, key);
    if (rec && !Bun.deepEquals(current, rec.written) && !Bun.deepEquals(current, value)) {
      ops.push({ path: `${target.settingsPath} (${key})`, op: "conflict" });
    }
  }

  const conflicts = ops.filter((o) => o.op === "conflict").map((o) => o.path);
  if (conflicts.length && !opts.force && !opts.dryRun) {
    throw new CliError(
      `these files exist and are not managed by claude-manager (or were edited):\n  ${conflicts.join("\n  ")}\nRe-run with --force to back them up and overwrite.`,
    );
  }

  for (const [path, rec] of Object.entries(prior?.files ?? {})) {
    if (record.files[path]) continue;
    const onDisk = await readText(path);
    const drop = (r: InstallRecord) => void delete r.files[path];
    if (onDisk === undefined) continue;
    if (sha256(onDisk) !== rec.sha256) {
      ops.push({ path, op: "keep-modified" });
      steps.push({ done: drop });
      continue;
    }
    ops.push({ path, op: rec.backup ? "restore" : "remove" });
    steps.push({
      run: async () => {
        if (rec.backup) await Bun.write(path, Bun.file(rec.backup));
        else await rm(path, { force: true });
      },
      done: drop,
    });
  }

  const before = JSON.stringify(settings);
  if (!prior && raw !== undefined) {
    const backup = backupPath(`${target.scope}-settings.json`);
    record.settings.backup = backup;
    steps.push({ run: () => Bun.write(backup, raw), done: (r) => void (r.settings.backup = backup) });
  }
  for (const [key, value] of Object.entries(desired)) {
    const priorKey = prior?.settings.keys[key];
    record.settings.keys[key] = { prev: priorKey ? priorKey.prev : getKey(settings, key), written: value };
    setKey(settings, key, value);
  }
  // Written by statusline.service.ts: carried over, so a re-apply neither loses nor rewrites it and uninstall reverts it.
  if (prior?.settings.keys.statusLine) record.settings.keys.statusLine = prior.settings.keys.statusLine;
  for (const [key, rec] of Object.entries(prior?.settings.keys ?? {})) {
    if (!record.settings.keys[key]) revertKey(settings, key, rec);
  }
  // Brain lifecycle hooks; from source without the dev opt-in they are skipped (like the policy hook) and any earlier ones removed.
  const canHook = canApplyHook();
  if (!canHook && !opts.dryRun) process.stderr.write(`claude-manager: brain lifecycle hooks skipped: ${SOURCE_HOOK_ERROR}\n`);
  const hookExec = opts.execPath ?? process.execPath;
  const lifecycle = planExtraHooks(settings, canHook ? [...lifecycleHooks(hookExec, opts.mainAgent), ...soundHooks(hookExec)] : [], prior?.hooks);
  if (lifecycle.extraHooks.length) record.hooks = lifecycle.extraHooks;
  const keysDone = (r: InstallRecord) => {
    r.settings.keys = record.settings.keys;
    r.mainAgent = record.mainAgent;
    if (record.hooks) r.hooks = record.hooks;
    else delete r.hooks;
  };
  if (JSON.stringify(settings) !== before || raw === undefined) {
    ops.push({ path: target.settingsPath, op: raw === undefined ? "create" : "update" });
    steps.push({ run: () => writeSettingsAtomic(target.settingsPath, `${JSON.stringify(settings, null, 2)}\n`), done: keysDone });
  } else {
    ops.push({ path: target.settingsPath, op: "unchanged" });
    steps.push({ done: keysDone });
  }

  if (target.scope === "user") {
    const skill = await planSkill(target.settingsPath, prior?.skill);
    ops.push(skill.op);
    record.skill = skill.record;
    steps.push({ run: skill.write, done: (r) => void (r.skill = skill.record) });
    const slash = await planSlash(target.settingsPath, prior?.slash);
    ops.push(slash.op);
    record.slash = slash.record;
    steps.push({ run: slash.write, done: (r) => void (r.slash = slash.record) });
    const bundles = await planBundles(target.settingsPath, config, roles.map((r) => r.name), prior?.bundles);
    ops.push(...bundles.ops);
    steps.push(...bundles.steps);
    if (bundles.record) record.bundles = bundles.record;
    if (!opts.dryRun) {
      for (const w of bundles.warnings) process.stderr.write(`claude-manager: ${w}\n`);
      for (const name of bundles.conflicts) process.stderr.write(`claude-manager: skill folder of "${name}" was edited by hand; the market's new files were not written (update the agent with --take to replace it)\n`);
    }
  }

  if (opts.dryRun) return ops;
  await runSteps(steps, manifest, target.settingsPath, prior ?? { ...record, mainAgent: undefined, hooks: undefined, skill: undefined, slash: undefined, files: {}, settings: { keys: {} } });
  manifest.installs[target.settingsPath] = record;
  await saveManifest(manifest);
  return ops;
}

/**
 * Runs the steps in order. On failure the manifest records exactly what was written (`base` + finished steps),
 * so files written before the failure match their sha and the next apply doesn't report them as edited by hand.
 */
async function runSteps(steps: Step[], manifest: Manifest, key: string, base: InstallRecord): Promise<void> {
  const progress = structuredClone(base);
  let wrote = false;
  try {
    for (const step of steps) {
      await step.run?.();
      wrote ||= step.run !== undefined;
      step.done(progress);
    }
  } catch (err) {
    if (manifest.installs[key] || wrote) {
      manifest.installs[key] = progress;
      await saveManifest(manifest).catch((saveErr: unknown) => {
        throw new Error(`${(err as Error).message}; recording install progress for ${key} also failed: ${(saveErr as Error).message}`, { cause: err });
      });
    }
    throw err;
  }
}

/** Re-renders every recorded install with the current config (after roles/tier changes, or a new live binary: `execPath`). */
export async function reapplyAll(config: Config, execPath?: string): Promise<InstallRecord[]> {
  const records = Object.values((await loadManifest()).installs);
  for (const rec of records) {
    const target = { scope: rec.scope, agentsDir: rec.agentsDir, settingsPath: rec.settingsPath };
    await install(target, config, { mainAgent: rec.mainAgent, execPath });
  }
  return records;
}

/**
 * Recompiles the policy hook snapshot after install/uninstall changed which agent files are managed.
 * No-op without an applied, enabled policy; a full uninstall has already dropped `manifest.policy`, so nothing is written.
 */
export async function refreshPolicySnapshot(config: Config): Promise<void> {
  const manifest = await loadManifest();
  if (manifest.policy && config.policy?.enabled) await writeJson(policySnapshotPath(), compileSnapshot(config, manifest));
}
