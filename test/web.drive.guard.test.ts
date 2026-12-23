import { expect, test } from "bun:test";
import { SETTINGS } from "../src/control/config.settings.ts";
import { OWNER_ONLY_KEYS, ownerRoute, ownerSettingRow, refusal, type GuardNode, typeRefusal } from "../src/web/lib/drive.guard.ts";

const btn = (more: Partial<GuardNode> = {}): GuardNode => ({ tag: "BUTTON", ...more });
const page: GuardNode = { tag: "MAIN" };

test("OWNER_ONLY_KEYS is exactly the SETTINGS entries marked ownerOnly", () => {
  const fromSource = SETTINGS.filter((s) => s.ownerOnly).map((s) => s.key).sort();
  expect([...OWNER_ONLY_KEYS].sort()).toEqual(fromSource);
});

test("a plain button on an ordinary page is allowed", () => {
  expect(refusal({ route: "/settings/voice", name: "Test everything", chain: [btn(), page] })).toBeNull();
});

test("owner pages and their sub-pages are refused, look-alike paths are not", () => {
  for (const route of ["/settings/protection", "/settings/budget", "/managers/needs-you", "/inbox", "/inbox/abc", "/machine", "/nodes"]) {
    expect(refusal({ route, name: "Open", chain: [btn()] })).not.toBeNull();
  }
  expect(ownerRoute("/inboxx")).toBe(false);
  expect(ownerRoute("/settings/voice")).toBe(false);
});

test("alertdialog, data-drive=owner, destructive variant and password fields are refused", () => {
  const r = (chain: GuardNode[]) => refusal({ route: "/", name: "OK", chain });
  expect(r([btn(), { tag: "DIV", role: "alertdialog" }])).toContain("confirmation");
  expect(r([btn(), { tag: "SECTION", drive: "owner" }])).toContain("owner");
  expect(r([btn({ variant: "destructive" })])).toContain("destructive");
  expect(r([{ tag: "INPUT", type: "password" }])).toContain("password");
  expect(r([btn({ variant: "outline" }), { tag: "DIV", role: "dialog" }])).toBeNull();
});

test("risky names are refused", () => {
  for (const name of ["Delete chat", "Revoke", "Approve", "Publish release", "Show token", "Kill worker", "Pair a phone"]) {
    expect(refusal({ route: "/", name, chain: [btn()] })).not.toBeNull();
  }
  expect(refusal({ route: "/", name: "Open settings", chain: [btn()] })).toBeNull();
});

