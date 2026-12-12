import { loadList, writeList } from "../src/claude/connection.store.ts";
import type { ConnEntry } from "../src/claude/connections.types.ts";

// test-only: saves a connection list the way the Settings page would.

export const TOKEN_ENTRY: ConnEntry = { id: "a", name: "A", kind: "token", baseUrl: "https://proxy.example.test", token: "sk-test-secret-token-abcd", tokenSetAt: "" };
export const LOGIN_ENTRY: ConnEntry = { id: "login", name: "Claude login", kind: "login", tokenSetAt: "" };

/** Replaces the saved list with `entries` (auto mode). */
export const saveEntries = (...entries: ConnEntry[]): string => writeList({ version: 2, mode: "auto", setAt: "", source: "ui", entries }, loadList().etag);
