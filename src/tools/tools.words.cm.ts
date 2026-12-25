import { entryOf } from "./tools.entry.ts";

const t = entryOf("cm", "mcp__cm__");

/** claude-manager's own tools: rules, team, memory, reminders, tasks and requests. */
export const CM_WORDS = [
  t("approve", "protection", ["reads"], "Puts a permission question before you and passes your answer back.", "Menampilkan pertanyaan izin kepada Anda lalu meneruskan jawaban Anda."),
  t("request_policy_change", "protection", ["changes"], "Asks you to change a protection rule. Nothing changes until you decide.", "Meminta Anda mengubah aturan perlindungan. Tidak ada yang berubah sebelum Anda memutuskan."),
  t("list_workers", "team", ["reads"], "Shows the helper types and what each may do.", "Menampilkan jenis pembantu dan apa yang boleh dilakukan masing-masing."),
  t("grant_worker", "protection", ["changes"], "Lets a helper type do something extra for a limited time.", "Mengizinkan suatu jenis pembantu melakukan hal tambahan untuk waktu terbatas."),
  t("record_decision", "memory", ["changes"], "Writes down a choice that was made and why, so it can be checked later.", "Mencatat keputusan yang diambil beserta alasannya agar bisa diperiksa nanti."),
  t("revoke_grant", "protection", ["changes"], "Takes back an extra permission given to a helper type.", "Mencabut izin tambahan yang pernah diberikan kepada jenis pembantu."),
  t("list_grants", "protection", ["reads"], "Shows the extra permissions that are active for helpers.", "Menampilkan izin tambahan yang sedang berlaku untuk pembantu."),
  t("status", "other", ["reads"], "Shows how the assistant and its protection are set up right now.", "Menampilkan bagaimana asisten dan perlindungannya disetel saat ini."),
  t("chat_recall", "chat", ["reads"], "Searches what you and the assistant said earlier in this chat.", "Mencari ucapan Anda dan asisten sebelumnya dalam obrolan ini."),

  t("brain_list", "memory", ["reads"], "Shows the notes the assistant keeps about your projects.", "Menampilkan catatan yang disimpan asisten tentang proyek Anda."),
  t("brain_search", "memory", ["reads"], "Searches the saved notes.", "Mencari di dalam catatan tersimpan."),
  t("brain_recall", "memory", ["reads"], "Reads notes saved while working on another of your projects.", "Membaca catatan yang disimpan saat mengerjakan proyek Anda yang lain."),
  t("brain_add", "memory", ["changes"], "Saves a new note. A note meant for all projects waits for your approval.", "Menyimpan catatan baru. Catatan untuk semua proyek menunggu persetujuan Anda."),
  t("brain_edit", "memory", ["changes"], "Rewrites a saved note.", "Menulis ulang catatan yang sudah tersimpan."),
  t("brain_remove", "memory", ["changes", "permanent"], "Removes a saved note. Some removed notes cannot be brought back.", "Menghapus catatan tersimpan. Sebagian catatan yang dihapus tidak bisa dikembalikan."),

  t("remind_add", "schedule", ["changes"], "Creates a reminder for a later time.", "Membuat pengingat untuk waktu nanti."),
  t("remind_list", "schedule", ["reads"], "Shows the reminders.", "Menampilkan daftar pengingat."),
  t("remind_done", "schedule", ["changes"], "Marks a reminder as finished.", "Menandai pengingat sebagai selesai."),
  t("remind_remove", "schedule", ["changes"], "Deletes a reminder the assistant made itself.", "Menghapus pengingat yang dibuat asisten sendiri."),
  t("remind_edit", "schedule", ["changes"], "Changes the text or time of a reminder.", "Mengubah isi atau waktu pengingat."),
  t("remind_snooze", "schedule", ["changes"], "Puts a reminder off until later.", "Menunda pengingat ke waktu lain."),
  t("remind_history", "schedule", ["reads"], "Shows what happened to reminders in the past.", "Menampilkan riwayat yang terjadi pada pengingat."),

  t("job_report", "tasks", ["changes"], "Updates the progress shown to you for a piece of work.", "Memperbarui kemajuan suatu pekerjaan yang ditampilkan kepada Anda."),
  t("job_list", "tasks", ["reads"], "Shows the pieces of work and how far along they are.", "Menampilkan daftar pekerjaan dan sudah sejauh mana."),
  t("tasks_close", "tasks", ["changes"], "Marks a task as finished or dropped. You can open it again.", "Menandai tugas sebagai selesai atau batal. Anda bisa membukanya lagi."),
  t("requests_pending", "protection", ["reads"], "Shows requests that are still waiting for a decision.", "Menampilkan permintaan yang masih menunggu keputusan."),
  t("request_decide", "protection", ["changes"], "Answers a waiting request from a helper or another assistant, where it is allowed to.", "Menjawab permintaan yang menunggu dari pembantu atau asisten lain, sejauh diizinkan."),
  t("request_file", "chat", ["changes"], "Asks you to send it a file it needs.", "Meminta Anda mengirimkan file yang dibutuhkannya."),
  t("owner_question", "chat", ["changes", "sends"], "Puts a question before you and keeps track of it; it may also reach your phone.", "Mengajukan pertanyaan kepada Anda dan melacaknya; bisa juga sampai ke ponsel Anda."),
];
