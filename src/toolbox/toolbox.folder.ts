import { lstatSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { MAX_FILE_BYTES, MAX_FILES, MAX_TOTAL_BYTES } from "./store.schema.ts";
import type { ToolProposeArgs } from "./toolbox.host.types.ts";

// The CLI's side of `tools propose`: reads a tool folder within the store's limits. The host validates and writes.

/** tool.json and cases.json come on top of the tool's files. */
const MAX_ENTRIES = MAX_FILES + 2;

export function readToolFolder(folder: string): Pick<ToolProposeArgs, "manifest" | "files" | "cases"> {
  const texts: Record<string, string> = {};
  let count = 0;
  let total = 0;
  const walk = (prefix: string): void => {
    for (const name of readdirSync(join(folder, prefix))) {
      const path = prefix ? `${prefix}/${name}` : name;
      const info = lstatSync(join(folder, path));
      if (info.isSymbolicLink()) throw new Error(`${path} is a link`);
      if (name === ".DS_Store" && info.isFile()) continue;
      if (++count > MAX_ENTRIES) throw new Error(`more than ${MAX_ENTRIES} files and folders`);
      if (info.isDirectory()) walk(path);
      else if (!info.isFile()) throw new Error(`${path} is not a plain file`);
      else if (info.size > MAX_FILE_BYTES || (total += info.size) > MAX_TOTAL_BYTES) throw new Error(`${path} is too large`);
      else texts[path] = readFileSync(join(folder, path), "utf8");
    }
  };
  if (!lstatSync(folder).isDirectory()) throw new Error(`${folder} is not a folder (links are not followed)`);
  walk("");
  const json = (name: string) => {
    const text = texts[name];
    if (text === undefined) throw new Error(`${name} is missing`);
    delete texts[name];
    try {
      return JSON.parse(text);
    } catch (err) {
      throw new Error(`${name} is not valid JSON: ${(err as Error).message}`, { cause: err });
    }
  };
  return { manifest: json("tool.json"), cases: json("cases.json"), files: texts };
}
