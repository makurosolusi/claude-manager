import { words } from "../../lang/lang.ts";

/** The words of the Work overview tab. */
export const WORK_SAY = words(
  {
    title: "Work overview", description: "What each manager is doing now, on this machine and on your remotes.",
    loadFailed: (why: string) => `Could not read the managers: ${why}`, loading: "Loading…", none: "No managers are running.",
    thisMachine: "This machine", machine: "Machine", manager: "Manager", step: "Step", done: "Done", stalled: "Stalled", stalledBadge: "stalled", debt: "Debt", card: "Card",
    debtHelp: "Work left open: reports nobody checked, work not pushed or released, skipped checks, TODOs left and questions waiting on you.",
  },
  {
    title: "Ringkasan kerja", description: "Yang sedang dikerjakan tiap manager, di mesin ini dan di mesin lain Anda.",
    loadFailed: (why) => `Daftar manager belum bisa dibaca: ${why}`, loading: "Memuat…", none: "Tidak ada manager yang berjalan.",
    thisMachine: "Mesin ini", machine: "Mesin", manager: "Manager", step: "Langkah", done: "Selesai", stalled: "Macet", stalledBadge: "macet", debt: "Sisa kerja", card: "Kartu",
    debtHelp: "Pekerjaan yang belum tuntas: laporan yang belum diperiksa, pekerjaan yang belum dikirim atau dirilis, pemeriksaan yang dilewati, TODO yang tersisa, dan pertanyaan yang menunggu Anda.",
  },
);
