import { words } from "../../lang/lang.ts";

/** The words of a conversation with another machine (nodes.thread). The messages themselves are shown as they came. */
export const THREAD_SAY = words(
  {
    less: "Show less", more: (lines: number) => `Show more (over ${lines} lines)`, you: "You", thisLaptop: "this laptop", from: (name: string) => `from ${name}`,
    withName: (name: string) => `Conversation with ${name}`, conversation: "Conversation", load: "load the conversation", loadOlder: "load earlier messages",
    loading: "Loading the conversation…", none: "No conversations yet. Reports are listed above.", loadingOlder: "Loading…", earlier: "Show earlier messages",
  },
  {
    less: "Ringkas", more: (lines) => `Tampilkan semua (lebih dari ${lines} baris)`, you: "Anda", thisLaptop: "laptop ini", from: (name) => `dari ${name}`,
    withName: (name) => `Percakapan dengan ${name}`, conversation: "Percakapan", load: "memuat percakapan", loadOlder: "memuat pesan sebelumnya",
    loading: "Memuat percakapan…", none: "Belum ada percakapan. Report ada di atas.", loadingOlder: "Memuat…", earlier: "Tampilkan pesan sebelumnya",
  },
);
