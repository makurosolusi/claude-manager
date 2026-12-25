import { words } from "../../lang/lang.ts";

/** The words of the Managers page's smaller parts: source badge and terminal menu, failures, other sessions, Autopilot, Needs-you and the profile. */
export const CELLS_SAY = words(
  {
    dashboardTip: "Runs on the claude-manager host: chat with it from any device, stop or resume it here.",
    terminalTip: "Started with `claude` in a terminal. Watch it here; control it in its terminal, or continue it in the dashboard.",
    open: "Open", working: "Working…", continue: "Continue in dashboard", copyResume: "Copy resume command", copyAttach: "Copy attach command",
  },
  {
    dashboardTip: "Berjalan di layanan latar aplikasi: Anda bisa chat dengannya dari perangkat mana pun, dan menghentikan atau melanjutkannya di sini.",
    terminalTip: "Dimulai dengan `claude` di terminal. Anda bisa memantaunya di sini; kendalikan dari terminalnya, atau lanjutkan di dashboard.",
    open: "Buka", working: "Memproses…", continue: "Lanjutkan di dashboard", copyResume: "Salin perintah lanjutkan", copyAttach: "Salin perintah sambung",
  },
);

export const FAILURE_SAY = words(
  { suspend: "Suspend the oldest idle one and continue", copy: "Copy to a new manager" },
  { suspend: "Tidurkan yang paling lama menganggur, lalu lanjutkan", copy: "Salin ke manager baru" },
);

export const OTHERS_SAY = words(
  { title: "Sessions outside the dashboard", stalled: (n: string, one: boolean) => `${n} ${one ? "helper" : "helpers"} stalled`, working: "Working…" },
  { title: "Sesi di luar dashboard", stalled: (n) => `${n} helper macet`, working: "Memproses…" },
);

export const AUTOPILOT_SAY = words(
  {
    help: "Brings managers back and cleans up after agents.",
    detail: "When on, managers a host restart interrupted resume on their own, one stuck in a crash loop is retried after a cool-down, and a due project reminder wakes its manager. A manager the budget paused stays paused.",
    stale: "Settings changed since this page loaded.", settings: "Manager settings",
  },
  {
    help: "Menghidupkan kembali manager dan membereskan sisa kerja agent.",
    detail: "Kalau aktif, manager yang terputus karena layanan latar aplikasi dimulai ulang akan lanjut sendiri, yang terus-menerus gagal dicoba lagi setelah jeda, dan pengingat proyek yang jatuh tempo membangunkan manager-nya. Manager yang dijeda karena anggaran tetap dijeda.",
    stale: "Pengaturan sudah berubah sejak halaman ini dibuka.", settings: "Pengaturan manager",
  },
);

export const NEEDS_SAY = words(
  { policy: "Policy", title: "Answer here", open: "Open", kind: { approval: "approval", policy: "policy", manager: "manager" } },
  { policy: "Aturan", title: "Jawab di sini", open: "Buka", kind: { approval: "persetujuan", policy: "aturan", manager: "manager" } },
);

export const PROFILE_SAY = words(
  {
    back: "Agents", readOnly: "Read-only: its rules and team live on the division page.", open: (name: string) => `Open ${name}`,
    handOff: (who: string) => `Who ${who} can hand work to`, noTeam: "No one on the team yet", addAgents: "Add agents on the division page.",
    running: "Running managers", notRunning: (who: string) => `${who} is not running`, startOne: (team: string) => `Start a manager in ${team} to give it work.`,
    goodFor: "Good for", rules: "Division rules",
  },
  {
    back: "Agents", readOnly: "Hanya bisa dilihat: aturan dan timnya diatur di halaman division.", open: (name) => `Buka ${name}`,
    handOff: (who) => `Kepada siapa ${who} bisa membagi pekerjaan`, noTeam: "Belum ada anggota tim", addAgents: "Tambahkan agent di halaman division.",
    running: "Manager yang berjalan", notRunning: (who) => `${who} sedang tidak berjalan`, startOne: (team) => `Mulai manager di ${team} untuk memberinya pekerjaan.`,
    goodFor: "Cocok untuk", rules: "Aturan division",
  },
);
