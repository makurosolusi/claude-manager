import { describe, expect, test } from "bun:test";
import { askedLine, heldText, isVague, namesAmount, REFUSAL_TEXT, refusalText, riskOf, RISK_ORDER } from "../src/desktop/desktop.words.ts";
import { askTitle, refusal } from "../src/server/desktop.say.ts";

// Every word of the contract's table (and RISKY_RE's), in both languages.
const WORDS: Record<(typeof RISK_ORDER)[number], string[]> = {
  pay: ["pay", "payment", "checkout", "check out", "buy", "purchase", "order now", "place order", "subscribe", "transfer", "donate",
    "bayar", "membayar", "dibayarkan", "pembayaran", "beli", "membeli", "pembelian", "pesan sekarang", "buat pesanan", "langganan", "donasi", "withdraw", "tarik dana", "tarik tunai", "penarikan dana", "book now", "reserve now",
    "top up", "top-up", "isi saldo", "mengisi saldo", "isi ulang pulsa", "isi ulang", "isi ulang sekarang", "deposit", "setor", "isi pulsa", "kirim uang", "mengirim uang", "kirim dana", "kirimkan dana", "send money", "send cash"],
  delete: ["delete", "remove", "erase", "move to trash", "empty trash", "discard", "reset", "hapus", "menghapus", "dihapus", "buang", "membuang",
    "hilangkan", "menghilangkan", "pindahkan ke tong sampah", "memindahkan ke tong sampah", "kosongkan", "mengosongkan", "atur ulang", "mengatur ulang",
    "don't save", "don’t save", "replace", "move to bin", "shut down", "restart", "jangan simpan", "timpa", "menimpa", "matikan komputer", "mulai ulang", "memulai ulang"],
  send: ["send", "submit", "reply", "forward", "share", "post", "invite", "kirim", "mengirim", "kirimkan", "ajukan", "serahkan",
    "balas", "membalas", "teruskan", "meneruskan", "bagikan", "membagikan", "undang", "mengundang", "posting", "tweet", "merge pull request", "confirm merge", "squash and merge", "rebase and merge"],
  publish: ["publish", "release", "deploy", "go live", "terbitkan", "menerbitkan", "publikasikan", "rilis", "merilis", "tayangkan", "menayangkan"],
  sign: ["sign", "signature", "agree", "accept", "approve", "tanda tangan", "tandatangani", "menandatangani", "setuju", "menyetujui", "terima", "menerima",
    "sign up", "create account", "create an account", "buat akun", "daftar sekarang", "unsubscribe", "berhenti berlangganan"],
  install: ["install", "update now", "uninstall", "pasang", "memasang", "instal", "menginstal", "perbarui", "memperbarui", "copot", "mencopot"],
  login: ["log in", "login", "sign in", "password", "passcode", "authorize", "allow", "unlock", "masuk", "kata sandi", "sandi", "izinkan", "mengizinkan", "otorisasi", "buka kunci", "log out", "sign out", "log keluar", "keluar dari akun"],
};

describe("riskOf", () => {
  for (const risk of RISK_ORDER) {
    test(`${risk}: every word, any case`, () => {
      for (const word of WORDS[risk]) expect([word, riskOf([`The ${word.toUpperCase()} button`])]).toEqual([word, risk]);
    });
  }

  test("ganti and keluar count only as the whole name; proceed and lanjut take the dialog's words", () => {
    expect([riskOf(["Ganti"]), riskOf(["GANTI…"]), riskOf(["Keluar"])]).toEqual(["delete", "delete", "login"]);
    expect(riskOf(["Ganti nama", "Keluar dari layar penuh"])).toBeNull();
    for (const word of ["Proceed", "LANJUT", "Lanjutkan"]) expect(isVague(word)).toBe(true);
  });

  test("filling in a form is no paying", () => {
    expect([riskOf(["Isi formulir"]), riskOf(["Isi nama"])]).toEqual([null, null]);
  });

  test("an amount is a number with its money, and no other number", () => {
    for (const text of ["Rp 500.000", "Total Rp250.000", "$5", "12,50 €", "IDR 1.000", "50.000 rupiah", "20 USD",
      "500 ribu", "500rb", "500 rb", "1 jt", "1jt", "2 juta", "1,5 miliar", "3 triliun", "RM 50", "RM50", "500.000,-"]) expect([text, namesAmount(text)]).toEqual([text, true]);
    for (const text of ["500 files", "3 rows", "Room 50", "12 January", "ribuan orang", "jt", "v1.5", "", "Room 12", "3 files", "grp 5", "5 drupal", "jam 7"]) expect([text, namesAmount(text)]).toEqual([text, false]);
  });

  test("daftar is signing up as the whole name, and a list in every other", () => {
    expect([riskOf(["Daftar"]), riskOf(["DAFTAR…"])]).toEqual(["sign", "sign"]);
    expect(riskOf(["Daftar isi", "Daftar putar", "Tambah ke daftar putar"])).toBeNull();
  });

  test("invisible characters and odd spaces do not hide a word", () => {
    expect(riskOf(["Se​nd"])).toBe("send");
    expect(riskOf(["Move to\n Trash"])).toBe("delete");
  });

  test("nothing risky", () => {
    expect(riskOf(["Sender settings", "Cancel", "Batal", ""])).toBeNull();
    expect(riskOf([])).toBeNull();
  });
});

