import { describe, expect, test } from "bun:test";
import { heldText, REFUSAL_TEXT, refusalText, riskOf, RISK_ORDER } from "../src/desktop/desktop.words.ts";

// Every word of the contract's table (and RISKY_RE's), in both languages.
const WORDS: Record<(typeof RISK_ORDER)[number], string[]> = {
  pay: ["pay", "payment", "checkout", "check out", "buy", "purchase", "order now", "place order", "subscribe", "transfer", "donate",
    "bayar", "membayar", "dibayarkan", "pembayaran", "beli", "membeli", "pembelian", "pesan sekarang", "buat pesanan", "langganan", "donasi"],
  delete: ["delete", "remove", "erase", "move to trash", "empty trash", "discard", "reset", "hapus", "menghapus", "dihapus", "buang", "membuang",
    "hilangkan", "menghilangkan", "pindahkan ke tong sampah", "memindahkan ke tong sampah", "kosongkan", "mengosongkan", "atur ulang", "mengatur ulang"],
  send: ["send", "submit", "reply", "forward", "share", "post", "invite", "kirim", "mengirim", "kirimkan", "ajukan", "serahkan",
    "balas", "membalas", "teruskan", "meneruskan", "bagikan", "membagikan", "undang", "mengundang"],
  publish: ["publish", "release", "deploy", "go live", "terbitkan", "menerbitkan", "publikasikan", "rilis", "merilis", "tayangkan", "menayangkan"],
  sign: ["sign", "signature", "agree", "accept", "tanda tangan", "tandatangani", "menandatangani", "setuju", "menyetujui", "terima", "menerima"],
  install: ["install", "update now", "uninstall", "pasang", "memasang", "instal", "menginstal", "perbarui", "memperbarui", "copot", "mencopot"],
  login: ["log in", "login", "sign in", "password", "passcode", "authorize", "allow", "unlock", "masuk", "kata sandi", "sandi", "izinkan", "mengizinkan", "otorisasi", "buka kunci"],
};

describe("riskOf", () => {
  for (const risk of RISK_ORDER) {
    test(`${risk}: every word, any case`, () => {
      for (const word of WORDS[risk]) expect([word, riskOf([`The ${word.toUpperCase()} button`])]).toEqual([word, risk]);
    });
  }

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
    expect(refusalText("paused", { typed: 7 })).toContain("7 characters were typed");
    for (const reason of Object.keys(REFUSAL_TEXT) as (keyof typeof REFUSAL_TEXT)[]) expect(refusalText(reason)).not.toMatch(/<\w+>/);
  });

  test("the held text names the question and the way on", () => {
    expect(heldText({ verb: "click", name: "Send", app: "Mail" })).toBe('The owner is asked: "click Send in Mail?". Run `desktop wait`, then the same command.');
  });
});
