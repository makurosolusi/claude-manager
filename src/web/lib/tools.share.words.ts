import type { ShareAct } from "../../tools/tools.types.ts";
import type { ToolboxReach } from "../../toolbox/store.types.ts";
import { fmtInt } from "@/lib/format.ts";
import { words } from "../../lang/lang.ts";

/** The words for letting every project use a tool: the "Needs you" card and the tool's page. */
export const SHARE_SAY = words(
  {
    block: "Sharing", ask: (id: string) => `Let every project use ${id}?`, version: (n: number) => `Version ${fmtInt(n)}`,
    yes: "Yes, share", no: "No, keep it in its project", stop: "Stop sharing", anyway: "Let every project use it", busy: "Saving…",
    every: (n: number) => `Every project may use version ${fmtInt(n)}.`, stays: "Stays in its project, as you chose.",
    staysVersion: (n: number) => `Version ${fmtInt(n)} stays in its project, as you chose.`, paused: "You allowed sharing. It is paused until its tests pass again.",
    madeIn: (project: string) => `Made in ${project}`, later: "You are asked after its tests and review.",
    passed: "Tests passed; another agent checked it.", sendsSites: "What it reads could be sent to those sites.", sendsAny: "What it reads could be sent there.",
    anySite: "Goes online, to any site.",
    approved: (id: string) => `Every project may use ${id}`, refused: (id: string) => `${id} stays in its project`,
    notDone: { approve: "It was not shared", refuse: "Your answer was not saved", withdraw: "Sharing was not stopped", unanswer: "Your answer was not taken back" } as Record<ShareAct["action"], string>,
    hostDown: {
      approve: "It was not shared, because the app's background service is stopped.",
      refuse: "Your answer was not saved, because the app's background service is stopped.",
      withdraw: "Sharing was not stopped, because the app's background service is stopped.",
      unanswer: "Your answer was not taken back, because the app's background service is stopped.",
    } as Record<ShareAct["action"], string>,
    noAnswer: { approve: "Sharing did not work. Try again.", refuse: "Saving your answer did not work. Try again.", withdraw: "Stopping did not work. Try again.", unanswer: "Taking back your answer did not work. Try again." } as Record<ShareAct["action"], string>,
  },
  {
    block: "Berbagi", ask: (id) => `Izinkan semua proyek memakai ${id}?`, version: (n) => `Versi ${fmtInt(n)}`,
    yes: "Ya, izinkan", no: "Tidak, cukup di proyeknya", stop: "Berhenti berbagi", anyway: "Izinkan semua proyek", busy: "Menyimpan…",
    every: (n) => `Semua proyek boleh memakai versi ${fmtInt(n)}.`, stays: "Tetap di proyeknya, sesuai pilihan Anda.",
    staysVersion: (n) => `Versi ${fmtInt(n)} tetap di proyeknya, sesuai pilihan Anda.`, paused: "Anda mengizinkan berbagi. Dijeda sampai ujinya lolos lagi.",
    madeIn: (project) => `Dibuat di proyek ${project}`, later: "Anda ditanya setelah tool ini diuji dan ditinjau.",
    passed: "Ujinya lolos dan agent lain sudah memeriksanya.", sendsSites: "Isi file yang dibacanya bisa ikut terkirim ke situs-situs itu.", sendsAny: "Isi file yang dibacanya bisa ikut terkirim ke sana.",
    anySite: "Terhubung ke internet, ke situs mana pun.",
    approved: (id) => `Semua proyek boleh memakai ${id}`, refused: (id) => `${id} tetap di proyeknya`,
    notDone: { approve: "Belum dibagikan", refuse: "Jawaban Anda belum tersimpan", withdraw: "Berbagi belum dihentikan", unanswer: "Jawaban Anda belum ditarik" },
    hostDown: {
      approve: "Belum dibagikan karena layanan latar aplikasi sedang berhenti.",
      refuse: "Jawaban Anda belum tersimpan karena layanan latar aplikasi sedang berhenti.",
      withdraw: "Berbagi belum dihentikan karena layanan latar aplikasi sedang berhenti.",
      unanswer: "Jawaban Anda belum ditarik karena layanan latar aplikasi sedang berhenti.",
    },
    noAnswer: { approve: "Belum berhasil dibagikan. Coba lagi.", refuse: "Jawaban Anda belum berhasil disimpan. Coba lagi.", withdraw: "Belum berhasil dihentikan. Coba lagi.", unanswer: "Jawaban Anda belum berhasil ditarik. Coba lagi." },
  },
);

/** What a tool may reach. Here and not with the Tools page's words: "Needs you" says it too, on the opening page. */
export const REACH_SAY = words(
  {
    project: { none: "No project files.", read: "It reads the project's files.", change: "It reads and changes the project's files." },
    hosts: (hosts: string) => `Sends to these sites only: ${hosts}.`, noNetwork: "No internet.", secrets: (names: string) => `Asks for secret values: ${names}.`,
  },
  {
    project: { none: "Tidak menyentuh file proyek.", read: "Membaca file proyek.", change: "Membaca dan mengubah file proyek." },
    hosts: (hosts) => `Mengirim hanya ke situs ini: ${hosts}.`, noNetwork: "Tanpa internet.", secrets: (names) => `Meminta nilai rahasia: ${names}.`,
  },
);

/** Where a tool can send to, in plain words. */
export function reachNet({ network, hosts }: Pick<ToolboxReach, "network" | "hosts">): string {
  if (!network) return REACH_SAY().noNetwork;
  return hosts.length ? REACH_SAY().hosts(hosts.join(", ")) : SHARE_SAY().anySite;
}

/** What he should know before a yes: what it may reach, what that reach makes possible, and who checked it. */
export function shareLines(may: ToolboxReach): string[] {
  const t = SHARE_SAY();
  const reach = [REACH_SAY().project[may.project], reachNet(may), may.secrets.length ? REACH_SAY().secrets(may.secrets.join(", ")) : ""];
  const sends = may.network && may.project !== "none" ? [may.hosts.length ? t.sendsSites : t.sendsAny] : [];
  return [reach.filter(Boolean).join(" "), ...sends, t.passed];
}
