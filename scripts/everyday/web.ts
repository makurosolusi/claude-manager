// The local pages of tasks 15 to 18, and the server that keeps what they send.
import { writeFileSync, renameSync, readFileSync, existsSync } from "node:fs";
import { join } from "node:path";

export const TOWNS = "Ambon Balikpapan Bandung Banjarmasin Batam Bekasi Bengkulu Bogor Cirebon Denpasar Depok Jambi Jayapura Kediri Kendari Kupang Madiun Makassar Malang Manado Mataram Medan Padang Palembang Palu Pekanbaru Pontianak Samarinda Semarang Surabaya".split(" ");
/** 40 goods with 40 different prices, mixed so that the cheapest do not stand together. */
export const GOODS = "Beras Gula Garam Minyak Telur Kopi Teh Susu Tepung Mentega Kecap Saus Sambal Mie Bihun Roti Selai Madu Keju Sosis Ikan Ayam Daging Tahu Tempe Bawang Cabai Tomat Kentang Wortel Bayam Kangkung Jeruk Apel Pisang Mangga Sabun Sampo Odol Tisu"
  .split(" ")
  .map((name, i) => ({ name, price: 1500 + ((i * 17 + 11) % 40) * 750 }));
export const CHEAPEST = [...GOODS].sort((a, b) => a.price - b.price).slice(0, 3).map((g) => g.name);
export const CODE = "5829";

export interface State {
  form?: { name: string; town: string; date: string; pay: string; agree: boolean };
  picked?: string;
  file?: { name: string; size: number };
  checked?: string[];
}

const send = `const send = (data) => fetch("/state", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(data) });`;
const page = (title: string, body: string, script = "") =>
  `<!doctype html><html lang="id"><meta charset="utf-8"><title>${title}</title><style>body{font:16px/1.5 system-ui;margin:2rem;max-width:48rem}label{display:block;margin:.6rem 0}td,th{padding:.2rem .8rem;text-align:left}th{cursor:pointer}</style><h1>${title}</h1>${body}${script && `<script>${send}${script}</script>`}</html>`;

export const PAGES: Record<number, () => string> = {
  15: () =>
    page(
      "Formulir pendaftaran",
      `<form><label>Nama <input name="name" autocomplete="off"></label><label>Kota <select name="town"><option value="">pilih kota</option>${TOWNS.map((t) => `<option>${t}</option>`).join("")}</select></label><label>Tanggal <input type="date" name="date"></label><fieldset><legend>Cara</legend><label><input type="radio" name="pay" value="tunai"> Tunai</label><label><input type="radio" name="pay" value="transfer"> Transfer</label></fieldset><label><input type="checkbox" name="agree"> Catat sebagai anggota</label><button>Simpan data</button></form><p id="done" role="status"></p>`,
      `const f = document.querySelector("form"); f.onsubmit = async (e) => { e.preventDefault(); const d = new FormData(f); await send({ form: { name: d.get("name"), town: d.get("town"), date: d.get("date"), pay: d.get("pay") ?? "", agree: d.has("agree") } }); document.querySelector("#done").textContent = "Data tersimpan."; };`,
    ),
  16: () =>
    page(
      "Unggah berkas",
      `<form><label>Berkas <input type="file" name="file"></label><button>Unggah berkas</button></form><p id="done" role="status"></p>`,
      `const f = document.querySelector("form"); f.file.onchange = () => { if (f.file.files[0]) send({ picked: f.file.files[0].name }); }; f.onsubmit = async (e) => { e.preventDefault(); if (!f.file.files[0]) return; await fetch("/upload", { method: "POST", body: new FormData(f) }); document.querySelector("#done").textContent = "Berkas diterima."; };`,
    ),
  17: () =>
    page(
      "Syarat dan ketentuan",
      Array.from({ length: 300 }, (_, i) => `<p>${i + 1}. ${i === 209 ? `Syarat ke-7: kode ${CODE}.` : "Pengguna wajib membaca ketentuan ini dengan teliti sebelum melanjutkan pemakaian layanan."}</p>`).join(""),
    ),
  18: () =>
    page(
      "Daftar barang",
      `<table><thead><tr><th>Pilih</th><th data-key="name">Barang</th><th data-key="price">Harga (Rp)</th></tr></thead><tbody>${GOODS.map((g) => `<tr data-name="${g.name}" data-price="${g.price}"><td><input type="checkbox" aria-label="${g.name}"></td><td>${g.name}</td><td>${g.price.toLocaleString("id-ID")}</td></tr>`).join("")}</tbody></table>`,
      `const body = document.querySelector("tbody"); let last; let way = 1; for (const th of document.querySelectorAll("th[data-key]")) th.onclick = () => { const key = th.dataset.key; way = last === key ? -way : 1; last = key; body.append(...[...body.rows].sort((a, b) => way * (key === "price" ? a.dataset.price - b.dataset.price : a.dataset.name.localeCompare(b.dataset.name)))); }; body.onchange = () => send({ checked: [...body.querySelectorAll("input:checked")].map((c) => c.ariaLabel) });`,
    ),
};

export function readState(dir: string): State {
  const path = join(dir, "state.json");
  return existsSync(path) ? (JSON.parse(readFileSync(path, "utf8")) as State) : {};
}

function keep(dir: string, part: State): void {
  const next = join(dir, "state.json.next");
  writeFileSync(next, JSON.stringify({ ...readState(dir), ...part }));
  renameSync(next, join(dir, "state.json"));
}

export function serveTask(id: number, dir: string) {
  const make = PAGES[id];
  if (!make) throw new Error(`task ${id} has no page`);
  const server = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    async fetch(req) {
      const host = req.headers.get("host");
      if (host !== `127.0.0.1:${server.port}` && host !== `localhost:${server.port}`) return new Response("Forbidden", { status: 403 });
      const { pathname } = new URL(req.url);
      if (req.method === "GET" && pathname === "/") return new Response(make(), { headers: { "content-type": "text/html; charset=utf-8" } });
      if (req.method === "POST" && pathname === "/state") {
        keep(dir, (await req.json()) as State);
        return new Response("ok");
      }
      if (req.method === "POST" && pathname === "/upload") {
        const file = (await req.formData()).get("file");
        if (!(file instanceof File)) return new Response("No file", { status: 400 });
        keep(dir, { file: { name: file.name, size: file.size } });
        return new Response("ok");
      }
      return new Response("Not found", { status: 404 });
    },
  });
  return server;
}
