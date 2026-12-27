import type { ShareAct } from "../../tools/tools.types.ts";
import type { ToolboxReach } from "../../toolbox/store.types.ts";
import { fmtInt } from "@/lib/format.ts";
import { BOX_SAY } from "@/lib/tools.toolbox.words.ts";
import { words } from "../../lang/lang.ts";

/** The words for letting every project use a tool: the "Needs you" card and the tool's page. */
export const SHARE_SAY = words(
  {
    block: "Sharing", ask: (id: string) => `Let every project use ${id}?`, version: (n: number) => `Version ${fmtInt(n)}`,
    yes: "Yes, share", no: "No, keep it in its project", stop: "Stop sharing", anyway: "Share it after all", busy: "Saving…",
    every: (n: number) => `Every project may use version ${fmtInt(n)}.`, stays: "Stays in its project, as you chose.",
    staysVersion: (n: number) => `Version ${fmtInt(n)} stays in its project, as you chose.`, later: "You are asked after its tests and review.",
    passed: "Tests passed; another agent checked it.", sendsRead: "It could send there what it reads.",
    anySite: "Goes online, to any site.", sites: (first: string, more: number) => (more ? `${first} and ${fmtInt(more)} more` : first),
    approved: (id: string) => `Every project may use ${id}`, refused: (id: string) => `${id} stays in its project`,
    notDone: { approve: "It was not shared", refuse: "Your answer was not saved", withdraw: "Sharing was not stopped" } as Record<ShareAct["action"], string>,
    hostDown: {
      approve: "It was not shared, because the app's background service is stopped.",
      refuse: "Your answer was not saved, because the app's background service is stopped.",
      withdraw: "Sharing was not stopped, because the app's background service is stopped.",
    } as Record<ShareAct["action"], string>,
    noAnswer: { approve: "Sharing did not work. Try again.", refuse: "Saving your answer did not work. Try again.", withdraw: "Stopping did not work. Try again." } as Record<ShareAct["action"], string>,
  },
  {
    block: "Berbagi", ask: (id) => `Izinkan semua proyek memakai ${id}?`, version: (n) => `Versi ${fmtInt(n)}`,
    yes: "Ya, izinkan", no: "Tidak, cukup di proyeknya", stop: "Berhenti berbagi", anyway: "Bagikan juga", busy: "Menyimpan…",
    every: (n) => `Semua proyek boleh memakai versi ${fmtInt(n)}.`, stays: "Tetap di proyeknya, sesuai pilihan Anda.",
    staysVersion: (n) => `Versi ${fmtInt(n)} tetap di proyeknya, sesuai pilihan Anda.`, later: "Anda ditanya setelah tool ini diuji dan ditinjau.",
    passed: "Ujinya lolos dan agent lain sudah memeriksanya.", sendsRead: "Alat ini bisa mengirim ke sana apa yang dibacanya.",
    anySite: "Terhubung ke internet, ke situs mana pun.", sites: (first, more) => (more ? `${first} dan ${fmtInt(more)} lainnya` : first),
    approved: (id) => `Semua proyek boleh memakai ${id}`, refused: (id) => `${id} tetap di proyeknya`,
    notDone: { approve: "Belum dibagikan", refuse: "Jawaban Anda belum tersimpan", withdraw: "Berbagi belum dihentikan" },
    hostDown: {
      approve: "Belum dibagikan karena layanan latar aplikasi sedang berhenti.",
      refuse: "Jawaban Anda belum tersimpan karena layanan latar aplikasi sedang berhenti.",
      withdraw: "Berbagi belum dihentikan karena layanan latar aplikasi sedang berhenti.",
    },
    noAnswer: { approve: "Belum berhasil dibagikan. Coba lagi.", refuse: "Jawaban Anda belum berhasil disimpan. Coba lagi.", withdraw: "Belum berhasil dihentikan. Coba lagi." },
  },
);

/** Where a tool can send to, in plain words; at most `max` sites by name. */
export function reachNet({ network, hosts }: Pick<ToolboxReach, "network" | "hosts">, max = Infinity): string {
  if (!network) return BOX_SAY().noNetwork;
  if (!hosts.length) return SHARE_SAY().anySite;
  return BOX_SAY().hosts(SHARE_SAY().sites(hosts.slice(0, max).join(", "), Math.max(0, hosts.length - max)));
}

/** What he should know before a yes: what it may reach, who checked it, and what that reach makes possible. */
export function shareLines(may: ToolboxReach, maxSites?: number): string[] {
  const t = SHARE_SAY();
  const reach = [BOX_SAY().project[may.project], reachNet(may, maxSites), may.secrets.length ? BOX_SAY().secrets(may.secrets.join(", ")) : ""];
  return [reach.filter(Boolean).join(" "), t.passed, ...(may.network && may.project !== "none" ? [t.sendsRead] : [])];
}