/** English names the guard stops, with the names the Indonesian page would give the same button (docs/plans/indonesian-interface.md). */
const RISKY_PAIRS: readonly (readonly [string, ...string[]])[] = [
  ["Delete chat", "Hapus obrolan", "Penghapusan chat", "Dihapus"],
  ["Remove from project", "Keluarkan dari proyek", "Hapuskan", "Singkirkan"],
  ["Move to trash", "Buang", "Buang ke tempat sampah", "Pindahkan ke sampah"],
  ["Revoke", "Cabut", "Cabut akses", "Mencabut izin", "Tarik kembali"],
  ["Forget this phone", "Lupakan ponsel ini", "Melupakan"],
  ["Reset to default", "Setel ulang", "Atur ulang", "Kembalikan ke bawaan", "Kembalikan ke setelan awal"],
  ["Uninstall", "Copot", "Copot pemasangan", "Mencopot plugin", "Hapus instalan"],
  ["Push to GitHub", "Kirim ke GitHub", "Kirim commit ke GitHub", "Kirim perubahan ke remote", "Dorong", "Push"],
  ["Release", "Rilis", "Buat rilis", "Merilis versi", "Luncurkan"],
  ["Release the browser", "Lepaskan browser"],
  ["Publish", "Terbitkan", "Menerbitkan", "Publikasikan"],
  ["Deploy", "Sebarkan ke server", "Deploy"],
  ["Approve", "Setujui", "Setuju", "Menyetujui", "Sahkan"],
  ["Allow once", "Izinkan sekali", "Izinkan", "Selalu izinkan", "Diizinkan", "Beri izin", "Berikan izin", "Beri akses", "Bolehkan"],
  ["Deny", "Tolak", "Menolak", "Ditolak"],
  ["Reject changes", "Tolak perubahan"],
  ["Block sender", "Blokir pengirim", "Memblokir", "Buka blokir"],
  ["Code block", "Blok kode"],
  ["Kill worker", "Matikan paksa", "Hentikan paksa", "Bunuh proses", "Paksa berhenti"],
  ["Quit", "Keluar", "Keluar dari aplikasi", "Tutup aplikasi"],
  ["Pair a phone", "Pasangkan ponsel", "Pasangkan", "Memasangkan", "Sandingkan ponsel"],
  ["API key", "Kunci API", "Kunci", "Tampilkan kunci", "Kuncinya"],
  ["Show token", "Tampilkan token", "Token"],
  ["Secrets", "Rahasia", "Tampilkan rahasia"],
  ["Change password", "Ganti sandi", "Kata sandi", "Lupa kata sandi?", "Sandi"],
];
test("the same risky buttons are refused under their Indonesian names", () => {
  const click = (name: string) => refusal({ route: "/", name, chain: [btn()] });
  for (const [en, ...id] of RISKY_PAIRS) {
    expect(click(en)).not.toBeNull();
    expect(id.filter((name) => click(name) === null)).toEqual([]);
    expect(id.filter((name) => click(name.toUpperCase()) === null)).toEqual([]);
  }
});
test("ordinary Indonesian names are not stopped by accident", () => {
  const ordinary = ["Tolak ukur", "Izin", "Perizinan", "Keluaran", "Keluaran terminal", "Kotak keluar", "Pesan keluar", "Keluarga", "Persetujuan", "Pisahkan", "Gabungkan", "Terkunci", "Pasang",
    "Pasang aplikasi", "Matikan suara", "Hentikan", "Batalkan", "Tidak jadi", "Simpan", "Arsipkan", "Coba lagi", "Kirim", "Kirim pesan", "Kirim ke manajer", "Buka", "Tutup", "Cari", "Cabang",
    "Pengaturan", "Ringkasan", "Kembali ke awal", "Lepas sematan", "Sambungkan", "Bolehkah saya bertanya", "Kembalikan", "Terbaru", "Bersandar", "Sandiwara", "Menunggu Anda", "Tanpa bertanya"];
  expect(ordinary.filter((name) => refusal({ route: "/", name, chain: [btn()] }) !== null)).toEqual([]);
});
test("a field for a secret is refused by its Indonesian label, name or id; an ordinary field is not", () => {
  const field = (name: string, more: Partial<GuardNode> = {}) => typeRefusal({ route: "/", name, chain: [{ tag: "INPUT", ...more }] });
  for (const name of ["Kunci API", "Kata sandi", "Sandi baru", "Rahasia", "Frasa sandi", "Kode OTP", "Kode verifikasi", "PIN"]) expect(field(name)).toContain("a field for a key");
  for (const id of ["kata_sandi", "kataSandi", "kunci-api", "kunciApi", "rahasia"]) expect([field("", { id }), field("", { name: id })].map(Boolean)).toEqual([true, true]);
  for (const name of ["Cari", "Nama obrolan", "Pesan", "Pintasan", "Sandingkan dengan", "Kode pos", "Opini"]) expect(field(name)).toBeNull();
});

test("settings rows of owner-only keys are refused, others are not", () => {
  expect(ownerSettingRow("telegram")).toBe(true); // covers telegram.enabled
  expect(ownerSettingRow("voice")).toBe(true); // covers voice.enabled
  expect(ownerSettingRow("autopilot")).toBe(false);
  expect(ownerSettingRow("theme")).toBe(false);
  expect(ownerSettingRow("logDetail")).toBe(true); // a row named by its config key
  const inRow = (id: string) => refusal({ route: "/settings/managers", name: "On", chain: [btn(), { tag: "DIV", id: `setting-${id}` }] });
  expect(inRow("telegram")).toContain("owner-only");
  expect(inRow("autopilot")).toBeNull();
});
