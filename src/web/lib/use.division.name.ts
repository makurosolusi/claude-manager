import type { DivisionsResponse } from "../../server/divisions.types.ts";
import { useApi } from "./api.client.ts";

/** The division a path is about; null for every other page. */
export const divisionIdOf = (path: string): string | null => {
  const raw = /^\/divisions\/([^/]+)$/.exec(path)?.[1];
  if (!raw) return null;
  try { return decodeURIComponent(raw); } catch { return raw; }
};

/** The display name of one division (the trail shows it instead of the slug); null without an id, and until the list is known. */
export function useDivisionName(id: string | null, tick = 0): string | null {
  const { data } = useApi<DivisionsResponse>(id === null ? null : "/api/divisions", {}, tick);
  return (id !== null && data?.items.find((d) => d.id === id)?.name) || null;
}
