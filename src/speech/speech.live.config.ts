import type { Config } from "../config/config.store.ts";
import { localHere } from "./local/local.here.ts";
import { type LocalFiles, localFiles } from "./local/local.ready.ts";
import { ownLang } from "./speech.own.lang.ts";

// Live transcription: this computer writes the words while the owner speaks. The browser's recogniser, which may send the sound
// away, never does.

export type LiveSource = "local";
export const liveChosen = (_c: Config): LiveSource => "local";
export const liveSource = (_c: Config): LiveSource => "local";

/** "waiting" = no live words until this computer can write them. */
export const onlyHere = (c: Config, files: LocalFiles = localFiles): "ready" | "waiting" => (localHere() && files.here("listen", ownLang(c)) ? "ready" : "waiting");

/** Nothing here costs money, so there is no limit to reach. */
export const liveCapUsd = (_c: Config): number => Infinity;
