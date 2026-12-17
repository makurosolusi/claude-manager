import { lstatSync, readdirSync, statSync } from "node:fs";
import { basename, join, relative } from "node:path";
import { CliError } from "../cli.error.ts";
import { realPath } from "../storage/path.real.ts";
import { rfc5987 } from "./browser.downloads.api.ts";
import { zipEstimate, zipStream, type ZipEntry } from "./files.zip.ts";
import { FileError, fileAt } from "./workspace.files.ts";
import { confine, inside, touchesGit } from "./workspace.path.ts";

// Workspace downloads: a short-lived, single-use URL per file or folder. The page cannot use a plain link on the raw route
// (it needs the session token in a header), and fetching a file into a Blob holds it all in memory. The URL itself is the
// capability: 32 random bytes, valid DOWNLOAD_TTL_MS, redeemed once, and bound to one root + path that is checked again when
// it is redeemed. A folder is streamed as a store-only zip. The token is never logged or put in an error message.

export const DOWNLOAD_TTL_MS = 60_000;
/** A folder bigger than this is refused instead of zipped (a store-only zip is as big as its files). */
export const MAX_ZIP_BYTES = 2 * 1024 ** 3;
/** The zip writer has no zip64, so 65535 is the most entries one archive holds. */
export const MAX_ZIP_ENTRIES = 65_535;
const MAX_PENDING = 512;
const TOKEN_BYTES = 32;
const STATUS = { badRequest: 400, notFound: 404, tooLarge: 413 } as const;
const grants = new Map<string, { rootId: string; rel: string; expires: number }>();
/** The real folder of a project id now; throws when the project is no longer known. */
export type RootLookup = (rootId: string) => string;

export interface Minted { token: string; name: string; kind: "file" | "dir"; /** The name the saved file gets (a folder is name.zip). */ filename: string;
  /** A folder only: the zip's size if nothing changes while it is sent (also sent as X-Total-Estimate). */ estimate?: number }

/** One of the project's files or folders as a download source; `.git` and links out of the root are refused or left out. */
function targetAt(root: string, rel: string): { kind: "file"; abs: string; name: string; size: number } | { kind: "dir"; abs: string; name: string } {
  const abs = confine(root, rel, false);
  if (statSync(abs, { throwIfNoEntry: false })?.isDirectory()) {
    if (touchesGit(rel) || touchesGit(relative(root, realPath(abs)))) throw new FileError(`${rel}: .git is not readable here`, STATUS.badRequest); // its config can hold a remote token
    return { kind: "dir", abs, name: basename(abs) };
  }
  const { target, size } = fileAt(root, rel); // 404 when absent, 400 for .git or a special file
  return { kind: "file", abs: target, name: basename(target), size };
}

/** The entries of a folder, named from the folder itself. Links to files inside the root are kept; links to folders (loops) and anything leading out are left out. */
function collect(root: string, rel: string, abs: string, top: string): ZipEntry[] {
  const out: ZipEntry[] = [];
  let bytes = 0;
  const visit = (dirRel: string, dirAbs: string, prefix: string) => {
    out.push({ name: `${prefix}/`, mtime: statSync(dirAbs).mtime });
    for (const name of readdirSync(dirAbs)) {
      const childRel = dirRel ? `${dirRel}/${name}` : name;
      if (touchesGit(name)) continue;
      const childAbs = join(dirAbs, name);
      let st = lstatSync(childAbs);
      if (st.isSymbolicLink()) {
        try {
          confine(root, childRel, false);
          if (touchesGit(relative(root, realPath(childAbs)))) continue; // a link into .git (docs/cfg -> ../.git/config) is as unreadable as .git itself
          st = statSync(childAbs);
        } catch (err) {
          if (err instanceof CliError || (err as NodeJS.ErrnoException).code === "ENOENT" || (err as NodeJS.ErrnoException).code === "ELOOP") continue; // out of the root or dangling: the tree shows it as blocked too
          throw err;
        }
        if (st.isDirectory()) continue;
      }
      if (st.isDirectory()) visit(childRel, childAbs, `${prefix}/${name}`);
      else if (st.isFile()) {
        bytes += st.size;
        out.push({ name: `${prefix}/${name}`, abs: childAbs, size: st.size, mtime: st.mtime });
      }
      if (bytes > MAX_ZIP_BYTES) throw new FileError(`${rel || top}: over ${MAX_ZIP_BYTES / 1024 ** 3} GiB, too big to download as one zip. Download parts of it`, STATUS.tooLarge, "too-large");
      if (out.length > MAX_ZIP_ENTRIES) throw new FileError(`${rel || top}: over ${MAX_ZIP_ENTRIES} files and folders, too many for one zip. Download parts of it`, STATUS.tooLarge, "too-large");
    }
  };
  visit(rel, abs, top);
  return out;
}

