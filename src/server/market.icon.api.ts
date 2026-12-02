import { mkdir, rename } from "node:fs/promises";
import { join } from "node:path";
import { appDir } from "../app.paths.ts";
import { CliError } from "../cli.error.ts";
import { loadConfig } from "../config/config.store.ts";
import { sha256Hex } from "../market/contract/contract.signature.ts";
import { marketGet, SIZE_CAPS } from "../market/market.fetch.ts";
import { MarketError, type MarketDeps } from "../market/market.types.ts";
import { pickMarket } from "./market.read.api.ts";

// GET /api/market/icon/:sha?market=  a market agent's PNG icon, fetched from that market's own origin only, checked
// (PNG magic bytes, <= 100 KB, sha256 equals the requested one) and cached on disk before it is served.

const SHA256_HEX = /^[0-9a-f]{64}$/;
const PNG_MAGIC = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];
const CACHE_CONTROL = "public, max-age=31536000, immutable";
const iconPath = (sha: string) => join(appDir(), "market", "icons", `${sha}.png`);
const isPng = (b: Uint8Array) => b.length > PNG_MAGIC.length && PNG_MAGIC.every((v, i) => b[i] === v);

const png = (bytes: Uint8Array) =>
  new Response(bytes as BodyInit, { headers: { "content-type": "image/png", "x-content-type-options": "nosniff", "cache-control": CACHE_CONTROL } });

/** The verified PNG for `sha`, from the disk cache or from the named market. A body that fails a check is a MarketError "bad-response" (502). */
export async function marketIcon(url: URL, sha: string, deps: MarketDeps = {}): Promise<Response> {
  if (!SHA256_HEX.test(sha)) throw new CliError("icon: expected a lowercase sha256 hex");
  const file = Bun.file(iconPath(sha));
  if (await file.exists()) {
    const cached = new Uint8Array(await file.arrayBuffer());
    if (isPng(cached) && sha256Hex(cached) === sha) return png(cached);
  }
  const market = pickMarket((await loadConfig()).markets ?? [], url.searchParams.get("market"));
  const { bytes } = await marketGet(market.url, `/assets/icons/${sha}.png`, "icon", { deps, headers: { accept: "image/png" } });
  const where = `${new URL(market.url).host}/assets/icons/${sha}.png`;
  if (bytes.length > SIZE_CAPS.icon) throw new MarketError("bad-response", `${where}: larger than ${SIZE_CAPS.icon} bytes`);
  if (!isPng(bytes)) throw new MarketError("bad-response", `${where}: not a PNG`);
  if (sha256Hex(bytes) !== sha) throw new MarketError("bad-response", `${where}: content does not match its sha256`);
  const tmp = `${iconPath(sha)}.${process.pid}.tmp`;
  await mkdir(join(appDir(), "market", "icons"), { recursive: true });
  await Bun.write(tmp, bytes);
  await rename(tmp, iconPath(sha));
  return png(bytes);
}
