import { mkdirSync } from "node:fs";
import { join, resolve } from "node:path";
import { appDir } from "../app.paths.ts";
import { realPathOr } from "../storage/path.real.ts";
import type { AskNeed } from "./job.types.ts";

// Central's own folder is where a job without a project runs. It is never a project of a schedule.

export const centralDir = (): string => join(appDir(), "central");

/** Compared as real paths, never by name: an owner's own folder called "central" is a normal project. */
export const isCentralFolder = (path: unknown): boolean =>
  typeof path === "string" && !!path.trim() && realPathOr(resolve(path.trim())) === realPathOr(resolve(centralDir()));

/** A job saved with Central's folder as its project, as the job without a project that it is. */
export function withoutCentral<T extends { project: string; needs?: AskNeed[] }>(job: T): T {
  if (!isCentralFolder(job.project)) return job;
  return { ...job, project: "", ...(Array.isArray(job.needs) ? { needs: job.needs.filter((n) => n !== "project") } : {}) };
}

/** The folder a job works in: its project, else Central's folder, made when missing. */
export function runFolder(project: string): string {
  if (project && !isCentralFolder(project)) return project;
  const dir = centralDir();
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  return dir;
}