describe("texts", () => {
  test("placeholders are filled; none is left", () => {
    expect(refusalText("busy", { name: "Ana", n: 2 })).toBe("Ana is using the Mac. You are number 2.");
    const paused = (count: Parameters<typeof refusalText>[1]) => refusalText("paused", count);
    const after = "Run `desktop wait`, then `desktop see`.";
    expect(paused({ typed: 12 })).toBe(`The owner has the mouse. 12 characters were typed. ${after}`);
    expect(paused({ presses: 7 })).toBe(`The owner has the mouse. The key was pressed 7 times. ${after}`);
    expect(paused({ presses: 1 })).toBe(`The owner has the mouse. The key was pressed once. ${after}`);
    expect(paused({ presses: 0 })).toBe(`The owner has the mouse. The key was not pressed. ${after}`);
    expect(paused({})).toBe(`The owner has the mouse. ${after}`);
    for (const reason of Object.keys(REFUSAL_TEXT) as (keyof typeof REFUSAL_TEXT)[]) expect(refusalText(reason)).not.toMatch(/<\w+>/);
  });

  test("names near the one looked for are told, on one line each", () => {
    expect(refusalText("not-found")).toStartWith("Nothing with that name is in the window.");
    expect(refusalText("not-found", { near: [] })).toBe(refusalText("not-found"));
    expect(refusalText("ambiguous", { near: [{ kind: "button", name: "Save" }, { kind: "link", name: "Save\n<what>" }] }))
      .toBe('More than one thing has that name. Add its kind, or #2 for the second one. There is: button "Save", link "Save <what>".');
  });

  test("the card and the refusal know the new actions", () => {
    expect(askTitle({ verb: "fill", name: "Nama", app: "Safari" }, "en")).toBe('Fill in "Nama" in Safari?');
    expect(askTitle({ verb: "fill", name: "", app: "Safari" }, "id")).toBe("Ketik di Safari?");
    expect(askTitle({ verb: "draw", name: "Kanvas", app: "Safari" }, "id")).toBe('Gambar di "Kanvas" di Safari?');
    expect(refusal("not-found", { near: [{ kind: "button", name: "Save" }], began: true })).toEqual({ ok: false, refused: "not-found", message: `${refusalText("not-found")} There is: button "Save".`, began: true });
    expect(refusal("covered")).not.toHaveProperty("began");
    const own = "Nothing there has this name.", near = [{ kind: "menu", name: "Denpasar" }, { kind: "menu", name: "Solo\n" }];
    expect(refusal("not-found", { own, near }).message).toBe(`${own} There is: menu "Denpasar", menu "Solo".`);
    expect(refusal("helper", { own, near: [near[0]!] }).message).toStartWith(`${own} There is: menu "Denpasar". Run`);
    expect([refusal("not-found", { own }).message, refusal("not-found", { own, near: [] }).message]).toEqual([own, own]);
  });

  test("the held text names the question and the way on", () => {
    expect(heldText({ id: "q1", verb: "click", name: "Send", app: "Mail" })).toBe('The owner is asked: "click Send in Mail?". Run `desktop wait`, then the same command.');
  });

  test("a question that only closes something reads as that everywhere, and names the command of a manager chat", () => {
    const ask = { id: "q1", verb: "key" as const, name: "shell", app: "Terminal" };
    for (const [closes, en, id] of [["program", "Quit Terminal?", "Tutup aplikasi Terminal?"], ["window", "Close a window of Terminal?", "Tutup satu jendela di Terminal?"], ["windows", "Close all windows of Terminal?", "Tutup semua jendela di Terminal?"]] as const) {
      expect([askTitle({ ...ask, leads: closes }, "en"), askTitle({ ...ask, leads: closes }, "id")]).toEqual([en, id]);
      expect(heldText({ ...ask, closes })).toBe(`The owner is asked: "${en}". If he asked you for this, a manager chat may answer it itself: \`claude-manager desktop yes q1 --why "<why>"\`. Else run \`desktop wait\`, then the same command.`);
    }
  });

  test("a name that is empty or only repeats the program's is left out for the agent too", () => {
    for (const name of ["Finder", " finder ", "", "  "]) expect(askedLine({ id: "q1", verb: "type", name, app: "Finder" })).toBe('The owner is asked: "type in Finder?".');
    expect(heldText({ id: "q1", verb: "type", name: "Finder", app: "Finder" })).toBe('The owner is asked: "type in Finder?". Run `desktop wait`, then the same command.');
    expect(askedLine({ id: "q1", verb: "type", name: "Finder 2", app: "Finder" })).toBe('The owner is asked: "type Finder 2 in Finder?".');
  });
});
