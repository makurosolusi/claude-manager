import type { Capability, Decision, PolicyMatrix, Protect } from "../../policy/policy.types.ts";
import { CAPABILITIES, DECISIONS } from "../../policy/policy.presets.ts";
import type { AuditRow, PolicyRow } from "../../server/policy.types.ts";
import { botName, managerPersona } from "./bot.persona.ts";
import { browserStepSentence } from "./browser.labels.ts";
import { type Lang, words } from "../../lang/lang.ts";

/** English UI words for the stored decisions; `deny` shows as "Block". Shown text reads `DECISION_LABEL`. */
export const DECISION_EN: Record<Decision, string> = { allow: "Allow", ask: "Ask", deny: "Block", default: "Default" };
/** Infinitive after "Manager let coder …". */
export const CAP_VERB: Record<Capability, string> = {
  read: "read files", edit: "edit files", test: "run tests", shell: "run shell commands", web: "use the web", agents: "start agents", git: "use git",
  push: "push", mcp: "use MCP tools", secrets: "use secret files", control: "change the protection", delete: "delete folders",
};

const same = (text: string): [done: string, base: string] => [text, text];
const SAY = words(
  {
    cap: {
      read: "Read files", edit: "Edit files", test: "Run tests", shell: "Run shell commands", web: "Use the web", agents: "Start agents", git: "Use git (local)",
      push: "Push and publish", mcp: "Use MCP tools", secrets: "Secrets (.env, keys)", control: "Change this protection", delete: "Delete folders",
    } satisfies Record<Capability, string>,
    verb: CAP_VERB,
    decision: DECISION_EN,
    /** Title and one sentence per protection mode. */
    protect: {
      off: ["Off", "Nothing is asked or blocked; you see what happened below."],
      ask: ["Ask me", "You are asked before a push or release, a folder delete, a secret file, or a change to this protection."],
      manager: ["Let the manager decide", "A helper needs its manager's OK for those; your own session asks you."],
    } satisfies Record<Protect, [title: string, text: string]>,
    saved: (title: string, undone: boolean) => `${undone ? "Undone" : "Done"} · Protection: ${title}`,
    past: { push: "pushed or published", delete: "deleted a folder", secrets: "used a secret file" },
    session: "Your session", otherAgent: "Any other agent", anAgent: "An agent", aManager: "A manager",
    /** [done, tried] per change a manager makes through claude-manager (`manager-change:<op id>`). Ops not listed read "made a change (<area>)". */
    change: {
      "managers.start": ["started a manager", "start a manager"], "managers.stop": ["stopped a manager", "stop a manager"],
      "managers.resume": ["resumed a manager", "resume a manager"], "managers.continue": ["continued a session as a manager", "continue a session as a manager"],
      "managers.message": ["sent a manager a message", "send a manager a message"], "managers.interrupt": ["interrupted a manager", "interrupt a manager"],
      "managers.rename": ["renamed a manager", "rename a manager"], "managers.forget": ["removed a manager from the list", "remove a manager from the list"],
      "managers.dismiss": ["dismissed a manager's card", "dismiss a manager's card"], "managers.division": ["moved a manager to another division", "move a manager to another division"],
      "managers.mode": ["changed a manager's mode", "change a manager's mode"], "managers.model": ["changed a manager's model", "change a manager's model"], "managers.effort": ["changed how hard a manager thinks", "change how hard a manager thinks"],
      "managers.default": ["changed the default manager", "change the default manager"], "managers.self-work": ["changed whether a manager works by itself", "change whether a manager works by itself"],
      "managers.checkpoint": ["saved a manager checkpoint", "save a manager checkpoint"], "managers.host-start": ["started the host", "start the host"],
      "agents.create": ["created an agent", "create an agent"], "agents.edit": ["edited an agent", "edit an agent"], "agents.delete": ["deleted an agent", "delete an agent"],
      "agents.enable": ["turned an agent on", "turn an agent on"], "agents.disable": ["turned an agent off", "turn an agent off"],
      "budget.set": ["changed the daily budget", "change the daily budget"], "budget.add": ["added to today's budget", "add to today's budget"],
      "tiers.set": ["changed which model a tier uses", "change which model a tier uses"],
      "policy.delegation": ["changed what managers may allow", "change what managers may allow"], "policy.revoke-all": ["took back every grant", "take back every grant"],
      "workers.stop-all": ["stopped every helper", "stop every helper"], "machine.kill": ["stopped a process", "stop a process"], "machine.trash": ["moved files to the trash", "move files to the trash"],
      "service.install": ["installed the background service", "install the background service"], "service.restart": ["restarted the background service", "restart the background service"],
    } satisfies Record<string, [done: string, base: string]>,
    couldNot: (what: string) => `could not ${what}`,
    setting: (key: string) => `changed the setting ${key}`, noSetting: (key: string) => `could not change the setting ${key}`,
    area: (area: string) => `made a change (${area})`, noArea: (area: string) => `could not make a change (${area})`,
    twoWriters: "A session was opened twice; both write the same conversation",
    drained: (who: string) => `${who} was stopped, as you asked`,
    goOn: "go on",
    did: (who: string, verb: string) => `${who} did: ${verb}`,
    askedTo: (who: string, verb: string) => `${who} asked you to ${verb}`,
    toManager: (who: string, verb: string) => `${who} was sent to its manager to ${verb}`,
    notAllowed: (who: string, verb: string) => `${who} was not allowed to ${verb}`,
    allowed: (who: string, verb: string, ordered: boolean) => `${who} was allowed to ${verb}${ordered ? " by your order" : ""}`,
    sentBack: (who: string) => `${who} was sent back to work`,
  },
  {
    cap: {
      read: "Membaca file", edit: "Mengubah file", test: "Menjalankan tes", shell: "Menjalankan perintah shell", web: "Memakai web", agents: "Memulai agent", git: "Memakai git (lokal)",
      push: "Push dan publish", mcp: "Memakai tool MCP", secrets: "File rahasia (.env, kunci)", control: "Mengubah perlindungan ini", delete: "Menghapus folder",
    },
    decision: { allow: "Izinkan", ask: "Tanya", deny: "Blokir", default: "Bawaan" },
    protect: {
      off: ["Mati", "Tidak ada yang ditanyakan atau diblokir; apa yang terjadi terlihat di bawah."],
      ask: ["Tanya saya", "Anda ditanya sebelum push atau rilis, menghapus folder, file rahasia, atau perubahan perlindungan ini."],
      manager: ["Biarkan manager memutuskan", "Helper perlu persetujuan managernya untuk itu; sesi Anda sendiri bertanya kepada Anda."],
    },
    saved: (title, undone) => `${undone ? "Dibatalkan" : "Selesai"} · Protection: ${title}`,
    verb: {
      read: "membaca file", edit: "mengubah file", test: "menjalankan tes", shell: "menjalankan perintah shell", web: "memakai web", agents: "memulai agent", git: "memakai git",
      push: "melakukan push", mcp: "memakai tool MCP", secrets: "memakai file rahasia", control: "mengubah perlindungan", delete: "menghapus folder",
    },
    past: { push: "melakukan push atau publish", delete: "menghapus folder", secrets: "memakai file rahasia" },
    session: "Sesi Anda", otherAgent: "Agent lain mana pun", anAgent: "Sebuah agent", aManager: "Seorang manager",
    change: {
      "managers.start": same("memulai manager"), "managers.stop": same("menghentikan manager"),
      "managers.resume": same("melanjutkan manager"), "managers.continue": same("melanjutkan sesi sebagai manager"),
      "managers.message": same("mengirim pesan ke manager"), "managers.interrupt": same("menyela manager"),
      "managers.rename": same("mengganti nama manager"), "managers.forget": same("mengeluarkan manager dari list"),
      "managers.dismiss": same("menutup kartu manager"), "managers.division": same("memindahkan manager ke divisi lain"),
      "managers.mode": same("mengubah mode manager"), "managers.model": same("mengubah model manager"), "managers.effort": same("mengubah tingkat berpikir manager"),
      "managers.default": same("mengubah manager bawaan"), "managers.self-work": same("mengubah apakah manager bekerja sendiri"),
      "managers.checkpoint": same("menyimpan checkpoint manager"), "managers.host-start": same("menyalakan host"),
      "agents.create": same("membuat agent"), "agents.edit": same("mengubah agent"), "agents.delete": same("menghapus agent"),
      "agents.enable": same("menyalakan agent"), "agents.disable": same("mematikan agent"),
      "budget.set": same("mengubah anggaran harian"), "budget.add": same("menambah anggaran hari ini"),
      "tiers.set": same("mengubah model yang dipakai sebuah tingkat"),
      "policy.delegation": same("mengubah apa yang boleh diizinkan manager"), "policy.revoke-all": same("mencabut semua izin"),
      "workers.stop-all": same("menghentikan semua helper"), "machine.kill": same("menghentikan sebuah proses"), "machine.trash": same("memindahkan file ke tempat sampah"),
      "service.install": same("memasang layanan latar"), "service.restart": same("memulai ulang layanan latar"),
    },
    couldNot: (what) => `gagal ${what}`,
    setting: (key) => `mengubah pengaturan ${key}`, noSetting: (key) => `gagal mengubah pengaturan ${key}`,
    area: (area) => `membuat perubahan (${area})`, noArea: (area) => `gagal membuat perubahan (${area})`,
    twoWriters: "Satu sesi dibuka dua kali; keduanya menulis percakapan yang sama",
    drained: (who) => `${who} dihentikan, seperti yang Anda minta`,
    goOn: "melanjutkan",
    did: (who, verb) => `${who} telah ${verb}`,
    askedTo: (who, verb) => `${who} meminta izin Anda untuk ${verb}`,
    toManager: (who, verb) => `${who} diarahkan ke managernya untuk ${verb}`,
    notAllowed: (who, verb) => `${who} tidak diizinkan ${verb}`,
    allowed: (who, verb, ordered) => `${who} diizinkan ${verb}${ordered ? " atas perintah Anda" : ""}`,
    sentBack: (who) => `${who} disuruh melanjutkan kerja`,
  },
);