/** True while the file at `e.abs` is still a regular file whose real path is inside `root` and not in .git: the folder was listed earlier, and a link may have replaced a file since. */
const stillSafe = (root: string) => (e: ZipEntry): boolean => {
  try {
    const real = realPath(e.abs!);
    return inside(root, real) && !touchesGit(relative(root, real)) && statSync(real).isFile();
  } catch {
    return false; // gone or unreadable now: the file is left out of the zip
  }
};

/** A download URL token for `rel` under `root` (checked now, so a bad path or a too-big folder fails before the browser starts). `rootId` is the project id the page sent; redeem looks it up again. */
export function mintDownload(root: string, rel: string, now: number = Date.now(), rootId: string = root): Minted {
  const t = targetAt(root, rel);
  const estimate = t.kind === "dir" ? zipEstimate(collect(root, rel, t.abs, t.name)) : undefined;
  for (const [k, g] of grants) if (g.expires <= now) grants.delete(k);
  while (grants.size >= MAX_PENDING) grants.delete(grants.keys().next().value!);
  const token = Buffer.from(crypto.getRandomValues(new Uint8Array(TOKEN_BYTES))).toString("base64url");
  grants.set(token, { rootId, rel, expires: now + DOWNLOAD_TTL_MS });
  return { token, name: t.name, kind: t.kind, filename: t.kind === "dir" ? `${t.name}.zip` : t.name, ...(estimate === undefined ? {} : { estimate }) };
}

const GONE = () => Response.json({ error: "This download link expired or was already used. Download it again from the Files panel" }, { status: STATUS.notFound, headers: { "Cache-Control": "no-store" } });
const HEADERS = { "X-Content-Type-Options": "nosniff", "Cache-Control": "no-store", "Content-Security-Policy": "sandbox; default-src 'none'" };
const attachment = (filename: string) => `attachment; filename*=UTF-8''${rfc5987(filename)}`;

/** `?t=` of a download link: a page-chosen id (not secret) the answer is announced under, see `announceStart`. */
const TICKET = /^[A-Za-z0-9_-]{8,40}$/;
export const START_COOKIE = "cm-dl-";
const START_COOKIE_TTL_S = 120;

/** Adds `cm-dl-<ticket>=<status>` to `res`, so the page that clicked the link knows the browser got the answer (a download started, or a refusal that the browser would show only as "Failed"). Without a valid ticket `res` is returned as it is. */
export function announceStart(res: Response, ticket: string | null): Response {
  if (ticket !== null && TICKET.test(ticket)) res.headers.append("Set-Cookie", `${START_COOKIE}${ticket}=${res.status}; Path=/; Max-Age=${START_COOKIE_TTL_S}; SameSite=Strict`);
  return res;
}

/** The response for a token: it is spent first, so even a failed attempt cannot be replayed. A file streams from disk with its length; a folder is a zip with no length. */
export function redeemDownload(token: string, now: number = Date.now(), lookup: RootLookup = (id) => id): Response {
  const grant = grants.get(token);
  grants.delete(token);
  if (!grant || grant.expires <= now) return GONE();
  const root = lookup(grant.rootId); // the project may have been removed since it was minted
  const t = targetAt(root, grant.rel); // the path may have changed since it was minted
  if (t.kind === "file") return new Response(Bun.file(t.abs), { headers: { ...HEADERS, "Content-Type": "application/octet-stream", "Content-Length": String(t.size), "Content-Disposition": attachment(t.name) } });
  const entries = collect(root, grant.rel, t.abs, t.name);
  return new Response(zipStream(entries, stillSafe(root)), { headers: { ...HEADERS, "Content-Type": "application/zip", "X-Total-Estimate": String(zipEstimate(entries)), "Content-Disposition": attachment(`${t.name}.zip`) } });
}
