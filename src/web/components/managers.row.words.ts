import { words } from "../../lang/lang.ts";

/** The words of one manager's menu, dialogs and side panel. */
export const MENU_SAY = words(
  { actions: "Manager actions", more: (name: string) => `More actions for ${name}`, unnamed: "manager" },
  { actions: "Tindakan untuk manager", more: (name) => `Tindakan lain untuk ${name}`, unnamed: "manager" },
);

export const DIALOG_SAY = words(
  {
    close: "Close", name: "Name", nameHint: (max: number) => `1 to ${max} characters. Shown in place of the project folder.`,
    useProject: "Use project name", cancel: "Cancel", save: "Save name", rename: "Rename manager",
  },
  {
    close: "Tutup", name: "Nama", nameHint: (max) => `1 sampai ${max} karakter. Tampil menggantikan nama folder proyek.`,
    useProject: "Pakai nama proyek", cancel: "Tidak jadi", save: "Simpan nama", rename: "Ganti nama manager",
  },
);

export const PEEK_SAY = words(
  {
    manager: "Manager", workingNow: "Working now", noHelpers: (who: string) => `No helpers right now. ${who} hands work out when you ask for something.`,
    team: "Team", teamLabel: (name: string | null) => `${name ?? "Default"} team`, seeTeam: "See the team", project: "Project", costToday: "Cost today",
    lastActivity: "Last activity", openWorkspace: "Open in Workspace", open: (who: string) => `Open ${who}`,
  },
  {
    manager: "Manager", workingNow: "Sedang bekerja", noHelpers: (who) => `Belum ada helper. ${who} membagi pekerjaan saat Anda meminta sesuatu.`,
    team: "Tim", teamLabel: (name) => (name === null ? "Tim bawaan" : `Tim ${name}`), seeTeam: "Lihat tim", project: "Proyek", costToday: "Biaya hari ini",
    lastActivity: "Aktivitas terakhir", openWorkspace: "Buka di Workspace", open: (who) => `Buka ${who}`,
  },
);