/** A record whose values are read in the language of the moment, not at load. */
const live = <K extends string, V>(keys: readonly K[], get: (key: K) => V): Record<K, V> =>
  Object.defineProperties({}, Object.fromEntries(keys.map((k) => [k, { enumerable: true, get: () => get(k) }]))) as Record<K, V>;

/** Plain name of each capability. */
export const CAP_PLAIN = live(CAPABILITIES, (c) => SAY().cap[c]);
/** UI word of each stored decision. */
export const DECISION_LABEL = live(DECISIONS, (d) => SAY().decision[d]);
/** `CAP_VERB` in the language of the moment. */
export const capVerb = (cap: Capability): string => SAY().verb[cap];

export const PROTECT_MODES: readonly Protect[] = ["off", "ask", "manager"];
/** Title and one sentence per mode. */
export const PROTECT_TEXT = live(PROTECT_MODES, (m) => SAY().protect[m]);
export const modeSaved = (mode: Protect, undone: boolean): string => SAY().saved(PROTECT_TEXT[mode][0], undone);

export interface HandCell { row: string; cap: Capability; decision: Decision }
/** The cells the owner set by hand, in row and capability order. */
export const handSet = (rows: readonly PolicyRow[]): HandCell[] =>
  rows.flatMap((r) => CAPABILITIES.filter((c) => r.cells[c].source === "override").map((cap) => ({ row: r.row, cap, decision: r.cells[cap].decision })));
/** `overrides` with one cell set, or removed (null). */
export function withCell(overrides: PolicyMatrix, row: string, cap: Capability, decision: Decision | null): PolicyMatrix {
  const { [cap]: _old, ...rest } = overrides[row] ?? {};
  const { [row]: _row, ...others } = overrides;
  const cells = decision ? { ...rest, [cap]: decision } : rest;
  return Object.keys(cells).length ? { ...others, [row]: cells } : others;
}
/** "main" and "unknown" as the owner knows them. */
export const agentLabel = (row: string, lang?: Lang): string => (row === "main" ? SAY(lang).session : row === "unknown" ? SAY(lang).otherAgent : row);

/** A manager's change in plain words: "started a manager", "changed the setting dashboardHost", or "made a change (brain)". */
export function changeWords(op: string, failed = false): string {
  const t = SAY();
  const known = (t.change as Readonly<Record<string, readonly [done: string, base: string]>>)[op];
  if (known) return failed ? t.couldNot(known[1]) : known[0];
  const setting = /^config\.(.+)$/.exec(op)?.[1];
  if (setting) return failed ? t.noSetting(setting) : t.setting(setting);
  const area = op.split(".")[0] || op;
  return failed ? t.noArea(area) : t.area(area);
}

/** Who did it in a sentence: the persona nickname ("Cody"), "Your session" for main, "An agent" when unknown. */
const whoName = (role: string): string => (role === "unknown" ? SAY().anAgent : role === "main" ? agentLabel(role) : botName(role));

/** Who made a manager change: "Max (frontend manager)" when the row names its agent, else "A manager" (rows before this was recorded). */
export function changeWho(agent: string | undefined): string {
  if (!agent) return SAY().aManager;
  const m = managerPersona(agent);
  return `${m.nickname} (${m.title})`;
}

/** What one recorded row says, as a sentence without its time. */
export function noticeText(r: Pick<AuditRow, "role" | "cap" | "decision" | "rule"> & { detail?: AuditRow["detail"] }): string {
  const step = browserStepSentence(r);
  if (step !== null) return step;
  const who = whoName(r.role);
  if (r.rule.startsWith("manager-change:")) return `${changeWho(r.detail?.agent)} ${changeWords(r.rule.slice("manager-change:".length), r.decision === "error")}`;
  const t = SAY();
  if (r.rule === "notice:two-writers") return t.twoWriters;
  if (r.rule === "worker:drain") return t.drained(who);
  const cap = r.cap && Object.hasOwn(CAP_VERB, r.cap) ? (r.cap as Capability) : null;
  const verb = cap ? t.verb[cap] : t.goOn;
  switch (r.decision) {
    case "notice": {
      const past = (t.past as Partial<Record<Capability, string>>)[cap as Capability];
      return past ? `${who} ${past}` : t.did(who, verb);
    }
    case "ask": return t.askedTo(who, verb);
    case "deny": return r.rule.startsWith("to-manager:") ? t.toManager(who, verb) : t.notAllowed(who, verb);
    case "allow": return t.allowed(who, verb, r.rule.startsWith("order") || r.rule === "owner-order");
    case "block": return t.sentBack(who);
    default: return `${who}: ${r.rule}`;
  }
}
